import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { parseDotenv } from "../core/dotenv.js";
import { CliError } from "../core/errors.js";
import { assertProjectName } from "../core/names.js";
import { out, warn } from "../core/output.js";
import { PROJECT_FILE } from "../core/projectfile.js";
import type { ProjectFile } from "../core/projectfile.js";

const EXAMPLE_FILE = ".env.example";

function nameFromFolder(dir: string): string {
  const name = path
    .basename(dir)
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/^[._-]+|-+$/g, "");
  if (name === "") throw new CliError('Cannot derive a project name from this folder. Use "forge-env init NAME".');
  return name;
}

/** Key names from .env.example; its values are never read into the project file. */
function requiredFromExample(dir: string): string[] | null {
  let text: string;
  try {
    text = fs.readFileSync(path.join(dir, EXAMPLE_FILE), "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw new CliError(`Cannot read ${EXAMPLE_FILE} (${(e as NodeJS.ErrnoException).code ?? "error"}).`);
  }
  const { entries, errors } = parseDotenv(text);
  if (errors.length > 0) {
    warn(`Skipped lines in ${EXAMPLE_FILE}: ${errors.map((e) => `line ${e.line} (${e.reason})`).join(", ")}.`);
  }
  return [...new Set(entries.map((e) => e.name))];
}

export function register(program: Command): void {
  program
    .command("init")
    .argument("[project]", "project name (default: the folder name)")
    .description(`create ${PROJECT_FILE} here; required keys come from ${EXAMPLE_FILE} if present`)
    .option("--force", `replace an existing ${PROJECT_FILE}`)
    .action((name: string | undefined, opts: { force?: boolean }) => {
      const dir = process.cwd();
      const file = path.join(dir, PROJECT_FILE);
      if (fs.existsSync(file) && !opts.force) {
        throw new CliError(`${file} already exists. Use --force to replace it.`);
      }
      const project = assertProjectName(name ?? nameFromFolder(dir));
      const fromExample = requiredFromExample(dir);
      const data: ProjectFile = { project, required: fromExample ?? [], map: {} };
      fs.writeFileSync(file, JSON.stringify(data, null, 2) + "\n");

      const n = data.required.length;
      const keys = n === 1 ? "1 required key" : `${n} required keys`;
      const source = fromExample === null ? "" : ` from ${EXAMPLE_FILE}`;
      const list = n > 0 ? `: ${data.required.join(", ")}` : "";
      out(`Created ${PROJECT_FILE} for project ${project} with ${keys}${source}${list}.`);
      out('Commit it; it holds no values. Next: "forge-env check".');
    });
}
