import { createHash } from "node:crypto";
import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";

export interface KeyPair {
  /** AGE-SECRET-KEY-1... */
  identity: string;
  /** age1... */
  recipient: string;
}

export async function generateKeyPair(): Promise<KeyPair> {
  const identity = await generateX25519Identity();
  return { identity, recipient: await identityToRecipient(identity) };
}

export function recipientOf(identity: string): Promise<string> {
  return identityToRecipient(identity);
}

/** Short, stable id of a key, safe to store and show. */
export function keyIdOf(recipient: string): string {
  return createHash("sha256").update(recipient).digest("hex").slice(0, 16);
}

export async function encryptValue(recipient: string, plaintext: string | Uint8Array): Promise<string> {
  const e = new Encrypter();
  e.addRecipient(recipient);
  return Buffer.from(await e.encrypt(plaintext)).toString("base64");
}

export async function decryptBytes(identity: string, cipher: string): Promise<Uint8Array> {
  const d = new Decrypter();
  d.addIdentity(identity);
  return d.decrypt(Buffer.from(cipher, "base64"));
}

export async function decryptValue(identity: string, cipher: string): Promise<string> {
  const d = new Decrypter();
  d.addIdentity(identity);
  return d.decrypt(Buffer.from(cipher, "base64"), "text");
}
