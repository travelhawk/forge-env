import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { CliError } from "./errors.js";
import { warn } from "./output.js";
import { readStore, updateStore } from "./store.js";
import { powershellPath } from "./which.js";

/** One entry of the old envault store (format version 1). */
export interface LegacySecret {
  name: string;
  /** "global" or a project name. */
  project: string;
  /** DPAPI (CurrentUser) ciphertext, base64. */
  cipher: string;
  createdAt: string | null;
}

export const LEGACY_GLOBAL = "global";

/** --from, else ENVAULT_STORE, else ~/.envault/store.json. */
export function legacyStorePath(from?: string): string {
  if (from !== undefined) return path.resolve(from);
  const override = process.env.ENVAULT_STORE;
  return override ? path.resolve(override) : path.join(os.homedir(), ".envault", "store.json");
}

function broken(file: string, detail: string): CliError {
  return new CliError(`The envault store ${file} is damaged (${detail}). Nothing was imported.`);
}

/** Reads and validates the whole file first, so a broken file imports nothing. */
export function readLegacyStore(file: string): LegacySecret[] {
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new CliError(`Cannot read ${file} (${(e as NodeJS.ErrnoException).code ?? "error"}). Nothing was imported.`);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // The parser message can quote file content, so it is not passed on.
    throw broken(file, "invalid JSON");
  }
  const data = raw as { version?: unknown; secrets?: unknown } | null;
  if (!data || typeof data !== "object" || data.version !== 1) throw broken(file, "expected version 1");
  if (!Array.isArray(data.secrets)) throw broken(file, "secrets missing");
  return data.secrets.map((s: unknown, i: number) => {
    const e = s as Partial<Record<keyof LegacySecret, unknown>> | null;
    if (!e || typeof e.name !== "string" || typeof e.project !== "string" || typeof e.cipher !== "string") {
      throw broken(file, `invalid entry ${i + 1}`);
    }
    return {
      name: e.name,
      project: e.project,
      cipher: e.cipher,
      createdAt: typeof e.createdAt === "string" ? e.createdAt : null,
    };
  });
}

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

// One line of base64 ciphertext in, one line "OK:<base64 plaintext>" or "ERR" out.
const UNPROTECT_SCRIPT = [
  "Add-Type -AssemblyName System.Security",
  "foreach ($c in [Console]::In.ReadToEnd().Split(\"`n\")) { try { " +
    "$d = [Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String($c.Trim()), $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); " +
    "[Console]::Out.WriteLine('OK:' + [Convert]::ToBase64String($d)) } catch { [Console]::Out.WriteLine('ERR') } }",
].join("; ");

/**
 * Decrypts all DPAPI ciphertexts in a single PowerShell call. Returns null
 * for each value that cannot be decrypted. Windows only.
 */
export function dpapiDecrypt(ciphers: string[]): Array<string | null> {
  if (ciphers.length === 0) return [];
  const r = spawnSync(powershellPath(), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", UNPROTECT_SCRIPT], {
    input: ciphers.map((c) => (BASE64.test(c) ? c : "")).join("\n"),
    encoding: "utf8",
    windowsHide: true,
    timeout: 120000,
    maxBuffer: 64 * 1024 * 1024,
    stdio: ["pipe", "pipe", "ignore"],
  });
  if (r.error) throw new CliError("Cannot start PowerShell to decrypt the envault values. Nothing was imported.");
  const lines = (r.stdout ?? "").split(/\r?\n/).filter((l) => l !== "");
  if (r.status !== 0 || lines.length !== ciphers.length) {
    throw new CliError("Decrypting the envault values with DPAPI failed. Nothing was imported.");
  }
  return lines.map((l, i) => (l.startsWith("OK:") && BASE64.test(ciphers[i] as string) ? Buffer.from(l.slice(3), "base64").toString("utf8") : null));
}

/**
 * Points once to "forge-env migrate" when an envault store exists (FR-14).
 * Never blocks or fails a command.
 */
export async function hintMigration(): Promise<void> {
  try {
    const file = legacyStorePath();
    if (!fs.existsSync(file)) return;
    const state = readStore().migrations?.envault;
    if (state?.hintShownAt || state?.completedAt) return;
    await updateStore((store) => {
      store.migrations = {
        ...store.migrations,
        envault: { ...store.migrations?.envault, hintShownAt: new Date().toISOString() },
      };
    });
    warn(`Found an envault store (${file}). Run "forge-env migrate" to move its secrets to forge-env.`);
  } catch {
    /* a hint is never worth an error */
  }
}
