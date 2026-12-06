import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { vi } from "vitest";

const FAKE = path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "fake-tool.cjs");

export interface ToolCall {
  tool: string;
  args: string[];
  stdin: string;
}

/**
 * Puts fake gh/vercel executables first on PATH. They record argv and stdin
 * to a log file inside `dir`, so tests can compare values without printing them.
 */
export function fakeTools(dir: string, tools: string[] = ["gh", "vercel"]): { log: string; calls(): ToolCall[] } {
  const bin = path.join(dir, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const log = path.join(dir, "tool-calls.jsonl");
  for (const tool of tools) {
    if (process.platform === "win32") {
      fs.writeFileSync(path.join(bin, `${tool}.cmd`), `@"${process.execPath}" "${FAKE}" ${tool} %*\r\n`);
    } else {
      const file = path.join(bin, tool);
      fs.writeFileSync(file, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${tool} "$@"\n`);
      fs.chmodSync(file, 0o755);
    }
  }
  vi.stubEnv("PATH", `${bin}${path.delimiter}${process.env.PATH ?? ""}`);
  vi.stubEnv("FAKE_TOOL_LOG", log);
  return {
    log,
    calls() {
      if (!fs.existsSync(log)) return [];
      return fs
        .readFileSync(log, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => JSON.parse(l) as ToolCall);
    },
  };
}
