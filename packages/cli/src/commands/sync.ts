import type { Command } from "commander";
import { runChild } from "../core/child.js";
import { CliError } from "../core/errors.js";
import { EXIT_ERROR } from "../core/exitcodes.js";
import { buildPatterns } from "../core/mask.js";
import type { Patterns } from "../core/mask.js";
import { assertEnvName } from "../core/names.js";
import { out, warn } from "../core/output.js";
import { PROJECT_FILE } from "../core/projectfile.js";
import { DEFAULT_ENV, missingKeys, resolveEntries } from "../core/resolve.js";
import { projectContext } from "../core/scope.js";
import { readStore } from "../core/store.js";
import { openVault } from "../core/vault.js";
import { findExecutable } from "../core/which.js";

interface SyncOptions {
  project?: string;
  env?: string;
  dryRun?: boolean;
}

interface Destination {
  tool: string;
  install: string;
  target: string;
  /** Arguments for one key; the value goes to stdin. */
  args(name: string): string[];
}

const VERCEL_ENVS = ["development", "preview", "production"];
const REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

async function sendOne(tool: string, args: string[], value: string, patterns: Patterns): Promise<number> {
  const { child, exit } = runChild({ command: tool, args, env: process.env, shell: false, patterns, stdin: "pipe" });
  // A tool that exits without reading stdin must not crash forge-env.
  child.stdin?.on("error", () => {});
  child.stdin?.end(value);
  return exit;
}

async function sync(dest: Destination, opts: SyncOptions, env: string): Promise<void> {
  const ctx = projectContext(opts);
  if (ctx.project === null) {
    throw new CliError(`sync needs a project. Run it inside a project with ${PROJECT_FILE}, or pass -p <project>.`);
  }
  const store = readStore();
  const resolved = resolveEntries(store.entries, { project: ctx.project, env, map: ctx.file?.data.map });
  const items = [...resolved.values()].sort((a, b) => a.name.localeCompare(b.name));
  if (items.length === 0) {
    throw new CliError(`No values in effect for project ${ctx.project}, env ${env}. Nothing to sync.`);
  }
  const missing = missingKeys(ctx.file?.data.required ?? [], resolved).sort();

  out(`Target:  ${dest.target}`);
  out(`Source:  project ${ctx.project}, env ${env}`);
  out(`Keys (${items.length}): ${items.map((i) => i.name).join(", ")}`);
  if (missing.length > 0) warn(`Missing required keys, not synced: ${missing.join(", ")}.`);
  if (opts.dryRun) {
    out("Dry run: nothing was sent.");
    return;
  }
  if (findExecutable(dest.tool) === null) {
    throw new CliError(`${dest.tool} not found on PATH. ${dest.install} Nothing was sent.`);
  }

  const vault = await openVault(store, { allowCreate: false });
  const secrets = await Promise.all(items.map(async (i) => ({ name: i.name, value: await vault.decrypt(i.entry.cipher) })));
  // Masks the tool's own output, in case it echoes what it received.
  const { patterns } = buildPatterns(secrets);
  const failed: string[] = [];
  for (const s of secrets) {
    let code: number;
    try {
      code = await sendOne(dest.tool, dest.args(s.name), s.value, patterns);
    } catch {
      code = EXIT_ERROR;
    }
    if (code !== 0) failed.push(s.name);
  }
  if (failed.length > 0) {
    throw new CliError(
      `Failed (${failed.length} of ${secrets.length}): ${failed.join(", ")}. The other keys were sent. See the ${dest.tool} output above.`,
    );
  }
  out(`Sent ${secrets.length} ${secrets.length === 1 ? "key" : "keys"} to ${dest.target}.`);
}

export function register(program: Command): void {
  const cmd = program
    .command("sync")
    .description("send the values in effect for a project to GitHub or Vercel; values go only via stdin");

  cmd
    .command("gh")
    .description("set GitHub Actions secrets with gh, one per key")
    .option("--repo <owner/repo>", "target repository (default: the repository of the current directory)")
    .option("-p, --project <name>", "project (default: project of .forge-env.json)")
    .option("--env <env>", `forge-env environment to read (default: ${DEFAULT_ENV})`)
    .option("--dry-run", "only show target and key names")
    .action(async (opts: SyncOptions & { repo?: string }) => {
      if (opts.repo !== undefined && !REPO.test(opts.repo)) {
        throw new CliError(`Invalid --repo "${opts.repo}". Use owner/repo.`);
      }
      const env = opts.env === undefined ? DEFAULT_ENV : assertEnvName(opts.env);
      const repo = opts.repo;
      await sync(
        {
          tool: "gh",
          install: 'Install GitHub CLI (https://cli.github.com) and run "gh auth login".',
          target: `GitHub Actions secrets, ${repo === undefined ? "repository of the current directory" : `repository ${repo}`}`,
          args: (name) => ["secret", "set", name, ...(repo === undefined ? [] : ["--repo", repo])],
        },
        opts,
        env,
      );
    });

  cmd
    .command("vercel")
    .description("add Vercel environment variables with vercel, one per key")
    .option("--env <env>", `environment, used for forge-env and Vercel: ${VERCEL_ENVS.join(", ")} (required)`)
    .option("-p, --project <name>", "project (default: project of .forge-env.json)")
    .option("--dry-run", "only show target and key names")
    .action(async (opts: SyncOptions) => {
      if (opts.env === undefined || !VERCEL_ENVS.includes(opts.env)) {
        throw new CliError(
          `sync vercel needs --env development, preview or production${opts.env === undefined ? "" : `, not "${opts.env}"`}.`,
        );
      }
      const env = opts.env;
      await sync(
        {
          tool: "vercel",
          install: 'Install the Vercel CLI ("npm i -g vercel"), then run "vercel link" in the project.',
          target: `Vercel environment ${env} (project linked in the current directory)`,
          args: (name) => ["env", "add", name, env, "--force"],
        },
        opts,
        env,
      );
    });
}
