import type { Command } from "commander";
import { CliError } from "../core/errors.js";
import { EXIT_MISSING } from "../core/exitcodes.js";
import { assertEnvName } from "../core/names.js";
import { out, outJson } from "../core/output.js";
import { PROJECT_FILE } from "../core/projectfile.js";
import { DEFAULT_ENV, resolveEntries } from "../core/resolve.js";
import { describeLocation, projectContext } from "../core/scope.js";
import { readStore } from "../core/store.js";
import type { Entry } from "../core/store.js";

const MAX_CANDIDATES = 3;

interface Candidate {
  name: string;
  scope: string;
  env: string | null;
}

type KeyStatus =
  | { name: string; status: "present"; storeName: string; scope: string; env: string | null; fp: string }
  | { name: string; status: "missing"; candidates: Candidate[] };

function distance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(
        (prev[j] as number) + 1,
        (cur[j - 1] as number) + 1,
        (prev[j - 1] as number) + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[b.length] as number;
}

function tokens(name: string): string[] {
  return name.split("_").filter((t) => t.length >= 3);
}

/** Entries whose name looks like `key`: close in spelling, contained, or sharing a word. */
function candidates(key: string, entries: Entry[]): Candidate[] {
  const k = key.toUpperCase();
  const words = new Set(tokens(k));
  const scored: Array<Candidate & { d: number }> = [];
  const seen = new Set<string>();
  for (const e of entries) {
    const id = `${e.name}\0${e.scope}\0${e.env}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const n = e.name.toUpperCase();
    const d = distance(k, n);
    const similar =
      d <= Math.max(2, Math.floor(Math.max(k.length, n.length) / 3)) ||
      n.includes(k) ||
      k.includes(n) ||
      tokens(n).some((t) => words.has(t));
    if (similar) scored.push({ name: e.name, scope: e.scope, env: e.env, d });
  }
  return scored
    .sort((a, b) => a.d - b.d || a.name.localeCompare(b.name))
    .slice(0, MAX_CANDIDATES)
    .map(({ name, scope, env }) => ({ name, scope, env }));
}

export function register(program: Command): void {
  program
    .command("check")
    .description(`check that every required key of ${PROJECT_FILE} has a value (exit 3 if not)`)
    .option("-p, --project <name>", "project name (default: from the project file)")
    .option("--env <env>", `environment (default: ${DEFAULT_ENV})`)
    .option("--json", "machine-readable output")
    .action((opts: { project?: string; env?: string; json?: boolean }) => {
      const env = opts.env === undefined ? DEFAULT_ENV : assertEnvName(opts.env);
      const ctx = projectContext(opts);
      if (!ctx.file) throw new CliError(`No ${PROJECT_FILE} found. Run "forge-env init" first.`);
      const project = ctx.project as string;
      const store = readStore();
      const resolved = resolveEntries(store.entries, { project, env, map: ctx.file.data.map });
      const keys: KeyStatus[] = ctx.file.data.required.map((name) => {
        const r = resolved.get(name);
        return r
          ? { name, status: "present", storeName: r.storeName, scope: r.entry.scope, env: r.entry.env, fp: r.entry.fp }
          : { name, status: "missing", candidates: candidates(name, store.entries) };
      });
      const missing = keys.filter((k) => k.status === "missing").length;
      if (missing > 0) process.exitCode = EXIT_MISSING;

      if (opts.json) {
        outJson({ project, env, ok: missing === 0, keys });
        return;
      }
      out(`Project ${project}, env ${env}:`);
      if (keys.length === 0) {
        out(`No required keys in ${ctx.file.path}.`);
        return;
      }
      const width = Math.max(...keys.map((k) => k.name.length));
      for (const k of keys) {
        let detail: string;
        if (k.status === "present") {
          const via = k.storeName === k.name ? "" : ` via ${k.storeName}`;
          detail = `ok       ${describeLocation(k.scope, k.env)}${via}, fp ${k.fp}`;
        } else {
          const similar = k.candidates.map((c) => `${c.name} (${describeLocation(c.scope, c.env)})`).join(", ");
          detail = `missing${similar ? `  similar: ${similar}` : ""}`;
        }
        out(`  ${k.name.padEnd(width)}  ${detail}`);
      }
      if (missing > 0) {
        out(`${missing} of ${keys.length} required keys missing. Add them with "forge-env add NAME", or "forge-env map NAME TARGET".`);
      } else {
        out(`All ${keys.length} required keys are present.`);
      }
    });
}
