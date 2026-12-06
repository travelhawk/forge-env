import fs from "node:fs";
import type { Command } from "commander";
import { CliError } from "../core/errors.js";
import { assertKeyName } from "../core/names.js";
import { out } from "../core/output.js";
import { findProjectFile, PROJECT_FILE } from "../core/projectfile.js";
import { GLOBAL_SCOPE, readStore } from "../core/store.js";

export function register(program: Command): void {
  program
    .command("map")
    .argument("<name>", "name the project uses, e.g. DATABASE_URL")
    .argument("<target>", "name in the store, e.g. NEON_SHOP_URL")
    .description(`expose a stored secret under another name in this project (writes ${PROJECT_FILE})`)
    .action((name: string, target: string) => {
      assertKeyName(name);
      assertKeyName(target);
      if (name === target) throw new CliError("The name and the target are the same.");
      const found = findProjectFile();
      if (!found) throw new CliError(`No ${PROJECT_FILE} found. Run "forge-env init" first.`);
      const project = found.data.project;
      const exists = readStore().entries.some(
        (e) => e.name === target && (e.scope === GLOBAL_SCOPE || e.scope === project),
      );
      if (!exists) {
        throw new CliError(
          `${target} is not in the store for project ${project} or global. Add it first: "forge-env add ${target}".`,
        );
      }
      // Keep the file as written, including fields this version does not know.
      const raw = JSON.parse(fs.readFileSync(found.path, "utf8").replace(/^\uFEFF/, "")) as Record<string, unknown>;
      raw.map = { ...found.data.map, [name]: target };
      fs.writeFileSync(found.path, JSON.stringify(raw, null, 2) + "\n");
      out(`Mapped ${name} -> ${target} in ${found.path}.`);
    });
}
