import fs from "node:fs";
import path from "node:path";

/**
 * Finds an executable on PATH without running it. Returns its full path or
 * null. Never searches the current directory: relative PATH entries are
 * skipped, so a file planted in a project cannot take the place of a tool.
 */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = (env.PATH ?? env.Path ?? "")
    .split(path.delimiter)
    .map((d) => (process.platform === "win32" ? d.replace(/^"(.*)"$/, "$1") : d))
    .filter((d) => d !== "" && path.isAbsolute(d));
  let exts = [""];
  if (process.platform === "win32") {
    const pathext = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    const hasExt = pathext.some((e) => name.toLowerCase().endsWith(e.toLowerCase()));
    exts = hasExt ? [""] : pathext;
  }
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      if (isProgram(file)) return file;
    }
  }
  return null;
}

function isProgram(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile()) return false;
    if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
    return true;
  } catch (e) {
    // Microsoft Store app aliases (winget, Store Python) cannot be stat'ed.
    if (process.platform !== "win32" || (e as NodeJS.ErrnoException).code !== "EACCES") return false;
    try {
      return fs.lstatSync(file).isSymbolicLink() || fs.lstatSync(file).isFile();
    } catch {
      return false;
    }
  }
}

/** Only real programs: a .js or .py found via PATHEXT would start its interpreter by bare name. */
const SPAWNABLE = ".COM;.EXE;.BAT;.CMD";

/**
 * Child env on Windows: cmd.exe and .cmd shims (like npm's vercel.cmd, which
 * starts a bare "node") then also skip the current directory.
 */
export function safeChildEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return process.platform === "win32" ? { ...env, NoDefaultCurrentDirectoryInExePath: "1" } : env;
}

/**
 * Windows looks for a bare program name in the current directory before PATH.
 * Returns the full path to start instead, or null if the program is not on
 * PATH. Names with a path part and other platforms are returned unchanged.
 */
export function resolveForSpawn(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (process.platform !== "win32" || /[\\/]/.test(command)) return command;
  return findExecutable(command, { ...env, PATHEXT: SPAWNABLE });
}

/** The Windows PowerShell of the system, by full path. */
export function powershellPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  return path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
