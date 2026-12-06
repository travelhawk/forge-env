import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, vi } from "vitest";
import { main } from "../src/cli.js";
import { storeFile } from "../src/core/paths.js";
import { readStore } from "../src/core/store.js";
import { openVault } from "../src/core/vault.js";

export { useTempHome } from "./home.js";
export type { TempHome } from "./home.js";

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Runs the CLI in-process and captures its output. */
export async function runCli(args: string[], opts: { cwd?: string } = {}): Promise<CliResult> {
  let stdout = "";
  let stderr = "";
  const outSpy = vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    stdout += chunk.toString();
    return true;
  });
  const errSpy = vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
    stderr += chunk.toString();
    return true;
  });
  const prevCwd = process.cwd();
  if (opts.cwd) process.chdir(opts.cwd);
  try {
    const code = await main(["node", "forge-env", ...args]);
    return { code, stdout, stderr };
  } finally {
    if (opts.cwd) process.chdir(prevCwd);
    outSpy.mockRestore();
    errSpy.mockRestore();
  }
}

/** NFR-01: a value must not appear in output, nor in the store as plaintext or plain hash. */
export function expectNoLeak(values: string[], ...outputs: CliResult[]): void {
  let storeText = "";
  try {
    storeText = fs.readFileSync(storeFile(), "utf8");
  } catch {
    /* no store yet */
  }
  for (const value of values) {
    for (const r of outputs) {
      expect(r.stdout).not.toContain(value);
      expect(r.stderr).not.toContain(value);
    }
    expect(storeText).not.toContain(value);
    const sha = createHash("sha256").update(value).digest("hex");
    expect(storeText).not.toContain(sha.slice(0, 8));
  }
}

export async function decryptEntry(name: string, scope: string, env: string | null = null): Promise<string> {
  const store = readStore();
  const entry = store.entries.find((e) => e.name === name && e.scope === scope && e.env === env);
  if (!entry) throw new Error(`no entry ${name} in ${scope}/${env}`);
  const vault = await openVault(store, { allowCreate: false });
  return vault.decrypt(entry.cipher);
}

export function writeProject(dir: string, data: unknown): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".forge-env.json"), JSON.stringify(data));
}

export const BUILT_CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "dist", "index.js");
/** Tests that need separate processes run the built CLI; CI builds before testing. */
export const hasBuiltCli = fs.existsSync(BUILT_CLI) || !!process.env.CI;

/** Starts the built CLI in its own process, with the current (stubbed) env and stdin as a pipe. */
export function startCli(args: string[], opts: { cwd?: string } = {}) {
  const child = spawn(process.execPath, [BUILT_CLI, ...args], { cwd: opts.cwd, env: process.env });
  const r: CliResult = { code: 1, stdout: "", stderr: "" };
  child.stdout.on("data", (d: Buffer) => (r.stdout += d.toString()));
  child.stderr.on("data", (d: Buffer) => (r.stderr += d.toString()));
  const done = new Promise<CliResult>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) => resolve({ ...r, code: code ?? 1 }));
  });
  return { child, output: r, done };
}

export function spawnCli(args: string[], opts: { cwd?: string; input?: string } = {}): Promise<CliResult> {
  const { child, done } = startCli(args, opts);
  child.stdin.end(opts.input ?? "");
  return done;
}
