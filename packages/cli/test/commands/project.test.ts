import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { expectNoLeak, runCli, useTempHome, writeProject } from "../helpers.js";
import type { CliResult, TempHome } from "../helpers.js";

const io = vi.hoisted(() => ({ stdin: "" }));
vi.mock("../../src/core/input.js", () => ({
  readStdin: async () => io.stdin,
  readHidden: async () => "",
}));

const VALUES = ["val-db-global", "val-stripe-secret", "val-other-proj", "example-value-123"];

let t: TempHome;
let repo: string;
const outputs: CliResult[] = [];

async function cli(args: string[], cwd = repo) {
  const r = await runCli(args, { cwd });
  outputs.push(r);
  return r;
}

async function add(name: string, value: string, ...args: string[]) {
  io.stdin = value;
  expect((await cli(["add", name, "--stdin", ...args])).code).toBe(0);
}

const projectFile = () => path.join(repo, ".forge-env.json");
const readProject = () => JSON.parse(fs.readFileSync(projectFile(), "utf8"));

beforeEach(() => {
  t = useTempHome();
  outputs.length = 0;
  repo = path.join(t.root, "My Shop");
  fs.mkdirSync(repo, { recursive: true });
});
afterEach(() => {
  expectNoLeak(VALUES, ...outputs);
  t.cleanup();
});

describe("init (FR-08)", () => {
  it("names the project after the folder and takes required keys from .env.example", async () => {
    fs.writeFileSync(
      path.join(repo, ".env.example"),
      "# comment\nDATABASE_URL=example-value-123\nexport STRIPE_KEY=\nDATABASE_URL=dup\n",
    );
    const r = await cli(["init"]);
    expect(r.code).toBe(0);
    expect(readProject()).toEqual({ project: "My-Shop", required: ["DATABASE_URL", "STRIPE_KEY"], map: {} });
    expect(r.stdout).toMatch(/project My-Shop.*2 required keys from \.env\.example: DATABASE_URL, STRIPE_KEY/);
  });

  it("takes an explicit name, and never overwrites without --force", async () => {
    expect((await cli(["init", "shop"])).code).toBe(0);
    expect(readProject()).toEqual({ project: "shop", required: [], map: {} });
    const again = await cli(["init", "other"]);
    expect(again.code).toBe(1);
    expect(again.stderr).toMatch(/already exists.*--force/);
    expect(readProject().project).toBe("shop");
    expect((await cli(["init", "other", "--force"])).code).toBe(0);
    expect(readProject().project).toBe("other");
    expect((await cli(["init", "global", "--force"])).code).toBe(1);
  });
});

describe("check (FR-08)", () => {
  beforeEach(async () => {
    writeProject(repo, { project: "shop", required: ["DATABASE_URL", "STRIPE_KEY", "SENTRY_DSN"] });
    await add("DATABASE_URL", "val-db-global", "--global");
    await add("STRIPE_SECRET_KEY", "val-stripe-secret", "--global");
    await add("SENTRY_DSN", "val-other-proj", "-p", "other");
  });

  it("lists present keys with source and missing keys with up to 3 candidates, exit 3", async () => {
    const r = await cli(["check"]);
    expect(r.code).toBe(3);
    expect(r.stdout).toMatch(/DATABASE_URL\s+ok\s+global, fp [0-9a-f]{8}/);
    expect(r.stdout).toMatch(/STRIPE_KEY\s+missing\s+similar: STRIPE_SECRET_KEY \(global\)/);
    expect(r.stdout).toMatch(/SENTRY_DSN\s+missing\s+similar: SENTRY_DSN \(project other\)/);
    expect(r.stdout).toMatch(/2 of 3 required keys missing/);

    const json = await cli(["check", "--json"]);
    expect(json.code).toBe(3);
    const data = JSON.parse(json.stdout);
    expect(data).toMatchObject({ project: "shop", env: "development", ok: false });
    expect(data.keys[0]).toMatchObject({ name: "DATABASE_URL", status: "present", storeName: "DATABASE_URL", scope: "global", env: null });
    expect(data.keys[1]).toEqual({
      name: "STRIPE_KEY",
      status: "missing",
      candidates: [{ name: "STRIPE_SECRET_KEY", scope: "global", env: null }],
    });
  });

  it("passes with exit 0 once keys are mapped or added", async () => {
    expect((await cli(["map", "STRIPE_KEY", "STRIPE_SECRET_KEY"])).code).toBe(0);
    await add("SENTRY_DSN", "val-other-proj");
    const r = await cli(["check", "--json"]);
    expect(r.code).toBe(0);
    const data = JSON.parse(r.stdout);
    expect(data.ok).toBe(true);
    expect(data.keys[1]).toMatchObject({ name: "STRIPE_KEY", status: "present", storeName: "STRIPE_SECRET_KEY" });
  });

  it("caps candidates at 3", async () => {
    for (const n of ["STRIPE_KEY_A", "STRIPE_KEY_B", "STRIPE_KEY_C", "STRIPE_KEY_D"]) await add(n, "val-stripe-secret", "--global");
    const data = JSON.parse((await cli(["check", "--json"])).stdout);
    expect(data.keys[1].candidates).toHaveLength(3);
  });

  it("needs a project file", async () => {
    const r = await cli(["check"], t.root);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/No \.forge-env\.json found.*forge-env init/);
  });
});

describe("map (FR-08)", () => {
  beforeEach(async () => {
    writeProject(repo, { project: "shop", required: ["DATABASE_URL"], link: { reserved: true } });
    await add("NEON_URL", "val-db-global", "--global");
    await add("ONLY_OTHER", "val-other-proj", "-p", "other");
  });

  it("adds a mapping only when the target exists, keeping other fields", async () => {
    const sub = path.join(repo, "src");
    fs.mkdirSync(sub);
    const r = await cli(["map", "DATABASE_URL", "NEON_URL"], sub);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Mapped DATABASE_URL -> NEON_URL/);
    expect(readProject()).toEqual({
      project: "shop",
      required: ["DATABASE_URL"],
      link: { reserved: true },
      map: { DATABASE_URL: "NEON_URL" },
    });

    const before = fs.readFileSync(projectFile(), "utf8");
    for (const target of ["NOPE", "ONLY_OTHER"]) {
      const bad = await cli(["map", "API_KEY", target]);
      expect(bad.code).toBe(1);
      expect(bad.stderr).toMatch(new RegExp(`${target} is not in the store for project shop or global`));
    }
    expect(fs.readFileSync(projectFile(), "utf8")).toBe(before);
  });
});

describe("project file with a UTF-8 BOM", () => {
  it("is read by status and map, as Windows PowerShell 5.1 writes it", async () => {
    await add("NEON_URL", "val-db-global", "--global");
    fs.writeFileSync(projectFile(), "\uFEFF" + JSON.stringify({ project: "shop", required: ["DATABASE_URL"] }));
    expect((await cli(["status"])).code).toBe(0);
    expect((await cli(["map", "DATABASE_URL", "NEON_URL"])).code).toBe(0);
    expect(readProject().map).toEqual({ DATABASE_URL: "NEON_URL" });
  });
});

describe("status", () => {
  it("shows project, env, link and key mode", async () => {
    writeProject(repo, { project: "shop" });
    const empty = JSON.parse((await cli(["status", "--json"])).stdout);
    expect(empty).toMatchObject({ project: "shop", env: "development", link: null, keyMode: null });
    expect(empty.projectFile).toBe(projectFile());

    await add("A_KEY", "val-db-global");
    const r = await cli(["status", "--json", "--env", "production"]);
    expect(r.code).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ project: "shop", env: "production", link: null, keyMode: "file" });

    const text = await cli(["status"], t.root);
    expect(text.stdout).toMatch(/Project:\s+none \(global values only\)/);
    expect(text.stdout).toMatch(/Link:\s+none/);
    expect(text.stdout).toMatch(/Key mode:\s+file/);
  });
});
