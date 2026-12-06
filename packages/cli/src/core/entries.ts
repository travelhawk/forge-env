import { findEntry, newEntryId } from "./store.js";
import type { Store } from "./store.js";
import type { Vault } from "./vault.js";

export interface PutResult {
  name: string;
  fp: string;
  /** Fingerprint of the replaced value, null for a new entry. */
  oldFp: string | null;
}

/** Encrypts and stores one value, replacing an entry with the same name, scope and env. */
export async function putValue(
  store: Store,
  vault: Vault,
  target: { name: string; scope: string; env: string | null; value: string },
): Promise<PutResult> {
  const now = new Date().toISOString();
  const cipher = await vault.encrypt(target.value);
  const fp = vault.fingerprint(target.value);
  const existing = findEntry(store, target.name, target.scope, target.env);
  if (existing) {
    const oldFp = existing.fp;
    Object.assign(existing, { cipher, fp, updatedAt: now, source: "local" });
    return { name: target.name, fp, oldFp };
  }
  store.entries.push({
    id: newEntryId(),
    name: target.name,
    scope: target.scope,
    env: target.env,
    cipher,
    fp,
    createdAt: now,
    updatedAt: now,
    source: "local",
  });
  return { name: target.name, fp, oldFp: null };
}
