import type { Command } from "commander";
import { readAndClearClipboard } from "../core/clipboard.js";
import { putValue } from "../core/entries.js";
import { CliError } from "../core/errors.js";
import { readHidden, readStdin } from "../core/input.js";
import { assertKeyName, assertStorableValue } from "../core/names.js";
import { out } from "../core/output.js";
import { describeLocation, targetScope } from "../core/scope.js";
import type { ScopeOptions } from "../core/scope.js";
import { updateStore } from "../core/store.js";
import { openVault } from "../core/vault.js";
import { withScopeOptions } from "./options.js";

interface AddOptions extends ScopeOptions {
  stdin?: boolean;
  prompt?: boolean;
}

export function register(program: Command): void {
  withScopeOptions(
    program
      .command("add")
      .argument("<name>", "secret name, e.g. OPENAI_API_KEY")
      .description("store a secret; the value comes from the clipboard (then cleared) and is never printed")
      .option("--stdin", "read the value from stdin")
      .option("--prompt", "type the value with hidden input"),
  ).action(async (name: string, opts: AddOptions) => {
    assertKeyName(name);
    if (opts.stdin && opts.prompt) throw new CliError("Use either --stdin or --prompt, not both.");
    const target = targetScope(opts);
    // Unlock (or create) the key before taking the value, so a broken key
    // never costs the user a cleared clipboard.
    await updateStore((store) => openVault(store, { allowCreate: true }));

    let value: string;
    let source: string;
    if (opts.stdin) {
      value = await readStdin();
      source = "stdin";
    } else if (opts.prompt) {
      value = await readHidden(`Value for ${name}: `);
      source = "prompt";
    } else {
      value = readAndClearClipboard();
      source = "clipboard (cleared)";
      if (value.trim() === "") {
        throw new CliError(
          `The clipboard is empty. Copy the value, then run "forge-env add ${name}" again, or use --stdin or --prompt.`,
        );
      }
    }
    value = value.trim();
    if (value === "") throw new CliError("The value is empty. Nothing was stored.");
    assertStorableValue(name, value);

    const result = await updateStore(async (store) => {
      const vault = await openVault(store, { allowCreate: true });
      return putValue(store, vault, { name, scope: target.scope, env: target.env, value });
    });
    const where = describeLocation(target.scope, target.env);
    if (result.oldFp === null) {
      out(`Saved ${name} (${where}), fp ${result.fp}. Source: ${source}.`);
    } else {
      const same = result.oldFp === result.fp ? " (same value)" : "";
      out(`Updated ${name} (${where}), fp ${result.oldFp} -> ${result.fp}${same}. Source: ${source}.`);
    }
  });
}
