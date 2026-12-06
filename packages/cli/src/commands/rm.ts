import type { Command } from "commander";
import { CliError } from "../core/errors.js";
import { assertKeyName } from "../core/names.js";
import { out } from "../core/output.js";
import { describeLocation, targetScope } from "../core/scope.js";
import type { ScopeOptions } from "../core/scope.js";
import { updateStore } from "../core/store.js";
import type { Store } from "../core/store.js";
import { withScopeOptions } from "./options.js";

/** Where else a name exists, to point at the right -p/--global/--env. */
export function otherLocations(store: Store, name: string): string {
  const found = store.entries.filter((e) => e.name === name).map((e) => describeLocation(e.scope, e.env));
  return found.length > 0
    ? ` It exists in: ${found.join("; ")}. Choose with -p, --global and --env.`
    : "";
}

export function register(program: Command): void {
  withScopeOptions(
    program
      .command("rm")
      .argument("<name>", "secret name")
      .description("delete exactly one entry, chosen by scope and env"),
  ).action(async (name: string, opts: ScopeOptions) => {
    assertKeyName(name);
    const target = targetScope(opts);
    const where = describeLocation(target.scope, target.env);
    await updateStore((store) => {
      const i = store.entries.findIndex((e) => e.name === name && e.scope === target.scope && e.env === target.env);
      if (i === -1) throw new CliError(`No ${name} in ${where}.${otherLocations(store, name)}`);
      store.entries.splice(i, 1);
    });
    out(`Removed ${name} (${where}).`);
  });
}
