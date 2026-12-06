import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClipboardUnavailableError } from "../../src/core/clipboard.js";
import { keyFilePath } from "../../src/core/keyring.js";
import { storeFile } from "../../src/core/paths.js";
import { readStore } from "../../src/core/store.js";
import { decryptEntry, expectNoLeak, runCli, useTempHome, writeProject } from "../helpers.js";
import type { TempHome } from "../helpers.js";

const io = vi.hoisted(() => ({ stdin: "", prompt: "", clipboard: "" as string | Error, clipboardReads: 0 }));
vi.mock("../../src/core/input.js", () => ({
  readStdin: async () => io.stdin,
  readHidden: async () => io.prompt,
}));
vi.mock("../../src/core/clipboard.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/core/clipboard.js")>()),
  readAndClearClipboard: () => {
    io.clipboardReads++;
    if (io.clipboard instanceof Error) throw io.clipboard;
    const v = io.clipboard;
    io.clipboard = "";
    return v;
  },
}));

const SECRET = "sk-live-4f9a8b7c6d5e";

let t: TempHome;
beforeEach(() => {
  t = useTempHome();
  Object.assign(io, { stdin: "", prompt: "", clipboard: "", clipboardReads: 0 });
});
afterEach(() => t.cleanup());

describe("add", () => {
  it("stores the clipboard value globally, clears the clipboard and prints only name and fp", async () => {
    io.clipboard = SECRET + "\n";
    const r = await runCli(["add", "OPENAI_API_KEY"], { cwd: t.root });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^Saved OPENAI_API_KEY \(global\), fp [0-9a-f]{8}\. Source: clipboard \(cleared\)\.\n$/);
    expect(io.clipboard).toBe("");
    expect(await decryptEntry("OPENAI_API_KEY", "global")).toBe(SECRET);
    expectNoLeak([SECRET], r);
  });

  it("aborts on an empty clipboard and stores nothing", async () => {
    const r = await runCli(["add", "X"], { cwd: t.root });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/clipboard is empty\. Copy the value.*--stdin.*--prompt/);
    expect(readStore().entries).toEqual([]);
  });

  it("points to --stdin and --prompt when there is no clipboard", async () => {
    io.clipboard = new ClipboardUnavailableError("No clipboard available (no graphical session).");
    const r = await runCli(["add", "X"], { cwd: t.root });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/--stdin.*--prompt/);
  });

  it("reads --stdin and --prompt, and rejects empty input", async () => {
    io.stdin = `${SECRET}\n`;
    const a = await runCli(["add", "A", "--stdin"], { cwd: t.root });
    expect(a.stdout).toMatch(/Source: stdin/);
    io.prompt = "prompted-value-1";
    const b = await runCli(["add", "B", "--prompt"], { cwd: t.root });
    expect(b.stdout).toMatch(/Source: prompt/);
    expect(await decryptEntry("A", "global")).toBe(SECRET);
    expect(await decryptEntry("B", "global")).toBe("prompted-value-1");
    io.stdin = "  \n";
    const c = await runCli(["add", "C", "--stdin"], { cwd: t.root });
    expect(c.code).toBe(1);
    expect(c.stderr).toMatch(/empty/);
    expect(readStore().entries.map((e) => e.name).sort()).toEqual(["A", "B"]);
    expect(io.clipboardReads).toBe(0);
    expectNoLeak([SECRET, "prompted-value-1"], a, b, c);
  });

  it("NFR-01: rejects a value with a NUL byte, naming only the key", async () => {
    const value = "TOPSECRET\u0000VALUE1234567";
    io.stdin = value;
    const r = await runCli(["add", "NULKEY", "--stdin"], { cwd: t.root });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/NULKEY contains a NUL byte/);
    expect(readStore().entries).toEqual([]);
    expectNoLeak([value, "TOPSECRET", "VALUE1234567"], r);
  });

  it("shows old and new fingerprint when overwriting", async () => {
    io.stdin = "first-value";
    const first = await runCli(["add", "K", "--stdin"], { cwd: t.root });
    const oldFp = /fp ([0-9a-f]{8})/.exec(first.stdout)![1];
    io.stdin = "second-value";
    const r = await runCli(["add", "K", "--stdin"], { cwd: t.root });
    expect(r.stdout).toMatch(new RegExp(`^Updated K \\(global\\), fp ${oldFp} -> [0-9a-f]{8}\\.`));
    io.stdin = "second-value";
    const same = await runCli(["add", "K", "--stdin"], { cwd: t.root });
    expect(same.stdout).toMatch(/\(same value\)/);
    expect(readStore().entries).toHaveLength(1);
    expectNoLeak(["first-value", "second-value"], first, r, same);
  });

  it("writes to the project of .forge-env.json, -p, --global and --env as asked", async () => {
    const repo = path.join(t.root, "repo");
    writeProject(repo, { project: "shop" });
    const sub = path.join(repo, "src");
    fs.mkdirSync(sub);
    for (const args of [[], ["--global"], ["-p", "other"], ["--env", "production"]]) {
      io.stdin = "v";
      expect((await runCli(["add", "K", "--stdin", ...args], { cwd: sub })).code).toBe(0);
    }
    const where = readStore().entries.map((e) => `${e.scope}/${e.env}`);
    expect(where).toEqual(["shop/null", "global/null", "other/null", "shop/production"]);
    const both = await runCli(["add", "K", "--stdin", "-p", "x", "--global"], { cwd: sub });
    expect(both.code).toBe(1);
  });

  it("FR-01 AC: with the key removed, add exits 1, leaves the store unchanged and keeps the clipboard", async () => {
    io.stdin = "v1";
    await runCli(["add", "A", "--stdin"], { cwd: t.root });
    fs.rmSync(keyFilePath(readStore().key!.id));
    const before = fs.readFileSync(storeFile(), "utf8");
    io.clipboard = SECRET;
    const r = await runCli(["add", "B"], { cwd: t.root });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/will not create a new key.*doctor.*restore/);
    expect(fs.readFileSync(storeFile(), "utf8")).toBe(before);
    expect(io.clipboardReads).toBe(0);
    expect(io.clipboard).toBe(SECRET);
  });

  it("rejects invalid names before touching anything", async () => {
    io.clipboard = SECRET;
    const r = await runCli(["add", "1-bad"], { cwd: t.root });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/Invalid name/);
    expect(io.clipboardReads).toBe(0);
  });
});
