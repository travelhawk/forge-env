import type { Command } from "commander";
import { assertEnvName } from "../core/names.js";
import { out, outJson } from "../core/output.js";
import { DEFAULT_ENV, resolveEntries } from "../core/resolve.js";
import { projectContext } from "../core/scope.js";
import { GLOBAL_SCOPE, readStore } from "../core/store.js";
import type { Entry } from "../core/store.js";

interface LsOptions {
  project?: string;
  env?: string;
  all?: boolean;
  json?: boolean;
}

interface Row {
  name: string;
  storeName: string;
  scope: string;
  env: string | null;
  fp: string;
  createdAt: string;
  updatedAt: string;
  source: string;
}

function row(name: string, e: Entry): Row {
  return {
    name,
    storeName: e.name,
    scope: e.scope,
    env: e.env,
    fp: e.fp,
    createdAt: e.createdAt,
    updatedAt: e.updatedAt,
    source: e.source,
  };
}

function scopeOrder(scope: string): string {
  return scope === GLOBAL_SCOPE ? "" : scope;
}

function printTable(rows: Row[]): void {
  const cells = rows.map((r) => [
    r.name === r.storeName ? r.name : `${r.name} -> ${r.storeName}`,
    r.scope,
    r.env ?? "-",
    r.fp,
    r.updatedAt.slice(0, 10),
    r.source,
  ]);
  const header = ["NAME", "SCOPE", "ENV", "FP", "UPDATED", "SOURCE"];
  const widths = header.map((h, i) => Math.max(h.length, ...cells.map((c) => (c[i] as string).length)));
  for (const line of [header, ...cells]) {
    out(line.map((c, i) => (i === line.length - 1 ? c : c.padEnd(widths[i] as number))).join("  "));
  }
}

export function register(program: Command): void {
  program
    .command("ls")
    .description("list secrets: names, scope, env, fingerprint, date, source - never values")
    .option("-p, --project <name>", "show the values in effect for this project")
    .option("--env <env>", `environment for the effective view (default: ${DEFAULT_ENV})`)
    .option("--all", "list every entry, even inside a project")
    .option("--json", "machine-readable output")
    .action((opts: LsOptions) => {
      const env = opts.env === undefined ? undefined : assertEnvName(opts.env);
      const store = readStore();
      const ctx = opts.all ? null : projectContext(opts);
      let rows: Row[];
      let view: { project: string | null; env: string | null };
      if (ctx?.project) {
        const effectiveEnv = env ?? DEFAULT_ENV;
        const resolved = resolveEntries(store.entries, {
          project: ctx.project,
          env: effectiveEnv,
          map: ctx.file?.data.map,
        });
        rows = [...resolved.values()].map((r) => row(r.name, r.entry)).sort((a, b) => a.name.localeCompare(b.name));
        view = { project: ctx.project, env: effectiveEnv };
      } else {
        rows = store.entries
          .filter((e) => env === undefined || e.env === env)
          .map((e) => row(e.name, e))
          .sort(
            (a, b) =>
              scopeOrder(a.scope).localeCompare(scopeOrder(b.scope)) ||
              a.name.localeCompare(b.name) ||
              (a.env ?? "").localeCompare(b.env ?? ""),
          );
        view = { project: null, env: env ?? null };
      }

      if (opts.json) {
        outJson({ ...view, entries: rows });
        return;
      }
      if (view.project !== null) out(`Project ${view.project}, env ${view.env}: values in effect`);
      if (rows.length === 0) {
        out(
          store.entries.length === 0
            ? 'No secrets stored. Copy a value, then run "forge-env add NAME".'
            : "No matching secrets.",
        );
        return;
      }
      printTable(rows);
    });
}
