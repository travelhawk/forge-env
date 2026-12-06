import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { keyFilePath } from "../../src/core/keyring.js";
import { storeFile } from "../../src/core/paths.js";
import { readStore } from "../../src/core/store.js";
import { expectNoLeak, runCli, useTempHome, writeProject } from "../helpers.js";
import type { CliResult, TempHome } from "../helpers.js";
import { fakeTools } from "../tools.js";

const io = vi.hoisted(() => ({ stdin: "" }));
vi.mock("../../src/core/input.js", () => ({
  readStdin: async () => io.stdin,
  readHidden: async () => "",
}));

const SECRET = "doctor-secret-value-42";

let t: TempHome;
let repo: string;
const outputs: CliResult[] = [];

async function cli(args: string[], cwd = repo) {
  const r = await runCli(args, { cwd });
  outputs.push(r);
  return r;
}

beforeEach(() => {
  t = useTempHome();
  outputs.length = 0;
  repo = path.join(t.root, "repo");
  writeProject(repo, { project: "shop", required: ["API_KEY", "DATABASE_URL"] });
  fakeTools(t.root, ["gh"]);
  // Only the fake gh, so a real vercel on this machine does not count.
  vi.stubEnv("PATH", path.join(t.root, "bin"));
});
afterEach(() => {
  expectNoLeak([SECRET], ...outputs);
  t.cleanup();
});

async function addSecret() {
  io.stdin = SECRET;
  expect((await cli(["add", "API_KEY", "--stdin"])).code).toBe(0);
}

describe("doctor (FR-16)", () => {
  it("reports key mode, store, format, project file and tools as JSON", async () => {
    await addSecret();
    const r = await cli(["doctor", "--json"]);
    expect(r.code).toBe(0);
    const d = JSON.parse(r.stdout);
    expect(d.ok).toBe(true);
    expect(d.key).toMatchObject({ mode: "file", readable: true, location: expect.stringContaining("key-") });
    expect(d.store).toMatchObject({ path: storeFile(), readable: true, formatVersion: 1, supportedFormatVersion: 1, entries: 1 });
    expect(d.project).toMatchObject({ project: "shop", path: path.join(repo, ".forge-env.json"), required: 2 });
    expect(d.tools.gh).toContain(path.join(t.root, "bin"));
    expect(d.tools.vercel).toBeNull();

    const text = await cli(["doctor"]);
    expect(text.code).toBe(0);
    expect(text.stdout).toMatch(/key file/);
    expect(text.stdout).toMatch(/vercel.*not found/);
  });

  it("is fine with a fresh home and no project", async () => {
    const r = await cli(["doctor", "--json"], t.root);
    expect(r.code).toBe(0);
    const d = JSON.parse(r.stdout);
    expect(d.store).toMatchObject({ exists: false, entries: 0 });
    expect(d.key).toMatchObject({ mode: null, requestedMode: "file" });
    expect(d.project).toMatchObject({ path: null, project: null });
  });

  it("fails with exit 1 and points to restore when the key is gone", async () => {
    await addSecret();
    fs.rmSync(keyFilePath(readStore().key?.id as string));
    const r = await cli(["doctor", "--json"]);
    expect(r.code).toBe(1);
    const d = JSON.parse(r.stdout);
    expect(d.ok).toBe(false);
    expect(d.key.readable).toBe(false);
    expect(d.key.error).toMatch(/restore/);
    expect((await cli(["doctor"])).stdout).toMatch(/FAIL\s+key/);
  });

  it("fails on a damaged store or project file without printing their content", async () => {
    await addSecret();
    fs.writeFileSync(storeFile(), `{"formatVersion": 1, "entries": [{"name": "API_KEY", "cipher": "trunc`);
    writeProject(repo, "not an object");
    const r = await cli(["doctor", "--json"]);
    expect(r.code).toBe(1);
    const d = JSON.parse(r.stdout);
    expect(d.store.readable).toBe(false);
    expect(d.store.error).toMatch(/damaged/);
    expect(r.stdout).not.toContain("trunc");
    expect(d.project.error).toMatch(/Invalid project file/);
  });
});
