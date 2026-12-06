import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CliError } from "../src/core/errors.js";
import { lockFile, storeFile } from "../src/core/paths.js";
import { FORMAT_VERSION, lockIsStale, readStore, updateStore } from "../src/core/store.js";
import type { Entry } from "../src/core/store.js";
import { hasBuiltCli, spawnCli } from "./helpers.js";
import { useTempHome } from "./home.js";
import type { TempHome } from "./home.js";

function fakeEntry(name: string): Entry {
  const now = new Date().toISOString();
  return { id: name, name, scope: "global", env: null, cipher: "x", fp: "00000000", createdAt: now, updatedAt: now, source: "local" };
}

let t: TempHome;
beforeEach(() => {
  t = useTempHome();
});
afterEach(() => t.cleanup());

describe("store", () => {
  it("treats a missing file as an empty, versioned store", () => {
    const s = readStore();
    expect(s).toMatchObject({ formatVersion: FORMAT_VERSION, key: null, entries: [] });
  });

  it("refuses a damaged store instead of starting over, without quoting its content", () => {
    fs.mkdirSync(t.home, { recursive: true });
    fs.writeFileSync(storeFile(), '{"formatVersion":1, "entries": [ SECRETISH');
    expect(() => readStore()).toThrow(CliError);
    expect(() => readStore()).toThrow(/damaged/);
    try {
      readStore();
    } catch (e) {
      expect((e as Error).message).not.toContain("SECRETISH");
    }
  });

  it("refuses a store written by a newer version", () => {
    fs.mkdirSync(t.home, { recursive: true });
    fs.writeFileSync(storeFile(), JSON.stringify({ formatVersion: FORMAT_VERSION + 1, entries: [] }));
    expect(() => readStore()).toThrow(/newer/);
  });

  it("keeps unknown fields of the store and its entries (room for team/org)", async () => {
    fs.mkdirSync(t.home, { recursive: true });
    const entry = { ...fakeEntry("A"), org: "acme" };
    fs.writeFileSync(
      storeFile(),
      JSON.stringify({ formatVersion: 1, key: null, fpSecret: null, entries: [entry], teams: [{ id: "t1" }] }),
    );
    await updateStore((s) => {
      s.entries.push(fakeEntry("B"));
    });
    const raw = JSON.parse(fs.readFileSync(storeFile(), "utf8"));
    expect(raw.teams).toEqual([{ id: "t1" }]);
    expect(raw.entries[0].org).toBe("acme");
    expect(raw.entries).toHaveLength(2);
  });

  it("serializes concurrent writers so no entry is lost", async () => {
    await Promise.all(
      Array.from({ length: 15 }, (_, i) =>
        updateStore(async (s) => {
          await new Promise((r) => setTimeout(r, 5));
          s.entries.push(fakeEntry(`K${i}`));
        }),
      ),
    );
    expect(readStore().entries.map((e) => e.name).sort()).toEqual(
      Array.from({ length: 15 }, (_, i) => `K${i}`).sort(),
    );
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  it.runIf(hasBuiltCli)("serializes concurrent writer processes so no write fails or is lost", async () => {
    // On Windows a lock file being deleted makes the next open fail with EPERM for a moment.
    const names: string[] = [];
    const failed: string[] = [];
    for (let round = 0; round < 3; round++) {
      const batch = Array.from({ length: 25 }, (_, i) => `K${round}_${i}`);
      names.push(...batch);
      const results = await Promise.all(
        batch.map((name) => spawnCli(["add", name, "--stdin", "--global"], { cwd: t.root, input: `value-${name}-xyz` })),
      );
      failed.push(...results.filter((r) => r.code !== 0).map((r) => r.stderr));
    }
    expect(failed).toEqual([]);
    expect(readStore().entries.map((e) => e.name).sort()).toEqual(names.sort());
    expect(fs.existsSync(lockFile())).toBe(false);
  }, 120000);

  it("leaves the file untouched when the update fails", async () => {
    await updateStore((s) => {
      s.entries.push(fakeEntry("A"));
    });
    const before = fs.readFileSync(storeFile(), "utf8");
    await expect(
      updateStore((s) => {
        s.entries.length = 0;
        throw new CliError("boom");
      }),
    ).rejects.toThrow("boom");
    expect(fs.readFileSync(storeFile(), "utf8")).toBe(before);
    expect(fs.existsSync(lockFile())).toBe(false);
  });

  it("takes over a lock left by a dead process", async () => {
    fs.mkdirSync(t.home, { recursive: true });
    fs.writeFileSync(lockFile(), "999999 deadbeef");
    await updateStore((s) => {
      s.entries.push(fakeEntry("A"));
    });
    expect(readStore().entries).toHaveLength(1);
  });

  it("never takes over the lock of a live process, however old", () => {
    fs.mkdirSync(t.home, { recursive: true });
    fs.writeFileSync(lockFile(), `${process.pid} cafe`);
    const old = new Date(Date.now() - 10 * 60 * 1000);
    fs.utimesSync(lockFile(), old, old);
    expect(lockIsStale(lockFile())).toBeNull();
    fs.writeFileSync(lockFile(), "garbage");
    fs.utimesSync(lockFile(), old, old);
    expect(lockIsStale(lockFile())).toBe("garbage");
  });

  it("writes atomically: no temp files remain, owner-only permissions", async () => {
    await updateStore((s) => {
      s.entries.push(fakeEntry("A"));
    });
    expect(fs.readdirSync(t.home).filter((f) => f.endsWith(".tmp"))).toEqual([]);
    if (process.platform !== "win32") {
      expect(fs.statSync(storeFile()).mode & 0o777).toBe(0o600);
      expect(fs.statSync(path.dirname(storeFile())).mode & 0o077).toBe(0);
    }
  });
});
