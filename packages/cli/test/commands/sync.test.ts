import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_CLI, expectNoLeak, hasBuiltCli, runCli, useTempHome, writeProject } from "../helpers.js";
import type { CliResult, TempHome } from "../helpers.js";
import { fakeTools } from "../tools.js";
import type { ToolCall } from "../tools.js";

const io = vi.hoisted(() => ({ stdin: "" }));
vi.mock("../../src/core/input.js", () => ({
  readStdin: async () => io.stdin,
  readHidden: async () => "",
}));

const VALUES = {
  global: "glob-db-url-1234",
  prod: "prod-db-url-5678",
  api: "api/key+with?odd&chars",
  multi: "-----BEGIN KEY-----\nline'2\"$HOME\n-----END KEY-----",
};

let t: TempHome;
let repo: string;
let tools: ReturnType<typeof fakeTools>;
const outputs: CliResult[] = [];

async function cli(args: string[], cwd = repo) {
  // Tests run without a terminal; "--ask" leaves out --yes to test the guard.
  if (args[0] === "sync" && !args.includes("--dry-run")) {
    args = args.includes("--ask") ? args.filter((x) => x !== "--ask") : [...args, "--yes"];
  }
  const r = await runCli(args, { cwd });
  outputs.push(r);
  return r;
}

async function add(name: string, value: string, ...args: string[]) {
  io.stdin = value;
  expect((await cli(["add", name, "--stdin", ...args])).code).toBe(0);
}

/** Compares without letting a failing assertion print the value. */
function sent(call: ToolCall | undefined, value: string): boolean {
  return call !== undefined && call.stdin === value;
}

function byName(calls: ToolCall[], name: string): ToolCall | undefined {
  return calls.find((c) => c.args.includes(name));
}

beforeEach(async () => {
  t = useTempHome();
  outputs.length = 0;
  repo = path.join(t.root, "repo");
  writeProject(repo, { project: "shop", required: ["DATABASE_URL", "API_KEY"] });
  await add("DATABASE_URL", VALUES.global, "--global");
  await add("DATABASE_URL", VALUES.prod, "-p", "shop", "--env", "production");
  await add("API_KEY", VALUES.api);
  await add("TLS_KEY", VALUES.multi);
  tools = fakeTools(t.root);
});
afterEach(() => {
  expectNoLeak(Object.values(VALUES), ...outputs);
  t.cleanup();
});

describe("sync gh (FR-12)", () => {
  it("sets one secret per key with the value only on stdin, after listing target and names", async () => {
    const r = await cli(["sync", "gh", "--repo", "acme/shop", "--env", "production"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/GitHub.*acme\/shop/);
    expect(r.stdout).toMatch(/project shop, env production/);
    expect(r.stdout).toMatch(/API_KEY, DATABASE_URL, TLS_KEY/);
    expect(r.stdout.indexOf("API_KEY")).toBeLessThan(r.stdout.indexOf("gh: ok"));

    const calls = tools.calls();
    expect(calls.map((c) => c.args)).toEqual([
      ["secret", "set", "API_KEY", "--repo", "acme/shop"],
      ["secret", "set", "DATABASE_URL", "--repo", "acme/shop"],
      ["secret", "set", "TLS_KEY", "--repo", "acme/shop"],
    ]);
    for (const c of calls) expect(c.args.join(" ")).not.toContain("db-url");
    expect(sent(byName(calls, "DATABASE_URL"), VALUES.prod)).toBe(true);
    expect(sent(byName(calls, "API_KEY"), VALUES.api)).toBe(true);
    expect(sent(byName(calls, "TLS_KEY"), VALUES.multi)).toBe(true);
  });

  it("defaults to env development and the repo of the current directory", async () => {
    const r = await cli(["sync", "gh"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/env development/);
    const calls = tools.calls();
    expect(calls[1]?.args).toEqual(["secret", "set", "DATABASE_URL"]);
    expect(sent(calls[1], VALUES.global)).toBe(true);
  });

  it("skips global keys the project does not list, unless --include-global", async () => {
    await add("PERSONAL_TOKEN", "personal-token-9999", "--global");
    const r = await cli(["sync", "gh", "--repo", "acme/shop"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Skipped 1 global key/);
    expect(tools.calls().map((c) => c.args[2])).toEqual(["API_KEY", "DATABASE_URL", "TLS_KEY"]);

    const all = await cli(["sync", "gh", "--repo", "acme/shop", "--include-global"]);
    expect(all.code).toBe(0);
    expect(tools.calls().map((c) => c.args[2])).toContain("PERSONAL_TOKEN");
    expectNoLeak(["personal-token-9999"], ...outputs);
  });

  it("names the source of global and mapped keys and needs --yes without a terminal", async () => {
    writeProject(repo, { project: "shop", required: ["API_KEY"], map: { DATABASE_URL: "TLS_KEY" } });
    const r = await cli(["sync", "gh", "--repo", "acme/shop", "--ask"]);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/DATABASE_URL <- shop:TLS_KEY/);
    expect(r.stderr).toMatch(/--yes/);
    expect(tools.calls()).toHaveLength(0);
  });

  it("asks before sending project keys too, because a cloned repo can name any project", async () => {
    const r = await cli(["sync", "gh", "--repo", "acme/shop", "--env", "production", "--include-global", "--ask"]);
    writeProject(repo, { project: "shop" });
    const only = await cli(["sync", "gh", "--repo", "acme/shop", "--env", "production", "--ask"]);
    expect(r.code).toBe(1);
    expect(only.code).toBe(1);
    expect(only.stderr).toMatch(/project shop.*--yes/);
    expect(tools.calls()).toHaveLength(0);
  });

  it("continues after a failing key and reports it at the end with exit 1", async () => {
    vi.stubEnv("FAKE_TOOL_FAIL", "DATABASE_URL");
    const r = await cli(["sync", "gh", "--repo", "acme/shop"]);
    expect(r.code).toBe(1);
    expect(tools.calls().map((c) => c.args[2])).toEqual(["API_KEY", "DATABASE_URL", "TLS_KEY"]);
    expect(r.stderr).toMatch(/Failed \(1 of 3\): DATABASE_URL/);
  });

  it("Ctrl+C stops the loop: no later key is sent, exit 130", async () => {
    vi.stubEnv("FAKE_TOOL_DELAY_MS", "500");
    const pending = cli(["sync", "gh", "--repo", "acme/shop"]);
    await vi.waitFor(() => expect(tools.calls()).toHaveLength(1), { timeout: 10000 });
    process.emit("SIGINT", "SIGINT");
    const r = await pending;
    expect(r.code).toBe(130);
    expect(tools.calls().map((c) => c.args[2])).toEqual(["API_KEY"]);
    expect(r.stderr).toMatch(/Cancelled\. Sent: API_KEY\..*Not sent: DATABASE_URL, TLS_KEY\./);
  });

  // A terminal sends Ctrl+C to the whole process group, so gh dies too.
  it.runIf(hasBuiltCli && process.platform !== "win32")("Ctrl+C to the process group stops the built CLI", async () => {
    vi.stubEnv("FAKE_TOOL_DELAY_MS", "2000");
    const child = spawn(process.execPath, [BUILT_CLI, "sync", "gh", "--repo", "acme/shop", "--yes"], {
      cwd: repo,
      env: process.env,
      detached: true,
    });
    let stderr = "";
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.stdout.resume();
    const code = new Promise<number | null>((resolve) => child.on("close", resolve));
    await vi.waitFor(() => expect(tools.calls()).toHaveLength(1), { timeout: 10000 });
    process.kill(-(child.pid as number), "SIGINT");
    expect(await code).toBe(130);
    outputs.push({ code: 130, stdout: "", stderr });
    expect(tools.calls()).toHaveLength(1);
    expect(stderr).toMatch(/Cancelled\. Sent: none\. Failed or interrupted: API_KEY\. Not sent: DATABASE_URL, TLS_KEY\./);
  }, 20000);

  it("--dry-run lists target and names but sends nothing", async () => {
    const r = await cli(["sync", "gh", "--repo", "acme/shop", "--dry-run"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/API_KEY, DATABASE_URL <- global:DATABASE_URL, TLS_KEY/);
    expect(r.stdout).toMatch(/Dry run/);
    expect(tools.calls()).toEqual([]);
  });

  it("rejects an invalid --repo and a missing project", async () => {
    expect((await cli(["sync", "gh", "--repo", "--evil"])).code).toBe(1);
    const outside = await cli(["sync", "gh"], t.root);
    expect(outside.code).toBe(1);
    expect(outside.stderr).toMatch(/project/i);
    expect(tools.calls()).toEqual([]);
  });

  it("says how to fix a missing gh before sending anything", async () => {
    const empty = path.join(t.root, "empty-bin");
    fs.mkdirSync(empty);
    vi.stubEnv("PATH", empty);
    const r = await cli(["sync", "gh"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/gh.*not found/);
  });
});

describe("sync vercel (FR-12)", () => {
  it("defaults to env development and passes other environment names through", async () => {
    const dev = await cli(["sync", "vercel"]);
    expect(dev.code).toBe(0);
    expect(dev.stdout).toMatch(/Vercel environment development/);
    expect(tools.calls()[1]?.args).toEqual(["env", "add", "DATABASE_URL", "development", "--force"]);
    expect(sent(tools.calls()[1], VALUES.global)).toBe(true);
    const staging = await cli(["sync", "vercel", "--env", "staging", "--dry-run"]);
    expect(staging.code).toBe(0);
    expect(staging.stdout).toMatch(/Vercel environment staging/);
    expect((await cli(["sync", "vercel", "--env", "--bad"])).code).toBe(1);
  });

  it("adds each key to the matching Vercel environment with the value on stdin", async () => {
    const r = await cli(["sync", "vercel", "--env", "production"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Vercel.*production/);
    const calls = tools.calls();
    expect(calls.map((c) => c.args)).toEqual([
      ["env", "add", "API_KEY", "production", "--force"],
      ["env", "add", "DATABASE_URL", "production", "--force"],
      ["env", "add", "TLS_KEY", "production", "--force"],
    ]);
    expect(sent(byName(calls, "DATABASE_URL"), VALUES.prod)).toBe(true);
    expect(sent(byName(calls, "TLS_KEY"), VALUES.multi)).toBe(true);
  });
});
