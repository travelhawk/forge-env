import fs from "node:fs";
import path from "node:path";
import { CliError } from "./errors.js";
import { forgeHome } from "./paths.js";
import { ensureHome } from "./store.js";
import type { KeyMode } from "./store.js";

/** Where the store key lives. Values are age identities (AGE-SECRET-KEY-1...). */
export interface KeyBackend {
  mode: KeyMode;
  /** Returns null when no key with this id is stored. */
  load(id: string): Promise<string | null>;
  save(id: string, identity: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** Human-readable location, without any key material. */
  describe(id: string): string;
}

export function keychainService(): string {
  return process.env.FORGE_ENV_KEYCHAIN_SERVICE || "forge-env";
}

function keychainAccount(id: string): string {
  return `store-key-${id}`;
}

type KeyringModule = typeof import("@napi-rs/keyring");

let keyringModule: Promise<KeyringModule | null> | undefined;

/** The native module is optional: a failed load means "no keychain" (FR-02). */
function loadKeyring(): Promise<KeyringModule | null> {
  keyringModule ??= import("@napi-rs/keyring").then(
    (m) => m,
    () => null,
  );
  return keyringModule;
}

async function entry(id: string) {
  const mod = await loadKeyring();
  if (!mod) throw new CliError("The OS keychain module could not be loaded on this system.");
  // Without a pin, Linux falls back to the kernel keyring, which is lost on
  // reboot; failing here makes saveNewKey use the key file instead (FR-02).
  return new mod.AsyncEntry(keychainService(), keychainAccount(id), { linux: { store: "secret-service" } });
}

export const keychainBackend: KeyBackend = {
  mode: "keychain",
  async load(id) {
    return (await entry(id)).getPassword();
  },
  async save(id, identity) {
    await (await entry(id)).setPassword(identity);
  },
  async remove(id) {
    await (await entry(id)).deletePassword();
  },
  describe(id) {
    return `OS keychain (service "${keychainService()}", account "${keychainAccount(id)}")`;
  },
};

export function keyFilePath(id: string): string {
  return path.join(forgeHome(), `key-${id}.txt`);
}

export const fileBackend: KeyBackend = {
  mode: "file",
  async load(id) {
    let text: string;
    try {
      text = fs.readFileSync(keyFilePath(id), "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
    const line = text.split(/\r?\n/).find((l) => l.startsWith("AGE-SECRET-KEY-"));
    return line?.trim() ?? null;
  },
  async save(id, identity) {
    ensureHome();
    const file = keyFilePath(id);
    fs.writeFileSync(file, `# forge-env store key ${id}. Do not share or commit.\n${identity}\n`, {
      mode: 0o600,
      flag: "wx",
    });
    // mode is only applied on create and filtered by umask; make it explicit.
    fs.chmodSync(file, 0o600);
  },
  async remove(id) {
    fs.rmSync(keyFilePath(id), { force: true });
  },
  describe(id) {
    return `key file ${keyFilePath(id)}`;
  },
};

export function backendFor(mode: KeyMode): KeyBackend {
  return mode === "keychain" ? keychainBackend : fileBackend;
}

/**
 * FORGE_ENV_KEY_MODE: "file" forces the key file, "keychain" requires the OS
 * keychain, unset tries the keychain and falls back to the key file.
 */
export function requestedKeyMode(): KeyMode | "auto" {
  const v = process.env.FORGE_ENV_KEY_MODE;
  if (!v) return "auto";
  if (v === "file" || v === "keychain") return v;
  throw new CliError(`FORGE_ENV_KEY_MODE must be "file" or "keychain", not "${v}".`);
}

/** Whether the native keychain module loads here. Does not touch any keychain entry. */
export async function keychainModuleAvailable(): Promise<boolean> {
  return (await loadKeyring()) !== null;
}
