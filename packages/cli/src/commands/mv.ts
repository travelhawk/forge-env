import type { Command } from "commander";
import { CliError } from "../core/errors.js";
import { assertKeyName } from "../core/names.js";
import { out } from "../core/output.js";
import { describeLocation, targetScope } from "../core/scope.js";
import type { ScopeOptions } from "../core/scope.js";
import { findEntry, newEntryId, updateStore } from "../core/store.js";
import { withScopeOptions } from "./options.js";
import { otherLocations } from "./rm.js";

interface MvOptions extends ScopeOptions {
  copy?: boolean;
  force?: boolean;
}

export function register(program: Command): void {
  withScopeOptions(
    program
      .command("mv")
      .argument("<from>", "current name")
      .argument("<to>", "new name")
      .description("rename an entry, or copy it with --copy (same scope and env)")
      .option("--copy", "keep the original")
      .option("--force", "replace an existing entry with the new name"),
  ).action(async (from: string, to: string, opts: MvOptions) => {
    assertKeyName(from);
    assertKeyName(to);
    if (from === to) throw new CliError("The new name is the same as the old one.");
    const target = targetScope(opts);
    const where = describeLocation(target.scope, target.env);
    const fp = await updateStore((store) => {
      const src = findEntry(store, from, target.scope, target.env);
      if (!src) throw new CliError(`No ${from} in ${where}.${otherLocations(store, from)}`);
      const existing = findEntry(store, to, target.scope, target.env);
      if (existing && !opts.force) {
        throw new CliError(`${to} already exists in ${where} (fp ${existing.fp}). Use --force to replace it.`);
      }
      if (existing) store.entries.splice(store.entries.indexOf(existing), 1);
      const now = new Date().toISOString();
      if (opts.copy) {
        store.entries.push({ ...src, id: newEntryId(), name: to, createdAt: now, updatedAt: now });
      } else {
        Object.assign(src, { name: to, updatedAt: now });
      }
      return src.fp;
    });
    out(`${opts.copy ? "Copied" : "Renamed"} ${from} -> ${to} (${where}), fp ${fp}.`);
  });
}
