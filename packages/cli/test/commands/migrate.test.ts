import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readStore } from "../../src/core/store.js";
import { openVault } from "../../src/core/vault.js";
import { decryptEntry, expectNoLeak, runCli, useTempHome } from "../helpers.js";
import type { CliResult, TempHome } from "../helpers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HASH_ENV = path.join(HERE, "..", "fixtures", "hash-env.cjs");
const ENVAULT_JS = path.join(HERE, "..", "fixtures", "envault-legacy.cjs");
const NODE = process.execPath;
const onWindows = process.platform === "win32";

interface Legacy {
  name: string;
  project: string;
  value: string;
  createdAt: string;
}

const LEGACY: Legacy[] = [
  { name: "DATABASE_URL", project: "global", value: "legacy-global-db-1111", createdAt: "2025-03-01T10:00:00.000Z" },
  { name: "DATABASE_URL", project: "shop", value: "legacy-shop-db-2222", createdAt: "2025-04-02T11:00:00.000Z" },
  { name: "API_KEY", project: "global", value: "legacy-api-key-ä\u{1f511}-3333", createdAt: "2025-05-03T12:00:00.000Z" },
  { name: "TOKEN", project: "other", value: "legacy-other-tok-4444", createdAt: "2025-06-04T13:00:00.000Z" },
];
const VALUES = LEGACY.map((l) => l.value);
const sha8 = (v: string) => createHash("sha256").update(v).digest("hex").slice(0, 8);

/** Encrypts values with Windows DPAPI (CurrentUser) in one PowerShell call, like envault did. */
function dpapiProtect(values: string[]): string[] {
  const script = [
    "Add-Type -AssemblyName System.Security",
    "foreach ($l in [Console]::In.ReadToEnd().Split(\"`n\")) { $b = [Convert]::FromBase64String($l.Trim()); " +
      "$e = [Security.Cryptography.ProtectedData]::Protect($b, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); " +
      "[Console]::Out.WriteLine([Convert]::ToBase64String($e)) }",
  ].join("; ");
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    input: values.map((v) => Buffer.from(v, "utf8").toString("base64")).join("\n"),
    encoding: "utf8",
  });
  if (r.status !== 0) throw new Error("DPAPI protect failed");
  return r.stdout.split(/\r?\n/).filter(Boolean);
}

let t: TempHome;
let legacyDir: string;
let legacyFile: string;
const outputs: CliResult[] = [];

async function cli(args: string[], cwd = t.root) {
  const r = await runCli(args, { cwd });
  outputs.push(r);
  return r;
}

function writeLegacy(secrets: unknown[], file = legacyFile): string {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const text = JSON.stringify({ version: 1, secrets }, null, 2);
  fs.writeFileSync(file, text);
  return text;
}

function legacyFixture(): string {
  const ciphers = dpapiProtect(VALUES);
  return writeLegacy(
    LEGACY.map((l, i) => ({ name: l.name, project: l.project, cipher: ciphers[i], fp: sha8(l.value), createdAt: l.createdAt })),
  );
}

beforeEach(() => {
  t = useTempHome();
  outputs.length = 0;
  // envault keeps its store in <home>/.envault/store.json.
  legacyDir = path.join(t.root, "winhome");
  legacyFile = path.join(legacyDir, ".envault", "store.json");
});
afterEach(() => {
  expectNoLeak(VALUES, ...outputs);
  t.cleanup();
});

describe.runIf(onWindows)("migrate from envault (FR-14, Windows DPAPI)", () => {
  it("splits global and project entries of the same name, keeps createdAt, recomputes fp, leaves the old file", async () => {
    const before = legacyFixture();
    const r = await cli(["migrate", "--from", legacyFile]);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Imported 4, skipped 0, failed 0\./);

    const store = readStore();
    const vault = await openVault(store, { allowCreate: false });
    for (const l of LEGACY) {
      const scope = l.project;
      const entry = store.entries.find((e) => e.name === l.name && e.scope === scope);
      expect(entry, `${l.name}@${scope}`).toBeDefined();
      expect(entry!.env).toBeNull();
      expect(entry!.source).toBe("local");
      expect(entry!.createdAt).toBe(l.createdAt);
      expect(entry!.fp).toBe(vault.fingerprint(l.value));
      expect(entry!.fp).not.toBe(sha8(l.value));
      expect(await decryptEntry(l.name, scope)).toBe(l.value);
    }
    expect(store.entries).toHaveLength(4);
    expect(store.migrations?.envault?.completedAt).toEqual(expect.any(String));
    expect(fs.readFileSync(legacyFile, "utf8")).toBe(before);

    const again = await cli(["migrate", "--from", legacyFile]);
    expect(again.code).toBe(0);
    expect(again.stdout).toMatch(/DATABASE_URL\s+shop\s+fp [0-9a-f]{8}\s+skipped \(already in forge-env\)/);
    expect(again.stdout).toMatch(/Imported 0, skipped 4, failed 0\./);
    expect(readStore().entries).toHaveLength(4);
    expect(fs.readFileSync(legacyFile, "utf8")).toBe(before);
  });

  it("AC: per project, a child process sees the same values under envault run and forge-env run", async () => {
    legacyFixture();
    vi.stubEnv("ENVAULT_STORE", legacyFile);
    expect((await cli(["migrate"])).code).toBe(0);

    // The old tool is CommonJS; the repo root is ESM.
    const envault = path.join(t.root, "envault.cjs");
    fs.copyFileSync(ENVAULT_JS, envault);
    const names = ["API_KEY", "DATABASE_URL", "TOKEN"];
    for (const project of ["shop", "other"]) {
      const expected = createHash("sha256")
        .update(
          names
            .map((n) => {
              const hit = LEGACY.find((l) => l.name === n && l.project === project) ?? LEGACY.find((l) => l.name === n && l.project === "global");
              return `${n}=${hit ? hit.value : "<unset>"}`;
            })
            .join("\n"),
        )
        .digest("hex");

      const old = spawnSync(NODE, [envault, "run", "-p", project, "--", `"${NODE}"`, `"${HASH_ENV}"`, ...names], {
        encoding: "utf8",
        env: { ...process.env, USERPROFILE: legacyDir, HOME: legacyDir },
      });
      expect(old.status).toBe(0);
      const now = await cli(["run", "-p", project, "--", NODE, HASH_ENV, ...names]);
      expect(now.code).toBe(0);
      expect(old.stdout.trim()).toBe(expected);
      expect(now.stdout.trim()).toBe(expected);
      outputs.push({ code: 0, stdout: old.stdout, stderr: old.stderr });
    }
    // Long timeout: the old tool starts one PowerShell per value.
  }, 90000);

  it("reports undecryptable entries by name, exits non-zero and does not mark the migration done", async () => {
    const [good] = dpapiProtect([VALUES[0]!]);
    writeLegacy([
      { name: "DATABASE_URL", project: "global", cipher: good, fp: "x", createdAt: LEGACY[0]!.createdAt },
      { name: "BROKEN_KEY", project: "shop", cipher: Buffer.from("not dpapi").toString("base64"), fp: "x", createdAt: "2025-01-01T00:00:00.000Z" },
    ]);
    const r = await cli(["migrate", "--from", legacyFile]);
    expect(r.code).toBe(1);
    expect(r.stdout).toMatch(/BROKEN_KEY\s+shop\s+failed: cannot be decrypted/);
    expect(r.stderr).toMatch(/not complete.*BROKEN_KEY/);
    expect(await decryptEntry("DATABASE_URL", "global")).toBe(VALUES[0]);
    const store = readStore();
    expect(store.entries.map((e) => e.name)).toEqual(["DATABASE_URL"]);
    expect(store.migrations?.envault?.completedAt).toBeUndefined();
  });
});

describe("migrate: input errors", () => {
  it("aborts on a broken or unreadable file and imports nothing", async () => {
    fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
    for (const text of ["{ not json", JSON.stringify({ version: 2, secrets: [] }), JSON.stringify({ version: 1, secrets: [{ name: "A" }] })]) {
      fs.writeFileSync(legacyFile, text);
      const r = await cli(["migrate", "--from", legacyFile]);
      expect(r.code).toBe(1);
      expect(r.stderr).toMatch(/Nothing was imported/);
      expect(fs.readFileSync(legacyFile, "utf8")).toBe(text);
    }
    vi.stubEnv("ENVAULT_STORE", path.join(t.root, "missing.json"));
    const missing = await cli(["migrate"]);
    expect(missing.code).toBe(1);
    expect(missing.stderr).toMatch(/Cannot read .*missing\.json.*Nothing was imported/);
    expect(readStore().entries).toEqual([]);
  });

  it.runIf(!onWindows)("explains that migration needs Windows", async () => {
    writeLegacy([{ name: "A", project: "global", cipher: "AAAA", fp: "x", createdAt: "2025-01-01T00:00:00.000Z" }]);
    const r = await cli(["migrate", "--from", legacyFile]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/only possible on Windows/);
  });
});

describe("migration hint", () => {
  it("is shown once, on stderr, when an envault store exists, and not by migrate itself", async () => {
    const quiet = await cli(["ls"]);
    expect(quiet.stderr).not.toMatch(/envault/);

    writeLegacy([]);
    vi.stubEnv("ENVAULT_STORE", legacyFile);
    const first = await cli(["ls"]);
    expect(first.code).toBe(0);
    expect(first.stderr).toMatch(/Found an envault store .*Run "forge-env migrate"/);
    expect(readStore().migrations?.envault?.hintShownAt).toEqual(expect.any(String));
    const second = await cli(["ls"]);
    expect(second.stderr).not.toMatch(/envault/);
  });

  it("is not shown before migrate or after a completed migration", async () => {
    writeLegacy([]);
    vi.stubEnv("ENVAULT_STORE", legacyFile);
    const r = await cli(["migrate"]);
    expect(r.code).toBe(0);
    expect(r.stderr).not.toMatch(/Found an envault store/);
    expect(r.stdout).toMatch(/Nothing to migrate/);
    expect(readStore().migrations?.envault?.completedAt).toEqual(expect.any(String));
    expect((await cli(["ls"])).stderr).not.toMatch(/envault/);
  });
});
