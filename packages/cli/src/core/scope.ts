import { CliError } from "./errors.js";
import { assertEnvName, assertProjectName } from "./names.js";
import { findProjectFile } from "./projectfile.js";
import type { FoundProjectFile } from "./projectfile.js";
import { GLOBAL_SCOPE } from "./store.js";

export interface ScopeOptions {
  project?: string;
  global?: boolean;
  env?: string;
}

export interface ProjectContext {
  /** null = outside any project: only global values apply. */
  project: string | null;
  /** The discovered project file, if any. `-p` only overrides the name. */
  file: FoundProjectFile | null;
}

export function projectContext(opts: { project?: string }, cwd: string = process.cwd()): ProjectContext {
  const file = findProjectFile(cwd);
  if (opts.project !== undefined) return { project: assertProjectName(opts.project), file };
  return { project: file?.data.project ?? null, file };
}

export interface Target {
  scope: string;
  env: string | null;
  ctx: ProjectContext | null;
}

/**
 * Where a write goes: -p, else --global, else the project of the project
 * file, else global.
 */
export function targetScope(opts: ScopeOptions, cwd: string = process.cwd()): Target {
  if (opts.project !== undefined && opts.global) throw new CliError("Use either --project or --global, not both.");
  const env = opts.env === undefined ? null : assertEnvName(opts.env);
  if (opts.global) return { scope: GLOBAL_SCOPE, env, ctx: null };
  const ctx = projectContext(opts, cwd);
  return { scope: ctx.project ?? GLOBAL_SCOPE, env, ctx };
}

export function describeLocation(scope: string, env: string | null): string {
  const where = scope === GLOBAL_SCOPE ? "global" : `project ${scope}`;
  return env === null ? where : `${where}, env ${env}`;
}
