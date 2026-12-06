import { GLOBAL_SCOPE } from "./store.js";
import type { Entry } from "./store.js";

export const DEFAULT_ENV = "development";

export interface ResolveOptions {
  /** null = outside a project: only global values. */
  project: string | null;
  env: string;
  /** Project name -> store name (FR-07), applied before the lookup. */
  map?: Record<string, string>;
}

export interface Resolved {
  /** Name the value is exposed as (the project's name for mapped keys). */
  name: string;
  /** Name of the entry in the store. */
  storeName: string;
  entry: Entry;
}

/** FR-09: project+env -> project -> global+env -> global. */
export function lookup(entries: Entry[], storeName: string, project: string | null, env: string): Entry | undefined {
  const order: Array<[string, string | null]> = [];
  if (project !== null) order.push([project, env], [project, null]);
  order.push([GLOBAL_SCOPE, env], [GLOBAL_SCOPE, null]);
  for (const [scope, e] of order) {
    const hit = entries.find((x) => x.name === storeName && x.scope === scope && x.env === e);
    if (hit) return hit;
  }
  return undefined;
}

/**
 * All values in effect for a project and environment, keyed by exposed name.
 * A mapped name always resolves through its target, even if an entry with
 * the mapped name itself exists; a missing target makes the name missing.
 */
export function resolveEntries(entries: Entry[], opts: ResolveOptions): Map<string, Resolved> {
  const result = new Map<string, Resolved>();
  const names = new Set<string>();
  for (const e of entries) {
    if (e.scope === GLOBAL_SCOPE || e.scope === opts.project) names.add(e.name);
  }
  for (const name of [...names].sort()) {
    const entry = lookup(entries, name, opts.project, opts.env);
    if (entry) result.set(name, { name, storeName: name, entry });
  }
  for (const [local, storeName] of Object.entries(opts.map ?? {})) {
    const entry = lookup(entries, storeName, opts.project, opts.env);
    if (entry) result.set(local, { name: local, storeName, entry });
    else result.delete(local);
  }
  return result;
}

export function missingKeys(required: string[], resolved: Map<string, Resolved>): string[] {
  return required.filter((k) => !resolved.has(k));
}
