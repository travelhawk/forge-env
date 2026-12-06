import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli, useTempHome, writeProject } from "../helpers.js";
import type { TempHome } from "../helpers.js";

const BEGIN = "<!-- forge-env:begin";
const END = "<!-- forge-env:end -->";

let t: TempHome;
let repo: string;
let userHome: string;

beforeEach(() => {
  t = useTempHome();
  repo = path.join(t.root, "repo");
  writeProject(repo, { project: "shop" });
  fs.mkdirSync(path.join(repo, "src"));
  // Never the real ~/.claude: os.homedir() follows these.
  userHome = path.join(t.root, "user");
  fs.mkdirSync(userHome);
  vi.stubEnv("HOME", userHome);
  vi.stubEnv("USERPROFILE", userHome);
  expect(os.homedir()).toBe(userHome);
});
afterEach(() => t.cleanup());

const read = (file: string) => fs.readFileSync(file, "utf8");
const deny = (file: string) => (JSON.parse(read(file)) as { permissions: { deny: string[] } }).permissions.deny;

describe("agent setup (FR-15)", () => {
  it("adds the block and deny rules in the project root, keeps existing content, and is idempotent", async () => {
    fs.writeFileSync(path.join(repo, "CLAUDE.md"), "# House rules\r\n\r\nUse tabs.\r\n");
    fs.mkdirSync(path.join(repo, ".claude"));
    const settings = path.join(repo, ".claude", "settings.json");
    fs.writeFileSync(settings, JSON.stringify({ model: "opus", permissions: { allow: ["Bash(npm test)"], deny: ["Read(.env)"] } }));

    const all = ["agent", "setup", "--agents-md", "--claude-md", "--claude-settings"];
    const r = await runCli(all, { cwd: path.join(repo, "src") });
    expect(r.code).toBe(0);

    const agents = read(path.join(repo, "AGENTS.md"));
    expect(agents.startsWith(BEGIN)).toBe(true);
    expect(agents).toMatch(/forge-env run --/);
    expect(agents).toMatch(/--no-mask/);
    const claude = read(path.join(repo, "CLAUDE.md"));
    expect(claude.startsWith("# House rules\r\n\r\nUse tabs.\r\n\r\n" + BEGIN)).toBe(true);
    expect(claude).not.toMatch(/[^\r]\n/);

    const data = JSON.parse(read(settings)) as { model: string; permissions: { allow: string[]; deny: string[] } };
    expect(data.model).toBe("opus");
    expect(data.permissions.allow).toEqual(["Bash(npm test)"]);
    expect(data.permissions.deny[0]).toBe("Read(.env)");
    expect(data.permissions.deny).toEqual(expect.arrayContaining(["Read(.env.*)", "Read(**/.env)", "Read(**/.env.*)"]));
    expect(data.permissions.deny.some((d) => d.endsWith("/**)") && d.includes("home"))).toBe(true);
    expect(data.permissions.deny.some((d) => d.includes("key-*.txt"))).toBe(true);
    expect(new Set(data.permissions.deny).size).toBe(data.permissions.deny.length);

    const before = [agents, claude, read(settings)];
    const again = await runCli(all, { cwd: repo });
    expect(again.code).toBe(0);
    expect(again.stdout).toMatch(/up to date[\s\S]*up to date[\s\S]*up to date/);
    expect([read(path.join(repo, "AGENTS.md")), read(path.join(repo, "CLAUDE.md")), read(settings)]).toEqual(before);
    expect(claude.split(BEGIN)).toHaveLength(2);
  });

  it("replaces an outdated block between the markers and leaves the rest", async () => {
    const file = path.join(repo, "AGENTS.md");
    fs.writeFileSync(file, `Intro\n\n${BEGIN} -->\nold envault text\n${END}\n\nOutro\n`);
    const r = await runCli(["agent", "setup", "--agents-md"], { cwd: repo });
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Updated/);
    const text = read(file);
    expect(text.startsWith("Intro\n\n" + BEGIN)).toBe(true);
    expect(text.endsWith(`${END}\n\nOutro\n`)).toBe(true);
    expect(text).not.toMatch(/old envault text/);
  });

  it("--global writes to the user's Codex and Claude Code files, with a home-relative store rule", async () => {
    vi.stubEnv("FORGE_ENV_HOME", "");
    const r = await runCli(["agent", "setup", "--global", "--agents-md", "--claude-md", "--claude-settings"], { cwd: repo });
    expect(r.code).toBe(0);
    expect(read(path.join(userHome, ".codex", "AGENTS.md"))).toContain(BEGIN);
    expect(read(path.join(userHome, ".claude", "CLAUDE.md"))).toContain(BEGIN);
    expect(deny(path.join(userHome, ".claude", "settings.json"))).toEqual(
      expect.arrayContaining(["Read(~/.forge-env/**)", "Read(~/.forge-env/key-*.txt)", "Read(.env)"]),
    );
    expect(fs.existsSync(path.join(repo, "AGENTS.md"))).toBe(false);
  });

  it("rejects unclear options and a broken settings.json without writing anything", async () => {
    const none = await runCli(["agent", "setup"], { cwd: repo });
    expect(none.code).toBe(1);
    expect(none.stderr).toMatch(/--agents-md.*--claude-md.*--claude-settings/);
    const both = await runCli(["agent", "setup", "--agents-md", "--global", "--project"], { cwd: repo });
    expect(both.code).toBe(1);

    const settings = path.join(repo, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(settings));
    fs.writeFileSync(settings, "{ broken");
    const r = await runCli(["agent", "setup", "--agents-md", "--claude-settings"], { cwd: repo });
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/settings\.json.*not valid JSON/);
    expect(read(settings)).toBe("{ broken");
    expect(fs.existsSync(path.join(repo, "AGENTS.md"))).toBe(false);
  });

  it("reads a settings.json that starts with a UTF-8 BOM", async () => {
    const settings = path.join(repo, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(settings));
    fs.writeFileSync(settings, "﻿" + JSON.stringify({ model: "opus" }));
    const r = await runCli(["agent", "setup", "--claude-settings"], { cwd: repo });
    expect(r.code).toBe(0);
    const data = JSON.parse(read(settings).replace(/^﻿/, "")) as { model: string; permissions: { deny: string[] } };
    expect(data.model).toBe("opus");
    expect(data.permissions.deny.length).toBeGreaterThan(0);
  });
});
