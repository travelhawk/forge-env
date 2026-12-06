import { decryptBytes, decryptValue, encryptValue, generateKeyPair, keyIdOf, recipientOf } from "./crypto.js";
import { CliError } from "./errors.js";
import { fingerprint, newFingerprintSecret } from "./fingerprint.js";
import { backendFor, fileBackend, keychainBackend, requestedKeyMode } from "./keyring.js";
import type { KeyBackend } from "./keyring.js";
import { warn } from "./output.js";
import type { KeyMode, Store } from "./store.js";

/** The unlocked store key and fingerprint secret. Never print any field. */
export interface Vault {
  keyId: string;
  mode: KeyMode;
  identity: string;
  recipient: string;
  fpSecret: Uint8Array;
  encrypt(value: string): Promise<string>;
  decrypt(cipher: string): Promise<string>;
  fingerprint(value: string): string;
}

function makeVault(keyId: string, mode: KeyMode, identity: string, recipient: string, fpSecret: Uint8Array): Vault {
  return {
    keyId,
    mode,
    identity,
    recipient,
    fpSecret,
    encrypt: (value) => encryptValue(recipient, value),
    decrypt: (cipher) => decryptValue(identity, cipher),
    fingerprint: (value) => fingerprint(fpSecret, value),
  };
}

async function saveNewKey(id: string, identity: string): Promise<KeyBackend> {
  const requested = requestedKeyMode();
  if (requested !== "file") {
    try {
      await keychainBackend.save(id, identity);
      if ((await keychainBackend.load(id)) === identity) return keychainBackend;
    } catch {
      /* no usable keychain; handled below */
    }
    if (requested === "keychain") {
      throw new CliError(
        'FORGE_ENV_KEY_MODE=keychain is set, but the OS keychain is not usable. Unset it to use a key file.',
      );
    }
  }
  await fileBackend.save(id, identity);
  const why = requested === "file" ? "FORGE_ENV_KEY_MODE=file is set." : "No OS keychain available.";
  warn(
    `${why} The store key was saved to ${fileBackend.describe(id)} (owner-only). Run "forge-env doctor" for details.`,
  );
  return fileBackend;
}

async function createKey(store: Store): Promise<Vault> {
  const { identity, recipient } = await generateKeyPair();
  const id = keyIdOf(recipient);
  const backend = await saveNewKey(id, identity);
  const secret = newFingerprintSecret();
  store.key = { id, mode: backend.mode, createdAt: new Date().toISOString() };
  store.fpSecret = await encryptValue(recipient, secret);
  return makeVault(id, backend.mode, identity, recipient, secret);
}

function keyUnavailable(store: Store, reason: string): CliError {
  const n = store.entries.length;
  return new CliError(
    `${reason} The store has ${n} ${n === 1 ? "entry" : "entries"}, so forge-env will not create a new key. ` +
      'Run "forge-env doctor", or restore from a backup with "forge-env restore <file>".',
  );
}

/**
 * Unlocks the store key. A new key is only ever created while the store has no
 * entries (FR-01); creating one mutates `store`, so call this inside
 * updateStore when `allowCreate` is set.
 */
export async function openVault(store: Store, opts: { allowCreate: boolean }): Promise<Vault> {
  const empty = store.entries.length === 0;
  if (!store.key) {
    if (!empty) throw keyUnavailable(store, "The store has no key record.");
    if (!opts.allowCreate) throw new CliError('The store is empty. Add a secret first: "forge-env add NAME".');
    return createKey(store);
  }
  const { id, mode } = store.key;
  const backend = backendFor(mode);
  let identity: string | null = null;
  try {
    identity = await backend.load(id);
  } catch {
    identity = null;
  }
  if (identity === null) {
    if (empty && opts.allowCreate) return createKey(store);
    throw keyUnavailable(store, `The store key ${id} could not be read from the ${backend.describe(id)}.`);
  }
  let recipient: string;
  try {
    recipient = await recipientOf(identity);
  } catch {
    throw keyUnavailable(store, `The stored key for ${id} is not a valid age key.`);
  }
  if (keyIdOf(recipient) !== id) {
    if (empty && opts.allowCreate) return createKey(store);
    throw keyUnavailable(store, `The key in the ${backend.describe(id)} does not match this store.`);
  }
  if (!store.fpSecret) throw keyUnavailable(store, "The store has no fingerprint secret.");
  let secret: Uint8Array;
  try {
    secret = await decryptBytes(identity, store.fpSecret);
  } catch {
    throw keyUnavailable(store, "The fingerprint secret could not be decrypted with the store key.");
  }
  return makeVault(id, mode, identity, recipient, secret);
}
