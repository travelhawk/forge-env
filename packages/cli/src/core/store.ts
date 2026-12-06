import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { CliError } from "./errors.js";
import { forgeHome, lockFile, storeFile } from "./paths.js";

export const FORMAT_VERSION = 1;
export const GLOBAL_SCOPE = "global";

export type KeyMode = "keychain" | "file";
/** "team" is reserved for release 2 (values that live on a team server). */
export type EntrySource = "local" | "team";

export interface Entry {
  id: string;
  name: string;
  /** "global" or a project name. */
  scope: string;
  /** null = default value for all environments. */
  env: string | null;
  /** age ciphertext, base64. */
  cipher: string;
  /** HMAC fingerprint, see fingerprint.ts. */
  fp: string;
  createdAt: string;
  updatedAt: string;
  source: EntrySource;
}

export interface KeyRef {
  /** Derived from the age recipient, see crypto.keyIdOf. */
  id: string;
  mode: KeyMode;
  createdAt: string;
}

/**
 * Unknown top-level and entry fields are kept as they are on read and write,
 * so later versions (team, org) can add fields without breaking older readers.
 */
export interface Store {
  formatVersion: number;
  key: KeyRef | null;
  /** The fingerprint secret, age-encrypted to the store key. */
  fpSecret: string | null;
  entries: Entry[];
  /** One-time imports from other tools (FR-14). */
  migrations?: { envault?: { hintShownAt?: string; completedAt?: string } };
}

export function emptyStore(): Store {
  return { formatVersion: FORMAT_VERSION, key: null, fpSecret: null, entries: [] };
}

/** Upgrade steps: MIGRATIONS[n] turns a version-n store into version n+1. */
const MIGRATIONS: Record<number, (store: Record<string, unknown>) => Record<string, unknown>> = {};

/** The store file exists but cannot be parsed. restore can recover from it. */
export class StoreDamagedError extends CliError {}

function corrupt(file: string, detail: string): CliError {
  return new StoreDamagedError(
    `Store file is damaged (${detail}): ${file}. Nothing was changed. Run "forge-env doctor", or restore from a backup with "forge-env restore <file>".`,
  );
}

export function parseStore(text: string, file = storeFile()): Store {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // The parser message can quote file content, so it is not passed on.
    throw corrupt(file, "invalid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw corrupt(file, "not an object");
  let data = raw as Record<string, unknown>;
  let version = data.formatVersion;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) {
    throw corrupt(file, "missing formatVersion");
  }
  if (version > FORMAT_VERSION) {
    throw new CliError(
      `Store format ${version} is newer than this forge-env supports (${FORMAT_VERSION}). Update forge-env.`,
    );
  }
  while (version < FORMAT_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) throw corrupt(file, `no upgrade path from format ${version}`);
    data = step(data);
    version += 1;
    data.formatVersion = version;
  }
  if (!Array.isArray(data.entries)) throw corrupt(file, "entries missing");
  for (const e of data.entries as unknown[]) {
    const entry = e as Partial<Entry> | null;
    if (
      !entry ||
      typeof entry.name !== "string" ||
      typeof entry.scope !== "string" ||
      typeof entry.cipher !== "string" ||
      !(entry.env === null || typeof entry.env === "string")
    ) {
      throw corrupt(file, "invalid entry");
    }
  }
  return {
    ...data,
    formatVersion: FORMAT_VERSION,
    key: (data.key as KeyRef | null | undefined) ?? null,
    fpSecret: (data.fpSecret as string | null | undefined) ?? null,
    entries: data.entries as Entry[],
  };
}

/** Reads the store. A missing file is an empty store; a damaged one is an error. */
export function readStore(): Store {
  const file = storeFile();
  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return emptyStore();
    throw new CliError(`Cannot read store file ${file} (${(e as NodeJS.ErrnoException).code ?? "error"}).`);
  }
  return parseStore(text, file);
}

export function ensureHome(): string {
  const home = forgeHome();
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  return home;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function renameWithRetry(from: string, to: string): void {
  // Windows refuses to replace a file another process has open for a moment.
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (attempt >= 20 || !(code === "EPERM" || code === "EBUSY" || code === "EACCES")) throw e;
      const until = Date.now() + 25;
      while (Date.now() < until) {
        /* short synchronous back-off */
      }
    }
  }
}

/** Writes the file via a temp file and rename, so a crash never leaves half a file. */
export function writeFileAtomic(file: string, content: string): void {
  const tmp = path.join(
    path.dirname(file),
    `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`,
  );
  const fd = fs.openSync(tmp, "wx", 0o600);
  try {
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  try {
    renameWithRetry(tmp, file);
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

export function serializeStore(store: Store): string {
  return JSON.stringify(store, null, 2) + "\n";
}

export function writeStore(store: Store): void {
  ensureHome();
  writeFileAtomic(storeFile(), serializeStore(store));
}

const LOCK_TIMEOUT_MS = 15000;
const LOCK_STALE_MS = 60000;

function processAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

export function lockIsStale(file: string): string | null {
  let content: string;
  let mtime: number;
  try {
    content = fs.readFileSync(file, "utf8");
    mtime = fs.statSync(file).mtimeMs;
  } catch {
    return null;
  }
  const pid = Number(content.split(" ")[0]);
  // A live owner keeps its lock however long it takes (e.g. a keychain unlock).
  // Age only frees a lock whose owner cannot be identified.
  if (Number.isInteger(pid) && pid > 0) return processAlive(pid) ? null : content;
  return Date.now() - mtime > LOCK_STALE_MS ? content : null;
}

/** Windows refuses to open a lock file another process is deleting (EPERM) for a moment. */
function lockBusy(code: string | undefined): boolean {
  if (code === "EEXIST") return true;
  return process.platform === "win32" && (code === "EPERM" || code === "EACCES" || code === "EBUSY");
}

async function acquireLock(): Promise<() => void> {
  ensureHome();
  const file = lockFile();
  const token = `${process.pid} ${crypto.randomBytes(6).toString("hex")}`;
  const started = Date.now();
  for (;;) {
    try {
      const fd = fs.openSync(file, "wx", 0o600);
      fs.writeSync(fd, token);
      fs.closeSync(fd);
      return () => {
        try {
          if (fs.readFileSync(file, "utf8") === token) fs.rmSync(file, { force: true });
        } catch {
          /* already gone */
        }
      };
    } catch (e) {
      if (!lockBusy((e as NodeJS.ErrnoException).code)) throw e;
    }
    const stale = lockIsStale(file);
    if (stale !== null) {
      try {
        if (fs.readFileSync(file, "utf8") === stale) fs.rmSync(file, { force: true });
      } catch {
        /* someone else cleaned up */
      }
      continue;
    }
    if (Date.now() - started > LOCK_TIMEOUT_MS) {
      throw new CliError(
        `The store is locked by another forge-env process. Try again; if no forge-env is running, delete ${file}.`,
      );
    }
    await sleep(15 + Math.floor(Math.random() * 30));
  }
}

/**
 * Runs `fn` on the current store under the store lock and writes the result
 * back if it changed. If `fn` throws, nothing is written.
 */
export async function updateStore<T>(fn: (store: Store) => T | Promise<T>): Promise<T> {
  const release = await acquireLock();
  try {
    const store = readStore();
    const before = serializeStore(store);
    const result = await fn(store);
    if (serializeStore(store) !== before) writeStore(store);
    return result;
  } finally {
    release();
  }
}

export function findEntry(store: Store, name: string, scope: string, env: string | null): Entry | undefined {
  return store.entries.find((e) => e.name === name && e.scope === scope && e.env === env);
}

export function newEntryId(): string {
  return crypto.randomUUID();
}
