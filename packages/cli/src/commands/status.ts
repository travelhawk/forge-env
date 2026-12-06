import type { Command } from "commander";
import { assertEnvName } from "../core/names.js";
import { out, outJson } from "../core/output.js";
import { storeFile } from "../core/paths.js";
import { DEFAULT_ENV } from "../core/resolve.js";
import { projectContext } from "../core/scope.js";
import { readStore } from "../core/store.js";

export function register(program: Command): void {
  program
    .command("status")
    .description("show project, environment, server link and key mode")
    .option("-p, --project <name>", "project name (default: from the project file)")
    .option("--env <env>", `environment (default: ${DEFAULT_ENV})`)
    .option("--json", "machine-readable output")
    .action((opts: { project?: string; env?: string; json?: boolean }) => {
      const env = opts.env === undefined ? DEFAULT_ENV : assertEnvName(opts.env);
      const ctx = projectContext(opts);
      const keyMode = readStore().key?.mode ?? null;
      // Server links arrive with release 2.
      const status = { project: ctx.project, projectFile: ctx.file?.path ?? null, env, link: null, keyMode, store: storeFile() };
      if (opts.json) {
        outJson(status);
        return;
      }
      const project =
        ctx.project === null ? "none (global values only)" : ctx.file ? `${ctx.project} (${ctx.file.path})` : ctx.project;
      out(`Project:   ${project}`);
      out(`Env:       ${env}`);
      out("Link:      none");
      out(`Key mode:  ${keyMode ?? "none yet (created on first add)"}`);
      out(`Store:     ${status.store}`);
    });
}
