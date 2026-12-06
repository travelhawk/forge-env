import { describe, expect, it } from "vitest";
import { missingKeys, resolveEntries } from "../src/core/resolve.js";
import type { Entry } from "../src/core/store.js";

function e(name: string, scope: string, env: string | null = null): Entry {
  const id = `${scope}/${env ?? "-"}/${name}`;
  return { id, name, scope, env, cipher: "", fp: id, createdAt: "", updatedAt: "", source: "local" };
}

function ids(entries: Entry[], opts: Parameters<typeof resolveEntries>[1]): Record<string, string> {
  return Object.fromEntries([...resolveEntries(entries, opts)].map(([k, r]) => [k, r.entry.id]));
}

describe("resolveEntries (FR-09)", () => {
  it("FR-09 AC: project+production beats global; without env the global value wins", () => {
    const entries = [e("DATABASE_URL", "global"), e("DATABASE_URL", "shop", "production")];
    expect(ids(entries, { project: "shop", env: "production" })).toEqual({
      DATABASE_URL: "shop/production/DATABASE_URL",
    });
    expect(ids(entries, { project: "shop", env: "development" })).toEqual({ DATABASE_URL: "global/-/DATABASE_URL" });
  });

  it("follows project+env -> project -> global+env -> global", () => {
    const all = [e("K", "global"), e("K", "global", "dev"), e("K", "p"), e("K", "p", "dev")];
    expect(ids(all, { project: "p", env: "dev" }).K).toBe("p/dev/K");
    expect(ids(all.slice(0, 3), { project: "p", env: "dev" }).K).toBe("p/-/K");
    expect(ids(all.slice(0, 2), { project: "p", env: "dev" }).K).toBe("global/dev/K");
    expect(ids(all.slice(0, 1), { project: "p", env: "dev" }).K).toBe("global/-/K");
  });

  it("ignores other projects and, outside a project, uses only global values", () => {
    const entries = [e("A", "global"), e("B", "other"), e("C", "p")];
    expect(Object.keys(ids(entries, { project: "p", env: "development" }))).toEqual(["A", "C"]);
    expect(Object.keys(ids(entries, { project: null, env: "development" }))).toEqual(["A"]);
  });

  it("applies the map before the lookup; a missing target makes the name missing", () => {
    const entries = [e("NEON_SHOP", "global"), e("NEON_SHOP", "p", "production"), e("DATABASE_URL", "global")];
    const map = { DATABASE_URL: "NEON_SHOP", REDIS_URL: "NOT_THERE" };
    const dev = resolveEntries(entries, { project: "p", env: "development", map });
    expect(dev.get("DATABASE_URL")).toMatchObject({ storeName: "NEON_SHOP", entry: { id: "global/-/NEON_SHOP" } });
    expect(dev.has("REDIS_URL")).toBe(false);
    const prod = resolveEntries(entries, { project: "p", env: "production", map });
    expect(prod.get("DATABASE_URL")?.entry.id).toBe("p/production/NEON_SHOP");
    expect(missingKeys(["DATABASE_URL", "REDIS_URL"], prod)).toEqual(["REDIS_URL"]);
  });
});
