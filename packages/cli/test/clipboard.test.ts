import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { ClipboardUnavailableError, readAndClearClipboard } from "../src/core/clipboard.js";
import type { RunResult, Runner } from "../src/core/clipboard.js";

type Script = Record<string, RunResult | "ENOENT">;

function fakeRunner(script: Script) {
  const calls: string[] = [];
  const run: Runner = (cmd, args) => {
    const key = [cmd, ...args].join(" ");
    calls.push(key);
    const hit = script[cmd] ?? script[key];
    if (hit === undefined || hit === "ENOENT") {
      const error = Object.assign(new Error("spawn ENOENT"), { code: "ENOENT" });
      return { status: null, stdout: "", error };
    }
    return hit;
  };
  return { run, calls };
}

const ok = (stdout = ""): RunResult => ({ status: 0, stdout });

describe("clipboard: Windows", () => {
  it("reads and clears in a single PowerShell call, preserving unicode and newlines", () => {
    const value = "sk-äö 🔑\nline2";
    const { run, calls } = fakeRunner({ "powershell.exe": ok(Buffer.from(value).toString("base64") + "\r\n") });
    expect(readAndClearClipboard({ platform: "win32", env: {}, run })).toBe(value);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatch(/Get-Clipboard -Raw.*Clipboard\]::Clear\(\)/);
  });

  it("returns empty for an empty clipboard and fails clearly when PowerShell fails", () => {
    expect(readAndClearClipboard({ platform: "win32", env: {}, run: fakeRunner({ "powershell.exe": ok("") }).run })).toBe("");
    const failing = fakeRunner({ "powershell.exe": { status: 1, stdout: "" } }).run;
    expect(() => readAndClearClipboard({ platform: "win32", env: {}, run: failing })).toThrow(/Nothing was stored/);
    const missing = fakeRunner({}).run;
    expect(() => readAndClearClipboard({ platform: "win32", env: {}, run: missing })).toThrow(ClipboardUnavailableError);
  });
});

describe("clipboard: macOS", () => {
  it("reads with pbpaste, then clears with pbcopy; leaves an empty clipboard alone", () => {
    const full = fakeRunner({ pbpaste: ok("v"), pbcopy: ok() });
    expect(readAndClearClipboard({ platform: "darwin", env: {}, run: full.run })).toBe("v");
    expect(full.calls).toEqual(["pbpaste", "pbcopy"]);
    const empty = fakeRunner({ pbpaste: ok("") });
    expect(readAndClearClipboard({ platform: "darwin", env: {}, run: empty.run })).toBe("");
    expect(empty.calls).toEqual(["pbpaste"]);
  });

  it("does not hand out the value when clearing fails", () => {
    const { run } = fakeRunner({ pbpaste: ok("v"), pbcopy: { status: 1, stdout: "" } });
    expect(() => readAndClearClipboard({ platform: "darwin", env: {}, run })).toThrow(/could not be cleared/);
  });
});

describe("clipboard: Linux", () => {
  it("uses wl-paste/wl-copy on Wayland", () => {
    const { run, calls } = fakeRunner({ "wl-paste": ok("v"), "wl-copy": ok() });
    expect(readAndClearClipboard({ platform: "linux", env: { WAYLAND_DISPLAY: "wayland-0" }, run })).toBe("v");
    expect(calls).toEqual(["wl-paste --no-newline", "wl-copy --clear"]);
  });

  it("falls back from xclip to xsel on X11", () => {
    const { run, calls } = fakeRunner({ xclip: "ENOENT", xsel: ok("v") });
    expect(readAndClearClipboard({ platform: "linux", env: { DISPLAY: ":0" }, run })).toBe("v");
    expect(calls).toEqual(["xclip -selection clipboard -o", "xsel --clipboard --output", "xsel --clipboard --clear"]);
  });

  it("treats a non-zero read as an empty clipboard", () => {
    const { run } = fakeRunner({ xclip: { status: 1, stdout: "" } });
    expect(readAndClearClipboard({ platform: "linux", env: { DISPLAY: ":0" }, run })).toBe("");
  });

  it("explains how to go on without a clipboard (SSH, container, no tool)", () => {
    const none = fakeRunner({}).run;
    expect(() => readAndClearClipboard({ platform: "linux", env: {}, run: none })).toThrow(/no graphical session.*--stdin.*--prompt/);
    expect(() => readAndClearClipboard({ platform: "linux", env: { DISPLAY: ":0" }, run: none })).toThrow(
      /install wl-clipboard, xclip or xsel.*--stdin/,
    );
  });
});

// Opt-in: replaces the real clipboard content. Run with FORGE_ENV_TEST_CLIPBOARD=1.
describe.runIf(process.env.FORGE_ENV_TEST_CLIPBOARD === "1" && process.platform === "win32")("clipboard: real Windows", () => {
  it("reads a value and leaves the clipboard empty", () => {
    const set = spawnSync("powershell.exe", ["-NoProfile", "-Command", "Set-Clipboard -Value 'forge-env-clip-test'"]);
    expect(set.status).toBe(0);
    expect(readAndClearClipboard()).toBe("forge-env-clip-test");
    expect(readAndClearClipboard()).toBe("");
  });
});
