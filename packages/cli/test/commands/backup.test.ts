import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildBackup, sealBackup } from "../../src/core/backup.js";
import { fingerprint } from "../../src/core/fingerprint.js";
import { keyFilePath } from "../../src/core/keyring.js";
import { storeFile } from "../../src/core/paths.js";
import { readStore } from "../../src/core/store.js";
import { openVault } from "../../src/core/vault.js";
import { decryptEntry, expectNoLeak, runCli, useTempHome, writeProject } from "../helpers.js";
import type { CliResult, TempHome } from "../helpers.js";

const io = vi.hoisted(() => ({ stdin: "", tty: true, hidden: [] as string[], lines: [] as string[] }));
vi.mock("../../src/core/input.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../src/core/input.js")>();
  return {
    ...real,
    readStdin: async () => io.stdin,
    assertTty: (action: string) => real.assertTty(action, { isTTY: io.tty }),
    readHidden: async () => io.hidden.shift() ?? "",
    readLine: async () => io.lines.shift() ?? "",
  };
});

const PASS = "correct horse battery";
const VALUES = {
  global: "glob-db-url-1234",
  prod: "prod-db-url-5678",
  api: "api/key+with?odd&chars",
  multi: "line one\nline two",
  other: "other-machine-value-99",
};
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

let t: TempHome;
let homeA: string;
let homeB: string;
let repo: string;
let file: string;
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

function useHome(home: string) {
  vi.stubEnv("FORGE_ENV_HOME", home);
}

async function backup(...args: string[]) {
  io.hidden.push(PASS, PASS);
  return cli(["backup", file, ...args]);
}

async function restore(...args: string[]) {
  io.hidden.push(PASS);
  return cli(["restore", file, ...args]);
}

/** The value the child sees under run, as a hash, so nothing is printed. */
async function runHash(name: string, ...args: string[]) {
  const r = await cli([
    "run",
    ...args,
    "--",
    process.execPath,
    "-e",
    `console.log(require("crypto").createHash("sha256").update(process.env.${name} ?? "").digest("hex"))`,
  ]);
  expect(r.code).toBe(0);
  return r.stdout.trim();
}

beforeEach(async () => {
  t = useTempHome();
  Object.assign(io, { stdin: "", tty: true, hidden: [], lines: [] });
  outputs.length = 0;
  homeA = t.home;
  homeB = path.join(t.root, "home-b");
  repo = path.join(t.root, "repo");
  file = path.join(t.root, "forge-env.backup");
  writeProject(repo, { project: "shop", required: [] });
  await add("DATABASE_URL", VALUES.global, "--global");
  await add("DATABASE_URL", VALUES.prod, "-p", "shop", "--env", "production");
  await add("API_KEY", VALUES.api);
});
afterEach(() => {
  const backupText = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  for (const v of Object.values(VALUES)) expect(backupText.includes(v)).toBe(false);
  for (const home of [homeA, homeB]) {
    useHome(home);
    expectNoLeak(Object.values(VALUES), ...outputs);
  }
  t.cleanup();
});

describe("backup and restore (FR-13)", () => {
  it("restores names, values and fingerprints into a fresh store", async () => {
    await add("TLS_KEY", VALUES.multi, "--global");
    const b = await backup();
    expect(b.code).toBe(0);
    expect(b.stdout).toMatch(/4 entries/);
    expect(fs.readFileSync(file, "utf8")).toMatch(/^-----BEGIN AGE ENCRYPTED FILE-----/);
    const lsA = JSON.parse((await cli(["ls", "--all", "--json"])).stdout);
    const keyA = readStore().key?.id;

    useHome(homeB);
    const r = await restore();
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/4 added/);
    expect(await runHash("DATABASE_URL")).toBe(sha(VALUES.global));
    expect(await runHash("DATABASE_URL", "--env", "production")).toBe(sha(VALUES.prod));
    expect(await runHash("API_KEY")).toBe(sha(VALUES.api));
    expect(await runHash("TLS_KEY")).toBe(sha(VALUES.multi));
    const lsB = JSON.parse((await cli(["ls", "--all", "--json"])).stdout);
    const view = (rows: Array<Record<string, unknown>>) =>
      rows.map(({ name, scope, env, fp, createdAt }) => ({ name, scope, env, fp, createdAt }));
    expect(view(lsB.entries)).toEqual(view(lsA.entries));
    expect(readStore().key?.id).not.toBe(keyA);
  }, 60_000); // two scrypt passphrase runs plus four child processes; slow on Windows runners

  it("NFR-01: refuses a backup with a NUL byte in a value, naming only the key", async () => {
    const store = readStore();
    const payload = await buildBackup(store, await openVault(store, { allowCreate: false }));
    const api = payload.entries.find((e) => e.name === "API_KEY");
    if (!api) throw new Error("no API_KEY in backup");
    api.value = "nul-api\u0000value-77";
    fs.writeFileSync(file, await sealBackup(payload, PASS));

    useHome(homeB);
    const r = await restore();
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/API_KEY contains a NUL byte/);
    expect(fs.existsSync(storeFile()) ? readStore().entries : []).toEqual([]);
    expectNoLeak(["nul-api", "value-77"], r);
  });

  it("aborts both commands without a terminal and writes nothing", async () => {
    io.tty = false;
    const b = await cli(["backup", file]);
    expect(b.code).toBe(1);
    expect(b.stderr).toMatch(/needs an interactive terminal/);
    expect(fs.existsSync(file)).toBe(false);

    io.tty = true;
    expect((await backup()).code).toBe(0);
    io.tty = false;
    useHome(homeB);
    const r = await cli(["restore", file]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/needs an interactive terminal/);
    expect(fs.existsSync(storeFile())).toBe(false);
  });

  it("rejects mismatched or short passphrases and an existing file without --force", async () => {
    io.hidden.push(PASS, PASS + "x");
    expect((await cli(["backup", file])).stderr).toMatch(/do not match/);
    io.hidden.push("short");
    expect((await cli(["backup", file])).stderr).toMatch(/at least 8/);
    expect(fs.existsSync(file)).toBe(false);

    expect((await backup()).code).toBe(0);
    const again = await backup();
    expect(again.code).toBe(1);
    expect(again.stderr).toMatch(/--force/);
    expect((await backup("--force")).code).toBe(0);
  });

  it("refuses a wrong passphrase and leaves the store unchanged", async () => {
    expect((await backup()).code).toBe(0);
    useHome(homeB);
    await add("OTHER", VALUES.other, "--global");
    const before = fs.readFileSync(storeFile(), "utf8");
    io.hidden.push("wrong passphrase!");
    const r = await cli(["restore", file]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/Wrong passphrase/);
    expect(fs.readFileSync(storeFile(), "utf8")).toBe(before);
  });

  it("asks on conflicts: skip, overwrite, or the same for all", async () => {
    expect((await backup()).code).toBe(0);
    useHome(homeB);
    await add("API_KEY", VALUES.other);
    await add("DATABASE_URL", VALUES.other, "--global");
    await add("DATABASE_URL", VALUES.prod, "-p", "shop", "--env", "production");

    // Asked in store order: DATABASE_URL global: overwrite; API_KEY: skip. The production value is identical: no question.
    io.lines.push("o", "s");
    const r = await restore();
    expect(r.code).toBe(0);
    expect(io.lines).toEqual([]);
    expect(r.stdout).toMatch(/0 added, 1 overwritten, 1 skipped \(API_KEY\), 1 unchanged/);
    expect((await decryptEntry("API_KEY", "shop")) === VALUES.other).toBe(true);
    expect((await decryptEntry("DATABASE_URL", "global")) === VALUES.global).toBe(true);

    await add("API_KEY", VALUES.other);
    await add("DATABASE_URL", VALUES.other, "--global");
    io.lines.push("O");
    expect((await restore()).stdout).toMatch(/2 overwritten/);
    expect(io.lines).toEqual([]);
    expect((await decryptEntry("API_KEY", "shop")) === VALUES.api).toBe(true);
  });

  it("supports --skip-existing and --overwrite without questions", async () => {
    expect((await backup()).code).toBe(0);
    useHome(homeB);
    await add("API_KEY", VALUES.other);
    expect((await restore("--skip-existing")).stdout).toMatch(/1 skipped/);
    expect((await decryptEntry("API_KEY", "shop")) === VALUES.other).toBe(true);
    expect((await restore("--overwrite")).stdout).toMatch(/1 overwritten/);
    expect((await decryptEntry("API_KEY", "shop")) === VALUES.api).toBe(true);
    expect((await cli(["restore", file, "--overwrite", "--skip-existing"])).code).toBe(1);
  });

  it("takes over the backup's fingerprint secret and recomputes existing fingerprints", async () => {
    expect((await backup()).code).toBe(0);
    const secretA = (await openVault(readStore(), { allowCreate: false })).fpSecret;
    useHome(homeB);
    await add("OTHER", VALUES.other, "--global");
    expect((await restore()).code).toBe(0);
    const other = readStore().entries.find((e) => e.name === "OTHER");
    expect(other?.fp).toBe(fingerprint(secretA, VALUES.other));
  });

  it("never includes team entries", async () => {
    const store = JSON.parse(fs.readFileSync(storeFile(), "utf8"));
    store.entries.push({ ...store.entries[0], id: "team-1", name: "TEAM_ONLY", source: "team" });
    fs.writeFileSync(storeFile(), JSON.stringify(store));
    expect((await backup()).stdout).toMatch(/3 entries/);
    useHome(homeB);
    expect((await restore()).code).toBe(0);
    expect(readStore().entries.map((e) => e.name)).not.toContain("TEAM_ONLY");
  });

  it("recovers from a damaged store file, after confirmation, keeping the damaged file", async () => {
    expect((await backup()).code).toBe(0);
    fs.writeFileSync(path.join(homeA, "store.json"), "{ not json");
    expect((await cli(["ls", "--all"])).code).toBe(1);

    io.lines.push("n");
    expect((await restore()).code).toBe(1);
    expect(fs.readFileSync(path.join(homeA, "store.json"), "utf8")).toBe("{ not json");

    io.lines.push("y");
    const r = await restore();
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/3 added/);
    const kept = fs.readdirSync(homeA).filter((f) => f.startsWith("store.damaged-"));
    expect(kept).toHaveLength(1);
    expect(await runHash("API_KEY")).toBe(sha(VALUES.api));
  });

  it("recovers a store whose key is lost, after confirmation, keeping the old file", async () => {
    expect((await backup()).code).toBe(0);
    const id = readStore().key?.id as string;
    fs.rmSync(keyFilePath(id));
    expect((await cli(["ls", "--all"])).code).toBe(0);

    io.lines.push("n");
    const no = await restore();
    expect(no.code).toBe(1);
    expect(readStore().key?.id).toBe(id);

    io.lines.push("y");
    const r = await restore();
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/3 added/);
    const kept = fs.readdirSync(homeA).filter((f) => f.startsWith("store.unreadable-"));
    expect(kept).toHaveLength(1);
    expect(await runHash("API_KEY")).toBe(sha(VALUES.api));
  });
});
