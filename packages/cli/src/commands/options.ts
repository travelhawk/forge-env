import type { Command } from "commander";

/** -p/--project, --global and --env, shared by commands that pick one location. */
export function withScopeOptions(cmd: Command): Command {
  return cmd
    .option("-p, --project <name>", "project scope (default: project of .forge-env.json, else global)")
    .option("--global", "global scope, even inside a project")
    .option("--env <env>", "environment, e.g. production (default: the default value)");
}
