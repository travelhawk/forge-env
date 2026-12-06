import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { findProjectFile } from "../src/core/projectfile.js";
import { projectContext, targetScope } from "../src/core/scope.js";
import { useTempHome } from "./home.js";
import type { TempHome } from "./home.js";

let t: TempHome;
let repo: string;
beforeEach(() => {
  t = useTempHome();
  repo = path.join(t.root, "repo");
  fs.mkdirSync(path.join(repo, "src", "deep"), { recursive: true });
});
afterEach(() => t.cleanup());

function write(data: unknown): void {
  fs.writeFileSync(path.join(repo, ".forge-env.json"), typeof data === "string" ? data : JSON.stringify(data));
}

describe("project file discovery (FR-07)", () => {
  it("is found from a subfolder, with defaults for missing fields and reserved fields kept", () => {
    write({ project: "shop", link: { server: "https://x" } });
    const found = findProjectFile(path.join(repo, "src", "deep"));
    expect(found?.dir).toBe(repo);
    expect(found?.data).toMatchObject({ project: "shop", required: [], map: {}, link: { server: "https://x" } });
  });

  it("returns null when there is no project file up to the root", () => {
    expect(findProjectFile(path.join(repo, "src"))).toBeNull();
  });

  it.each([
    ["{ not json", /not valid JSON/],
    [{ required: [] }, /"project"/],
    [{ project: "global" }, /reserved/],
    [{ project: "shop", required: ["OK", "1BAD"] }, /"required"/],
    [{ project: "shop", map: { A: 5 } }, /"map"/],
  ])("rejects an invalid file %#", (data, msg) => {
    write(data);
    expect(() => findProjectFile(repo)).toThrow(msg);
  });
});

describe("scope selection", () => {
  it("-p overrides the project name but keeps the file", () => {
    write({ project: "shop", required: ["A"] });
    const ctx = projectContext({ project: "other" }, path.join(repo, "src"));
    expect(ctx.project).toBe("other");
    expect(ctx.file?.data.required).toEqual(["A"]);
  });

  it("writes go to -p, else --global, else the project file, else global", () => {
    write({ project: "shop" });
    const sub = path.join(repo, "src");
    expect(targetScope({}, sub).scope).toBe("shop");
    expect(targetScope({ global: true }, sub).scope).toBe("global");
    expect(targetScope({ project: "x", env: "production" }, sub)).toMatchObject({ scope: "x", env: "production" });
    expect(targetScope({}, t.root).scope).toBe("global");
    expect(() => targetScope({ project: "x", global: true }, sub)).toThrow(/either/);
    expect(() => targetScope({ env: "bad env" }, sub)).toThrow(/Invalid environment/);
  });
});
