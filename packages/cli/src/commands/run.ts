import type { Command } from "commander";
import { runChild } from "../core/child.js";
import { CliError } from "../core/errors.js";
import { EXIT_MISSING } from "../core/exitcodes.js";
import { buildPatterns, MIN_MASK_LENGTH } from "../core/mask.js";
import { assertEnvName, hasNul } from "../core/names.js";
import { warn } from "../core/output.js";
import { PROJECT_FILE } from "../core/projectfile.js";
import { DEFAULT_ENV, missingKeys, resolveEntries } from "../core/resolve.js";
import { projectContext } from "../core/scope.js";
import { readStore } from "../core/store.js";
import { openVault } from "../core/vault.js";

interface RunOptions {
  project?: string;
  env?: string;
  allowMissing?: boolean;
  shell?: boolean;
  mask: boolean;
}

export function register(program: Command): void {
  program
    .command("run")
    .argument("<command>", "program to start")
    .argument("[args...]", "its arguments, passed on unchanged")
    .description("run a command with the secrets in effect as environment variables; output is masked")
    .usage("[options] -- <command> [args...]")
    .option("-p, --project <name>", "project (default: project of .forge-env.json)")
    .option("--env <env>", `environment (default: ${DEFAULT_ENV})`)
    .option("--allow-missing", "start even if required keys are missing")
    .option("--shell", "run the command line through the system shell")
    .option("--no-mask", "do not mask secrets in the output (prints a warning; not for agents)")
    .passThroughOptions()
    .action(async (command: string, args: string[], opts: RunOptions) => {
      const env = opts.env === undefined ? DEFAULT_ENV : assertEnvName(opts.env);
      const ctx = projectContext(opts);
      if (ctx.project === null) warn(`No ${PROJECT_FILE} found and no -p given: using global values only.`);
      const store = readStore();
      const resolved = resolveEntries(store.entries, { project: ctx.project, env, map: ctx.file?.data.map });

      const missing = missingKeys(ctx.file?.data.required ?? [], resolved).sort();
      if (missing.length > 0) {
        const where = `project ${ctx.project}, env ${env}`;
        if (!opts.allowMissing) {
          throw new CliError(
            `Missing required keys (${where}): ${missing.join(", ")}. ` +
              'Add them with "forge-env add NAME", see "forge-env check", or use --allow-missing.',
            EXIT_MISSING,
          );
        }
        warn(`Missing required keys (${where}): ${missing.join(", ")}. Starting anyway (--allow-missing).`);
      }

      const secrets: Array<{ name: string; value: string }> = [];
      if (resolved.size > 0) {
        const vault = await openVault(store, { allowCreate: false });
        // Mapped names first: a shared value is labelled with the name the program reads.
        const items = [...resolved.values()].sort((a, b) => Number(a.name === a.storeName) - Number(b.name === b.storeName));
        const values = await Promise.all(items.map((r) => vault.decrypt(r.entry.cipher)));
        items.forEach((r, i) => secrets.push({ name: r.name, value: values[i] as string }));
      }

      // Stores written before NUL bytes were rejected may still hold one.
      const nul = secrets.filter((s) => hasNul(s.value)).map((s) => s.name);
      if (nul.length > 0) {
        throw new CliError(`Values with a NUL byte cannot be passed to a program: ${nul.join(", ")}. Replace them with "forge-env add".`);
      }

      let patterns = null;
      if (opts.mask) {
        const built = buildPatterns(secrets);
        if (built.tooShort.length > 0) {
          warn(`Not masked (shorter than ${MIN_MASK_LENGTH} characters): ${built.tooShort.join(", ")}.`);
        }
        if (built.patterns.maxLength > 0) patterns = built.patterns;
      } else {
        warn("Warning: output masking is off (--no-mask). Secret values printed by the command will be visible.");
      }

      const childEnv: NodeJS.ProcessEnv = { ...process.env };
      for (const s of secrets) childEnv[s.name] = s.value;
      const { exit } = runChild({ command, args, env: childEnv, shell: !!opts.shell, patterns });
      process.exitCode = await exit;
    });
}
