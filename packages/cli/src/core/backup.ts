import { armor, Decrypter, Encrypter } from "age-encryption";
import { CliError } from "./errors.js";
import { assertTty, readHidden } from "./input.js";
import { assertEnvName, assertProjectName, assertStorableValue, isKeyName } from "./names.js";
import { GLOBAL_SCOPE } from "./store.js";
import type { Store } from "./store.js";
import type { Vault } from "./vault.js";

export const BACKUP_KIND = "forge-env-backup";
export const BACKUP_VERSION = 1;
const MIN_PASSPHRASE = 8;

export interface BackupEntry {
  id: string;
  name: string;
  scope: string;
  env: string | null;
  /** Plaintext; a backup payload only ever exists in memory or passphrase-encrypted. */
  value: string;
  createdAt: string;
  updatedAt: string;
}

export interface BackupPayload {
  kind: typeof BACKUP_KIND;
  formatVersion: number;
  createdAt: string;
  /** Fingerprint secret, base64, so fingerprints survive a move (FR-03). */
  fpSecret: string;
  entries: BackupEntry[];
}

/** Only the personal store: team values (release 2) are never part of a backup. */
export async function buildBackup(store: Store, vault: Vault): Promise<BackupPayload> {
  const local = store.entries.filter((e) => e.source === "local");
  const values = await Promise.all(local.map((e) => vault.decrypt(e.cipher)));
  return {
    kind: BACKUP_KIND,
    formatVersion: BACKUP_VERSION,
    createdAt: new Date().toISOString(),
    fpSecret: Buffer.from(vault.fpSecret).toString("base64"),
    entries: local.map((e, i) => ({
      id: e.id,
      name: e.name,
      scope: e.scope,
      env: e.env,
      value: values[i] as string,
      createdAt: e.createdAt,
      updatedAt: e.updatedAt,
    })),
  };
}

/** age passphrase (scrypt) encryption, ASCII-armored so the file survives copy and paste. */
export async function sealBackup(payload: BackupPayload, passphrase: string): Promise<string> {
  const e = new Encrypter();
  e.setPassphrase(passphrase);
  return armor.encode(await e.encrypt(JSON.stringify(payload)));
}

const INVALID = "This file is not a valid forge-env backup.";

export async function openBackup(text: string, passphrase: string): Promise<BackupPayload> {
  let plain: string;
  try {
    const d = new Decrypter();
    d.addPassphrase(passphrase);
    plain = await d.decrypt(armor.decode(text), "text");
  } catch {
    throw new CliError("Wrong passphrase, or not a forge-env backup. Nothing was changed.");
  }
  let raw: unknown;
  try {
    raw = JSON.parse(plain);
  } catch {
    throw new CliError(INVALID);
  }
  const data = raw as Partial<BackupPayload> | null;
  if (!data || data.kind !== BACKUP_KIND || typeof data.fpSecret !== "string" || !Array.isArray(data.entries)) {
    throw new CliError(INVALID);
  }
  if (data.formatVersion !== BACKUP_VERSION) {
    throw new CliError(`Backup format ${String(data.formatVersion)} is not supported by this forge-env. Update forge-env.`);
  }
  if (Buffer.from(data.fpSecret, "base64").length !== 32) throw new CliError(INVALID);
  for (const e of data.entries as Partial<BackupEntry>[]) {
    // Messages name the field only; an entry's value is never quoted.
    const ok =
      !!e &&
      typeof e.id === "string" &&
      typeof e.name === "string" &&
      isKeyName(e.name) &&
      typeof e.scope === "string" &&
      (e.env === null || typeof e.env === "string") &&
      typeof e.value === "string" &&
      e.value !== "" &&
      typeof e.createdAt === "string" &&
      typeof e.updatedAt === "string";
    if (!ok) throw new CliError(`${INVALID} (invalid entry)`);
    assertStorableValue(e.name as string, e.value as string);
    if (e.scope !== GLOBAL_SCOPE) assertProjectName(e.scope as string);
    if (e.env !== null) assertEnvName(e.env as string);
  }
  return data as BackupPayload;
}

/** Asks twice, hidden. Aborts without a terminal. */
export async function askNewPassphrase(): Promise<string> {
  assertTty("backup");
  const first = await readHidden("Backup passphrase: ");
  if (first.length < MIN_PASSPHRASE) {
    throw new CliError(`The passphrase must have at least ${MIN_PASSPHRASE} characters. Nothing was written.`);
  }
  const second = await readHidden("Repeat passphrase: ");
  if (first !== second) throw new CliError("The passphrases do not match. Nothing was written.");
  return first;
}
