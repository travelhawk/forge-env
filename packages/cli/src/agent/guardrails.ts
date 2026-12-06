import os from "node:os";
import path from "node:path";

export const BLOCK_BEGIN = '<!-- forge-env:begin (managed by "forge-env agent setup") -->';
export const BLOCK_END = "<!-- forge-env:end -->";
const BEGIN_PREFIX = "<!-- forge-env:begin";

/** The guardrail text for AGENTS.md and CLAUDE.md (FR-15). */
export const GUARDRAIL_BLOCK = [
  BLOCK_BEGIN,
  "## Secrets (forge-env)",
  "",
  "- Never read, print or write secret values. No `cat .env`, no env dumps, no echoing keys.",
  "- Secrets live in forge-env. `forge-env ls` shows names and fingerprints, never values.",
  "- A secret is missing? Ask the user to copy the value to the clipboard, then run `forge-env add NAME`.",
  "- Secrets you generate (JWT secret, database password): pipe them in without printing them:",
  "  `node -e \"process.stdout.write(require('crypto').randomBytes(32).toString('hex'))\" | forge-env add JWT_SECRET --stdin`",
  "- Start apps with `forge-env run -- <command>`. Never use `--no-mask`.",
  "- `forge-env check` lists missing required keys. Ask the user for missing values; never use placeholder values.",
  "- Sync to CI or hosting (`forge-env sync gh`, `forge-env sync vercel`) only when the user asks. Show the user the key list first; pass `--yes` only after the user confirmed it.",
  "- Do not read the forge-env store directory or its key file, and do not read `.env` files.",
  BLOCK_END,
].join("\n");

export type BlockChange = "added" | "updated" | "unchanged";

/** Puts the block between the markers, or appends it. Keeps all other text and its line endings. */
export function upsertBlock(text: string): { text: string; change: BlockChange } {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const block = GUARDRAIL_BLOCK.split("\n").join(eol);
  const start = text.indexOf(BEGIN_PREFIX);
  const end = start === -1 ? -1 : text.indexOf(BLOCK_END, start);
  if (end !== -1) {
    const next = text.slice(0, start) + block + text.slice(end + BLOCK_END.length);
    return { text: next, change: next === text ? "unchanged" : "updated" };
  }
  if (text === "") return { text: block + eol, change: "added" };
  const sep = text.endsWith(eol) ? eol : eol + eol;
  return { text: text + sep + block + eol, change: "added" };
}

/** A path in Claude Code rule syntax: ~/ for the home dir, //c/... for absolute paths. */
function rulePath(abs: string): string {
  const rel = path.relative(os.homedir(), abs);
  if (rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel)) return `~/${rel.split(path.sep).join("/")}`;
  const posix = abs.split(path.sep).join("/").replace(/^([A-Za-z]):/, (_, d: string) => `/${d.toLowerCase()}`);
  return `/${posix}`;
}

/** Read deny rules for Claude Code: the store directory, its key files and .env files. */
export function denyRules(forgeHomeDir: string): string[] {
  const home = rulePath(forgeHomeDir);
  return [`Read(${home}/**)`, `Read(${home}/key-*.txt)`, "Read(.env)", "Read(.env.*)", "Read(**/.env)", "Read(**/.env.*)"];
}
