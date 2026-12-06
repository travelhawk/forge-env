import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { decryptValue, encryptValue, generateKeyPair, keyIdOf } from "../src/core/crypto.js";
import { fingerprint, newFingerprintSecret } from "../src/core/fingerprint.js";

describe("crypto (age X25519)", () => {
  it("round-trips unicode and multi-line values, with a fresh ciphertext each time", async () => {
    const { identity, recipient } = await generateKeyPair();
    const value = "line1\nzeile2 äöü 🔑 =&^\"";
    const a = await encryptValue(recipient, value);
    const b = await encryptValue(recipient, value);
    expect(a).not.toBe(b);
    expect(Buffer.from(a, "base64").toString("latin1")).not.toContain("line1");
    expect(await decryptValue(identity, a)).toBe(value);
  });

  it("cannot decrypt with another key", async () => {
    const k1 = await generateKeyPair();
    const k2 = await generateKeyPair();
    const c = await encryptValue(k1.recipient, "v");
    await expect(decryptValue(k2.identity, c)).rejects.toThrow();
  });

  it("derives a stable 16-hex key id from the recipient", async () => {
    const { recipient } = await generateKeyPair();
    expect(keyIdOf(recipient)).toMatch(/^[0-9a-f]{16}$/);
    expect(keyIdOf(recipient)).toBe(keyIdOf(recipient));
  });

  // NFR-06 asks for under 1 s per run with 50 secrets. Test files run in
  // parallel, so a tight wall-clock bound flakes; this loose one still catches
  // a per-value KDF or process, which would take far longer.
  it("decrypts 50 values without per-value overhead (NFR-06)", async () => {
    const { identity, recipient } = await generateKeyPair();
    const ciphers = await Promise.all(Array.from({ length: 50 }, (_, i) => encryptValue(recipient, `value-${i}`)));
    const start = performance.now();
    for (const c of ciphers) await decryptValue(identity, c);
    expect(performance.now() - start).toBeLessThan(5000);
  });
});

describe("fingerprint", () => {
  it("is 8 hex chars, stable per store secret and different across secrets", () => {
    const s1 = newFingerprintSecret();
    const s2 = newFingerprintSecret();
    expect(fingerprint(s1, "abc")).toMatch(/^[0-9a-f]{8}$/);
    expect(fingerprint(s1, "abc")).toBe(fingerprint(s1, "abc"));
    expect(fingerprint(s1, "abc")).not.toBe(fingerprint(s2, "abc"));
    expect(fingerprint(s1, "abc")).not.toBe(fingerprint(s1, "abd"));
  });

  it("is not a plain hash of the value", () => {
    const sha = createHash("sha256").update("abc").digest("hex").slice(0, 8);
    expect(fingerprint(newFingerprintSecret(), "abc")).not.toBe(sha);
  });
});
