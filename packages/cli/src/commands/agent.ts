import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Command } from "commander";
import { denyRules, upsertBlock } from "../agent/guardrails.js";
import { CliError } from "../core/errors.js";
import { out } from "../core/output.js";
import { forgeHome } from "../core/paths.js";
import { findProjectFile } from "../core/projectfile.js";

interface SetupOptions {
  agentsMd?: boolean;
  claudeMd?: boolean;
  claudeSettings?: boolean;
  global?: boolean;
  project?: boolean;
}

interface Write {
  file: string;
  content: string | null;
  message: string;
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return "";
    throw new CliError(`Cannot read ${file} (${(e as NodeJS.ErrnoException).code ?? "error"}). Nothing was changed.`);
  }
}

function planBlock(file: string): Write {
  const before = readText(file);
  const { text, change } = upsertBlock(before);
  if (change === "unchanged") return { file, content: null, message: `${file} is up to date.` };
  const verb = change === "added" ? "Added the guardrail block to" : "Updated the guardrail block in";
  return { file, content: text, message: `${verb} ${file}.` };
}

function planSettings(file: string): Write {
  const before = readText(file);
  let data: Record<string, unknown> = {};
  if (before.trim() !== "") {
    try {
      data = JSON.parse(before.replace(/^\uFEFF/, "")) as Record<string, unknown>;
    } catch {
      throw new CliError(`${file} is not valid JSON. Fix it, then run "forge-env agent setup" again. Nothing was changed.`);
    }
  }
  const permissions = data && typeof data === "object" && !Array.isArray(data) ? (data.permissions ?? {}) : null;
  if (!permissions || typeof permissions !== "object" || Array.isArray(permissions)) {
    throw new CliError(`${file} has an unexpected shape (expected an object with "permissions"). Nothing was changed.`);
  }
  const deny = (permissions as Record<string, unknown>).deny ?? [];
  if (!Array.isArray(deny)) throw new CliError(`${file}: "permissions.deny" is not a list. Nothing was changed.`);
  const missing = denyRules(forgeHome()).filter((rule) => !deny.includes(rule));
  if (missing.length === 0) return { file, content: null, message: `${file} is up to date.` };
  data.permissions = { ...permissions, deny: [...deny, ...missing] };
  const n = missing.length;
  return { file, content: JSON.stringify(data, null, 2) + "\n", message: `Added ${n} deny ${n === 1 ? "rule" : "rules"} to ${file}.` };
}

export function register(program: Command): void {
  const agent = program.command("agent").description("set up guardrails for AI coding agents");
  agent
    .command("setup")
    .description("add a secrets guardrail block to AGENTS.md/CLAUDE.md and deny rules to Claude Code settings")
    .option("--agents-md", "add the block to AGENTS.md")
    .option("--claude-md", "add the block to CLAUDE.md")
    .option("--claude-settings", "add Read deny rules to Claude Code settings.json")
    .option("--project", "in the project root (default)")
    .option("--global", "in your user files: ~/.codex/AGENTS.md, ~/.claude/CLAUDE.md, ~/.claude/settings.json")
    .action((opts: SetupOptions) => {
      if (!opts.agentsMd && !opts.claudeMd && !opts.claudeSettings) {
        throw new CliError("Choose what to set up: --agents-md, --claude-md and/or --claude-settings.");
      }
      if (opts.global && opts.project) throw new CliError("Use either --project or --global, not both.");
      const home = os.homedir();
      const root = findProjectFile()?.dir ?? process.cwd();
      const files = opts.global
        ? {
            agents: path.join(home, ".codex", "AGENTS.md"),
            claude: path.join(home, ".claude", "CLAUDE.md"),
            settings: path.join(home, ".claude", "settings.json"),
          }
        : {
            agents: path.join(root, "AGENTS.md"),
            claude: path.join(root, "CLAUDE.md"),
            settings: path.join(root, ".claude", "settings.json"),
          };

      // Plan every change first, so an error leaves all files untouched.
      const writes: Write[] = [];
      if (opts.agentsMd) writes.push(planBlock(files.agents));
      if (opts.claudeMd) writes.push(planBlock(files.claude));
      if (opts.claudeSettings) writes.push(planSettings(files.settings));
      for (const w of writes) {
        if (w.content !== null) {
          fs.mkdirSync(path.dirname(w.file), { recursive: true });
          fs.writeFileSync(w.file, w.content);
        }
        out(w.message);
      }
    });
}
