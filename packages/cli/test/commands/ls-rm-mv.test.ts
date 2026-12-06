import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readStore } from "../../src/core/store.js";
import { decryptEntry, expectNoLeak, runCli, useTempHome, writeProject } from "../helpers.js";
import type { CliResult, TempHome } from "../helpers.js";

const io = vi.hoisted(() => ({ stdin: "" }));
vi.mock("../../src/core/input.js", () => ({
  readStdin: async () => io.stdin,
  readHidden: async () => "",
}));

let t: TempHome;
let repo: string;
const outputs: CliResult[] = [];

async function add(name: string, value: string, ...args: string[]) {
  io.stdin = value;
  const r = await runCli(["add", name, "--stdin", ...args], { cwd: t.root });
  expect(r.code).toBe(0);
  outputs.push(r);
}

async function cli(args: string[], cwd = t.root) {
  const r = await runCli(args, { cwd });
  outputs.push(r);
  return r;
}

beforeEach(async () => {
  t = useTempHome();
  outputs.length = 0;
  repo = path.join(t.root, "repo");
  writeProject(repo, { project: "shop", map: { DATABASE_URL: "NEON_SHOP" } });
  await add("DATABASE_URL", "val-global-db", "--global");
  await add("NEON_SHOP", "val-neon-prod", "-p", "shop", "--env", "production");
  await add("NEON_SHOP", "val-neon-default", "--global");
  await add("OTHER", "val-other", "-p", "elsewhere");
});
afterEach(() => {
  expectNoLeak(["val-global-db", "val-neon-prod", "val-neon-default", "val-other"], ...outputs);
  t.cleanup();
});

describe("ls", () => {
  it("lists every entry outside a project, with a stable JSON shape and no ciphertext", async () => {
    const r = await cli(["ls", "--json"]);
    expect(r.code).toBe(0);
    const data = JSON.parse(r.stdout);
    expect(data.project).toBeNull();
    expect(data.entries.map((e: { scope: string; name: string; env: string | null }) => `${e.scope}:${e.name}:${e.env}`)).toEqual([
      "global:DATABASE_URL:null",
      "global:NEON_SHOP:null",
      "elsewhere:OTHER:null",
      "shop:NEON_SHOP:production",
    ]);
    expect(Object.keys(data.entries[0]).sort()).toEqual(
      ["createdAt", "env", "fp", "name", "scope", "source", "storeName", "updatedAt"].sort(),
    );
    expect(r.stdout).not.toMatch(/cipher/);
    const text = await cli(["ls"]);
    expect(text.stdout).toMatch(/^NAME\s+SCOPE\s+ENV\s+FP\s+UPDATED\s+SOURCE/);
    expect(text.stdout).toMatch(/OTHER\s+elsewhere\s+-\s+[0-9a-f]{8}\s+\d{4}-\d\d-\d\d\s+local/);
  });

  it("shows the values in effect inside a project, honoring map and --env", async () => {
    const dev = JSON.parse((await cli(["ls", "--json"], repo)).stdout);
    expect(dev).toMatchObject({ project: "shop", env: "development" });
    const byName = Object.fromEntries(dev.entries.map((e: { name: string }) => [e.name, e]));
    expect(Object.keys(byName).sort()).toEqual(["DATABASE_URL", "NEON_SHOP"]);
    expect(byName.DATABASE_URL).toMatchObject({ storeName: "NEON_SHOP", scope: "global", env: null });
    const prod = JSON.parse((await cli(["ls", "--json", "--env", "production"], repo)).stdout);
    const prodDb = prod.entries.find((e: { name: string }) => e.name === "DATABASE_URL");
    expect(prodDb).toMatchObject({ storeName: "NEON_SHOP", scope: "shop", env: "production" });
    const text = await cli(["ls"], repo);
    expect(text.stdout).toMatch(/Project shop, env development/);
    expect(text.stdout).toMatch(/DATABASE_URL -> NEON_SHOP/);
    const all = JSON.parse((await cli(["ls", "--json", "--all"], repo)).stdout);
    expect(all.entries).toHaveLength(4);
  });

  it("says how to start when the store is empty", async () => {
    fs.rmSync(t.home, { recursive: true });
    const r = await cli(["ls"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/No secrets stored/);
  });
});

describe("rm", () => {
  it("deletes exactly the entry chosen by scope and env", async () => {
    const r = await cli(["rm", "NEON_SHOP", "--env", "production"], repo);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("Removed NEON_SHOP (project shop, env production).\n");
    expect(readStore().entries.filter((e) => e.name === "NEON_SHOP").map((e) => e.scope)).toEqual(["global"]);
  });

  it("fails when the entry is not there and says where the name exists", async () => {
    const r = await cli(["rm", "NEON_SHOP"], repo);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/No NEON_SHOP in project shop\. It exists in: .*-p, --global and --env/);
    expect(r.stderr).toMatch(/project shop, env production/);
    expect(r.stderr).toMatch(/; global\.|in: global;/);
    expect(readStore().entries).toHaveLength(4);
  });
});

describe("mv", () => {
  it("renames in place, keeping id, creation date and value", async () => {
    const before = readStore().entries.find((e) => e.name === "DATABASE_URL")!;
    const r = await cli(["mv", "DATABASE_URL", "PG_URL", "--global"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe(`Renamed DATABASE_URL -> PG_URL (global), fp ${before.fp}.\n`);
    const after = readStore().entries.find((e) => e.name === "PG_URL")!;
    expect(after).toMatchObject({ id: before.id, createdAt: before.createdAt, scope: "global" });
    expect(readStore().entries.some((e) => e.name === "DATABASE_URL")).toBe(false);
    expect(await decryptEntry("PG_URL", "global")).toBe("val-global-db");
  });

  it("copies with --copy and refuses to replace an existing name without --force", async () => {
    const copy = await cli(["mv", "NEON_SHOP", "NEON_COPY", "--global", "--copy"]);
    expect(copy.stdout).toMatch(/^Copied NEON_SHOP -> NEON_COPY/);
    const entries = readStore().entries;
    const src = entries.find((e) => e.name === "NEON_SHOP" && e.scope === "global")!;
    const dst = entries.find((e) => e.name === "NEON_COPY")!;
    expect(dst.id).not.toBe(src.id);
    expect(dst.fp).toBe(src.fp);
    expect(await decryptEntry("NEON_COPY", "global")).toBe("val-neon-default");

    const clash = await cli(["mv", "DATABASE_URL", "NEON_COPY", "--global"]);
    expect(clash.code).toBe(1);
    expect(clash.stderr).toMatch(/already exists.*--force/);
    const forced = await cli(["mv", "DATABASE_URL", "NEON_COPY", "--global", "--force"]);
    expect(forced.code).toBe(0);
    expect(await decryptEntry("NEON_COPY", "global")).toBe("val-global-db");
    expect(readStore().entries.filter((e) => e.name === "NEON_COPY")).toHaveLength(1);
  });
});

describe("cli", () => {
  it("exits 1 on unknown options and 0 for --version", async () => {
    expect((await cli(["ls", "--nope"])).code).toBe(1);
    const v = await cli(["--version"]);
    expect(v.code).toBe(0);
    expect(v.stdout).toMatch(/^\d+\.\d+\.\d+/);
  });
});
