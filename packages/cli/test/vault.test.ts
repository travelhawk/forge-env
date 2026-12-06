import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPair, keyIdOf } from "../src/core/crypto.js";
import { CliError } from "../src/core/errors.js";
import { keychainBackend, keyFilePath } from "../src/core/keyring.js";
import { storeFile } from "../src/core/paths.js";
import { readStore, updateStore } from "../src/core/store.js";
import { putValue } from "../src/core/entries.js";
import { openVault } from "../src/core/vault.js";
import { useTempHome } from "./home.js";
import type { TempHome } from "./home.js";

let t: TempHome;
let stderr: string;
beforeEach(() => {
  t = useTempHome();
  stderr = "";
  vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => {
    stderr += c.toString();
    return true;
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  t.cleanup();
});

async function addOne(name = "A", value = "secret-value-1") {
  return updateStore(async (s) => {
    const v = await openVault(s, { allowCreate: true });
    return putValue(s, v, { name, scope: "global", env: null, value });
  });
}

describe("vault key handling", () => {
  it("creates a key on first use in an empty store, in file mode, and says so once", async () => {
    await addOne();
    const s = readStore();
    expect(s.key).toMatchObject({ mode: "file" });
    expect(s.key!.id).toMatch(/^[0-9a-f]{16}$/);
    expect(fs.existsSync(keyFilePath(s.key!.id))).toBe(true);
    if (process.platform !== "win32") expect(fs.statSync(keyFilePath(s.key!.id)).mode & 0o777).toBe(0o600);
    expect(stderr.match(/store key was saved/g)).toHaveLength(1);
    await addOne("B", "x");
    expect(stderr.match(/store key was saved/g)).toHaveLength(1);
    expect(fs.readFileSync(storeFile(), "utf8")).not.toContain("AGE-SECRET-KEY");
  });

  it("reuses the key: fingerprints stay stable between runs", async () => {
    const first = await addOne("A", "same");
    const second = await addOne("B", "same");
    expect(second.fp).toBe(first.fp);
  });

  it("never creates a new key when the key is gone but the store has entries", async () => {
    await addOne();
    const id = readStore().key!.id;
    fs.rmSync(keyFilePath(id));
    const before = fs.readFileSync(storeFile(), "utf8");
    await expect(addOne("B", "y")).rejects.toThrow(CliError);
    await expect(addOne("B", "y")).rejects.toThrow(/doctor.*restore/);
    expect(fs.readFileSync(storeFile(), "utf8")).toBe(before);
    expect(fs.readdirSync(t.home).filter((f) => f.startsWith("key-"))).toEqual([]);
  });

  it("refuses a key that does not belong to the store", async () => {
    await addOne();
    const id = readStore().key!.id;
    const other = await generateKeyPair();
    fs.writeFileSync(keyFilePath(id), other.identity + "\n");
    await expect(addOne("B", "y")).rejects.toThrow(/does not match/);
  });

  it("creates a fresh key when the store is empty and its old key is gone", async () => {
    await addOne();
    const oldId = readStore().key!.id;
    fs.rmSync(keyFilePath(oldId));
    await updateStore((s) => {
      s.entries.length = 0;
    });
    await addOne("B", "y");
    expect(readStore().key!.id).not.toBe(oldId);
  });
});

describe("OS keychain backend", () => {
  // Uses a throwaway service name so the user's real entries are never touched.
  const service = `forge-env-test-${randomBytes(6).toString("hex")}`;

  it.runIf(process.platform === "linux")("uses a 0600 key file on Linux without Secret Service", async () => {
    vi.stubEnv("FORGE_ENV_KEY_MODE", "");
    vi.stubEnv("FORGE_ENV_KEYCHAIN_SERVICE", service);
    vi.stubEnv("DBUS_SESSION_BUS_ADDRESS", "unix:path=/nonexistent/forge-env-test-bus");
    vi.stubEnv("DISPLAY", "");
    await addOne();
    const s = readStore();
    expect(s.key!.mode).toBe("file");
    expect(fs.statSync(keyFilePath(s.key!.id)).mode & 0o777).toBe(0o600);
    expect(stderr).toMatch(/No OS keychain available/);
  });

  it("stores the key in the keychain when available, else falls back to a key file", async () => {
    vi.stubEnv("FORGE_ENV_KEY_MODE", "");
    vi.stubEnv("FORGE_ENV_KEYCHAIN_SERVICE", service);
    let id: string | undefined;
    try {
      await addOne();
      const s = readStore();
      id = s.key!.id;
      if (s.key!.mode === "keychain") {
        const identity = await keychainBackend.load(id);
        expect(identity).toMatch(/^AGE-SECRET-KEY-1/);
        expect(keyIdOf(await (await import("../src/core/crypto.js")).recipientOf(identity!))).toBe(id);
        expect(fs.existsSync(keyFilePath(id))).toBe(false);
      } else {
        expect(fs.existsSync(keyFilePath(id))).toBe(true);
        expect(stderr).toMatch(/No OS keychain available/);
      }
    } finally {
      if (id && readStore().key?.mode === "keychain") await keychainBackend.remove(id);
    }
    if (id) {
      const left = await keychainBackend.load(id).catch(() => null);
      expect(left).toBeNull();
    }
  });
});
