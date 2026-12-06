import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findExecutable, powershellPath, resolveForSpawn } from "../src/core/which.js";

const dirs: string[] = [];
function tmp(): string {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "fe-which-"));
  dirs.push(d);
  return d;
}
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("findExecutable / resolveForSpawn", () => {
  it("skips relative PATH entries, so the current directory is never searched", () => {
    const cwd = tmp();
    const file = path.join(cwd, process.platform === "win32" ? "fe-tool.cmd" : "fe-tool");
    fs.writeFileSync(file, "", { mode: 0o755 });
    const prev = process.cwd();
    process.chdir(cwd);
    try {
      expect(findExecutable("fe-tool", { PATH: ".", PATHEXT: ".CMD" })).toBeNull();
      expect(findExecutable("fe-tool", { PATH: cwd, PATHEXT: ".CMD" })?.toLowerCase()).toBe(file.toLowerCase());
    } finally {
      process.chdir(prev);
    }
  });

  it.runIf(process.platform === "win32")("resolves a bare name to a PATH entry, not to a planted file in cwd", () => {
    const cwd = tmp();
    const bin = tmp();
    fs.writeFileSync(path.join(cwd, "gh.cmd"), "@echo planted");
    fs.writeFileSync(path.join(bin, "gh.cmd"), "@echo real");
    const prev = process.cwd();
    process.chdir(cwd);
    try {
      const real = path.join(bin, "gh.cmd").toLowerCase();
      expect(resolveForSpawn("gh", { PATH: bin, PATHEXT: ".EXE;.CMD" })?.toLowerCase()).toBe(real);
      expect(resolveForSpawn("gh.cmd", { PATH: bin, PATHEXT: ".EXE;.CMD" })?.toLowerCase()).toBe(real);
      expect(resolveForSpawn("missing-tool", { PATH: bin })).toBeNull();
      expect(resolveForSpawn(".\\gh.cmd", { PATH: bin })).toBe(".\\gh.cmd");
    } finally {
      process.chdir(prev);
    }
  });

  it("points PowerShell at System32", () => {
    expect(powershellPath({ SystemRoot: "C:\\Windows" })).toBe("C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe");
  });
});
