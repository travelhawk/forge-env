import { createHmac, randomBytes } from "node:crypto";

export function newFingerprintSecret(): Buffer {
  return randomBytes(32);
}

/** Keyed so short values cannot be brute-forced from the fingerprint alone (FR-03). */
export function fingerprint(secret: Uint8Array, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex").slice(0, 8);
}
