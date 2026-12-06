import fs from "node:fs";
import type { Command } from "commander";
import { readAndClearClipboard } from "../core/clipboard.js";
import { parseDotenv } from "../core/dotenv.js";
import { putValue } from "../core/entries.js";
import type { PutResult } from "../core/entries.js";
import { CliError } from "../core/errors.js";
import { assertStorableValue } from "../core/names.js";
import { out } from "../core/output.js";
import { describeLocation, targetScope } from "../core/scope.js";
import type { ScopeOptions } from "../core/scope.js";
import { updateStore } from "../core/store.js";
import { openVault } from "../core/vault.js";
import { withScopeOptions } from "./options.js";

interface ImportOptions extends ScopeOptions {
  clip?: boolean;
}

function readFileText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new CliError(`Cannot read ${file} (${(e as NodeJS.ErrnoException).code ?? "error"}).`);
  }
}

export function register(program: Command): void {
  withScopeOptions(
    program
      .command("import")
      .argument("[file]", "dotenv file to import")
      .description("import KEY=VALUE lines from a dotenv file or the clipboard; prints names and fingerprints only")
      .option("--clip", "read the dotenv text from the clipboard (then cleared)"),
  ).action(async (file: string | undefined, opts: ImportOptions) => {
    if (file !== undefined && opts.clip) throw new CliError("Use either a file or --clip, not both.");
    if (file === undefined && !opts.clip) {
      throw new CliError('Name a file ("forge-env import .env") or use --clip.');
    }
    const target = targetScope(opts);
    await updateStore((store) => openVault(store, { allowCreate: true }));

    let text: string;
    if (opts.clip) {
      text = readAndClearClipboard();
      if (text.trim() === "") {
        throw new CliError(
          'The clipboard is empty. Copy the KEY=VALUE lines, then run "forge-env import --clip" again, or use "forge-env import <file>".',
        );
      }
    } else {
      text = readFileText(file as string);
    }

    const { entries, errors } = parseDotenv(text);
    if (errors.length > 0) {
      const list = errors.map((e) => `line ${e.line}: ${e.reason}`).join("; ");
      throw new CliError(`Nothing imported. Fix these lines: ${list}.`);
    }
    // Later lines win, as in dotenv.
    const byName = new Map(entries.map((e) => [e.name, e.value]));
    const empty = [...byName].filter(([, v]) => v === "").map(([k]) => k);
    const values = [...byName].filter(([, v]) => v !== "");
    if (values.length === 0) {
      throw new CliError(empty.length > 0 ? "All values are empty. Nothing imported." : "No KEY=VALUE lines found.");
    }

    for (const [name, value] of values) assertStorableValue(name, value);

    const results: PutResult[] = await updateStore(async (store) => {
      const vault = await openVault(store, { allowCreate: true });
      const done: PutResult[] = [];
      for (const [name, value] of values) {
        done.push(await putValue(store, vault, { name, scope: target.scope, env: target.env, value }));
      }
      return done;
    });

    const from = opts.clip ? "clipboard (cleared)" : file;
    const n = results.length;
    out(`Imported ${n} ${n === 1 ? "secret" : "secrets"} into ${describeLocation(target.scope, target.env)} from ${from}:`);
    const width = Math.max(...results.map((r) => r.name.length));
    for (const r of results) {
      const state = r.oldFp === null ? "new" : r.oldFp === r.fp ? "unchanged" : `updated, was ${r.oldFp}`;
      out(`  ${r.name.padEnd(width)}  fp ${r.fp}  ${state}`);
    }
    if (empty.length > 0) out(`Skipped (empty value): ${empty.join(", ")}`);
  });
}
