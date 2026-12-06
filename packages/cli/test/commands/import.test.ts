import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readStore } from "../../src/core/store.js";
import { decryptEntry, expectNoLeak, runCli, useTempHome } from "../helpers.js";
import type { TempHome } from "../helpers.js";

const io = vi.hoisted(() => ({ clipboard: "" }));
vi.mock("../../src/core/clipboard.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/core/clipboard.js")>()),
  readAndClearClipboard: () => {
    const v = io.clipboard;
    io.clipboard = "";
    return v;
  },
}));

const PEM = "-----BEGIN KEY-----\nMIIBsecretline\n-----END KEY-----";
const DOTENV = [
  "# app",
  "export API_KEY=imp-api-9f8e7d",
  'DB_URL="postgres://u:imp-pw-1a2b@h/db?x=y"',
  `PRIVATE_KEY="${PEM.replace(/\n/g, "\n")}"`,
  "EMPTY=",
  "API_KEY=imp-api-final-77",
].join("\n");
const VALUES = ["imp-api-9f8e7d", "imp-api-final-77", "imp-pw-1a2b", "MIIBsecretline"];

let t: TempHome;
let file: string;
beforeEach(() => {
  t = useTempHome();
  io.clipboard = "";
  file = path.join(t.root, ".env");
  fs.writeFileSync(file, DOTENV);
});
afterEach(() => t.cleanup());

describe("import", () => {
  it("imports a dotenv file, last duplicate wins, and lists only names and fingerprints", async () => {
    const r = await runCli(["import", file, "-p", "shop"], { cwd: t.root });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/^Imported 3 secrets into project shop from /);
    expect(r.stdout).toMatch(/API_KEY\s+fp [0-9a-f]{8}\s+new/);
    expect(r.stdout).toMatch(/Skipped \(empty value\): EMPTY/);
    expect(await decryptEntry("API_KEY", "shop")).toBe("imp-api-final-77");
    expect(await decryptEntry("PRIVATE_KEY", "shop")).toBe(PEM);
    expect(await decryptEntry("DB_URL", "shop")).toBe("postgres://u:imp-pw-1a2b@h/db?x=y");
    expectNoLeak(VALUES, r);
  });

  it("imports from the clipboard and reports updates with the previous fingerprint", async () => {
    await runCli(["import", file, "--global"], { cwd: t.root });
    const oldFp = readStore().entries.find((e) => e.name === "DB_URL")!.fp;
    io.clipboard = "DB_URL=imp-new-db-55\n";
    const r = await runCli(["import", "--clip", "--global"], { cwd: t.root });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/from clipboard \(cleared\)/);
    expect(r.stdout).toMatch(new RegExp(`DB_URL\\s+fp [0-9a-f]{8}\\s+updated, was ${oldFp}`));
    expect(io.clipboard).toBe("");
    expectNoLeak([...VALUES, "imp-new-db-55"], r);
  });

  it("imports nothing when a line is malformed, naming lines but not content", async () => {
    fs.writeFileSync(file, 'GOOD=ok-value\nnot-a-line imp-leak-1\nOPEN="imp-leak-2');
    const r = await runCli(["import", file], { cwd: t.root });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/Nothing imported.*line 2.*line 3/);
    expect(readStore().entries).toEqual([]);
    expectNoLeak(["imp-leak-1", "imp-leak-2", "ok-value"], r);
  });

  it("NFR-01: imports nothing when a value has a NUL byte, naming only the key", async () => {
    fs.writeFileSync(file, "GOOD=imp-good-value-1\nBAD=imp-bad\u0000value-2\n");
    const r = await runCli(["import", file], { cwd: t.root });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/BAD contains a NUL byte/);
    expect(readStore().entries).toEqual([]);
    expectNoLeak(["imp-good-value-1", "imp-bad", "value-2"], r);
  });

  it("fails clearly for a missing file, empty clipboard or missing source", async () => {
    const missing = await runCli(["import", path.join(t.root, "nope.env")], { cwd: t.root });
    expect(missing.code).toBe(1);
    expect(missing.stderr).toMatch(/Cannot read/);
    const clip = await runCli(["import", "--clip"], { cwd: t.root });
    expect(clip.stderr).toMatch(/clipboard is empty.*import <file>/);
    const none = await runCli(["import"], { cwd: t.root });
    expect(none.stderr).toMatch(/--clip/);
  });
});
