import { createRequire } from "node:module";
import { Command, CommanderError } from "commander";
import * as add from "./commands/add.js";
import * as agent from "./commands/agent.js";
import * as backup from "./commands/backup.js";
import * as check from "./commands/check.js";
import * as doctor from "./commands/doctor.js";
import * as importCmd from "./commands/import.js";
import * as init from "./commands/init.js";
import * as ls from "./commands/ls.js";
import * as map from "./commands/map.js";
import * as migrate from "./commands/migrate.js";
import * as mv from "./commands/mv.js";
import * as rm from "./commands/rm.js";
import * as run from "./commands/run.js";
import * as restore from "./commands/restore.js";
import * as status from "./commands/status.js";
import * as sync from "./commands/sync.js";
import { hintMigration } from "./core/envault.js";
import { CliError } from "./core/errors.js";
import { EXIT_ERROR, EXIT_OK } from "./core/exitcodes.js";
import { warn } from "./core/output.js";

// Each command module exports register(program). Add new commands here.
const commands: Array<{ register(program: Command): void }> = [add, importCmd, ls, rm, mv, run, init, check, map, status, sync, backup, restore, doctor, migrate, agent];

// Resolves to packages/cli/package.json from both src/ and dist/.
const { version } = createRequire(import.meta.url)("../package.json") as { version: string };

export function createProgram(): Command {
  const program = new Command();
  program
    .name("forge-env")
    .description("Secrets for AI-assisted development. forge-env never prints a secret value.")
    .version(version)
    // Lets run pass options after the command name on to the child.
    .enablePositionalOptions()
    .exitOverride()
    .configureOutput({
      writeOut: (s) => process.stdout.write(s),
      writeErr: (s) => process.stderr.write(s),
    });
  program.hook("preAction", async (_program, action) => {
    if (action.name() !== "migrate") await hintMigration();
  });
  for (const c of commands) c.register(program);
  return program;
}

/** Runs the CLI and returns the exit code. Never prints a stack trace. */
export async function main(argv: string[]): Promise<number> {
  try {
    process.exitCode = undefined;
    await createProgram().parseAsync(argv);
    const code = typeof process.exitCode === "number" ? process.exitCode : EXIT_OK;
    process.exitCode = undefined;
    return code;
  } catch (e) {
    if (e instanceof CliError) {
      warn(`Error: ${e.message}`);
      return e.exitCode;
    }
    if (e instanceof CommanderError) return e.exitCode === 0 ? EXIT_OK : EXIT_ERROR;
    // Third-party messages may quote input, including secret values.
    const code = (e as NodeJS.ErrnoException | null)?.code;
    warn(`Error: unexpected failure${typeof code === "string" ? ` (${code})` : ""}.`);
    return EXIT_ERROR;
  }
}
