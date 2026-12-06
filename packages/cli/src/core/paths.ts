import os from "node:os";
import path from "node:path";

export function forgeHome(): string {
  const override = process.env.FORGE_ENV_HOME;
  return override ? path.resolve(override) : path.join(os.homedir(), ".forge-env");
}

export function storeFile(): string {
  return path.join(forgeHome(), "store.json");
}

export function lockFile(): string {
  return path.join(forgeHome(), "store.lock");
}

export function keyFile(): string {
  return path.join(forgeHome(), "key.txt");
}
