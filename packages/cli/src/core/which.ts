import fs from "node:fs";
import path from "node:path";

/**
 * Finds an executable on PATH without running it. Returns its full path or
 * null. Never searches the current directory: relative PATH entries are
 * skipped, so a file planted in a project cannot take the place of a tool.
 */
export function findExecutable(name: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = (env.PATH ?? env.Path ?? "").split(path.delimiter).filter((d) => d !== "" && path.isAbsolute(d));
  let exts = [""];
  if (process.platform === "win32") {
    const pathext = (env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean);
    const hasExt = pathext.some((e) => name.toLowerCase().endsWith(e.toLowerCase()));
    exts = hasExt ? [""] : pathext;
  }
  for (const dir of dirs) {
    for (const ext of exts) {
      const file = path.join(dir, name + ext);
      try {
        if (!fs.statSync(file).isFile()) continue;
        if (process.platform !== "win32") fs.accessSync(file, fs.constants.X_OK);
        return file;
      } catch {
        /* not here */
      }
    }
  }
  return null;
}

/**
 * Windows looks for a bare program name in the current directory before PATH.
 * Returns the full path to start instead, or null if the program is not on
 * PATH. Names with a path part and other platforms are returned unchanged.
 */
export function resolveForSpawn(command: string, env: NodeJS.ProcessEnv = process.env): string | null {
  if (process.platform !== "win32" || /[\\/]/.test(command)) return command;
  return findExecutable(command, env);
}

/** The Windows PowerShell of the system, by full path. */
export function powershellPath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? "C:\\Windows";
  return path.win32.join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}
