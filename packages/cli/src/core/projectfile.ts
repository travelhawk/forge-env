import fs from "node:fs";
import path from "node:path";
import { CliError } from "./errors.js";
import { assertProjectName, isKeyName } from "./names.js";

export const PROJECT_FILE = ".forge-env.json";

export interface ProjectFile {
  project: string;
  required: string[];
  /** Name the project uses -> name in the store. */
  map: Record<string, string>;
  /** Reserved for release 2 (server binding). */
  link?: unknown;
}

export interface FoundProjectFile {
  path: string;
  dir: string;
  data: ProjectFile;
}

function invalid(file: string, detail: string): CliError {
  return new CliError(`Invalid project file ${file}: ${detail}.`);
}

export function parseProjectFile(text: string, file: string): ProjectFile {
  let raw: unknown;
  try {
    // Windows PowerShell 5.1 and older editors write a UTF-8 BOM.
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw invalid(file, "not valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw invalid(file, "expected a JSON object");
  const data = raw as Record<string, unknown>;
  if (typeof data.project !== "string" || data.project === "") throw invalid(file, '"project" must be a name');
  try {
    assertProjectName(data.project);
  } catch (e) {
    throw invalid(file, (e as Error).message);
  }
  const required = data.required ?? [];
  if (!Array.isArray(required) || !required.every((k) => typeof k === "string" && isKeyName(k))) {
    throw invalid(file, '"required" must be a list of key names');
  }
  const map = data.map ?? {};
  if (
    typeof map !== "object" ||
    map === null ||
    Array.isArray(map) ||
    !Object.entries(map).every(([k, v]) => isKeyName(k) && typeof v === "string" && isKeyName(v))
  ) {
    throw invalid(file, '"map" must map key names to key names');
  }
  return { ...data, project: data.project, required: required as string[], map: map as Record<string, string> };
}

/** Looks for .forge-env.json in `startDir` and every parent directory. */
export function findProjectFile(startDir: string = process.cwd()): FoundProjectFile | null {
  let dir = path.resolve(startDir);
  for (;;) {
    const file = path.join(dir, PROJECT_FILE);
    let text: string | null = null;
    try {
      text = fs.readFileSync(file, "utf8");
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ENOTDIR") throw new CliError(`Cannot read project file ${file} (${code}).`);
    }
    if (text !== null) return { path: file, dir, data: parseProjectFile(text, file) };
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}
