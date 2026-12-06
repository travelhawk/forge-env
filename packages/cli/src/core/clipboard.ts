import { spawnSync } from "node:child_process";
import { CliError } from "./errors.js";
import { powershellPath } from "./which.js";
import { warn } from "./output.js";

export interface RunResult {
  status: number | null;
  stdout: string;
  /** Set when the program could not be started (e.g. ENOENT). */
  error?: NodeJS.ErrnoException;
}

export type Runner = (cmd: string, args: string[], opts: { input?: string; capture: boolean }) => RunResult;

export interface ClipboardDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  run: Runner;
  warn: (line: string) => void;
}

const defaultRun: Runner = (cmd, args, opts) => {
  // Never a powershell.exe from the current directory.
  const r = spawnSync(cmd === "powershell.exe" ? powershellPath() : cmd, args, {
    input: opts.input ?? "",
    encoding: "utf8",
    windowsHide: true,
    timeout: 15000,
    maxBuffer: 16 * 1024 * 1024,
    // Clipboard tools that fork (xclip) must not hold our pipes open.
    stdio: ["pipe", opts.capture ? "pipe" : "ignore", "ignore"],
  });
  return { status: r.status, stdout: r.stdout ?? "", error: r.error as NodeJS.ErrnoException | undefined };
};

export class ClipboardUnavailableError extends CliError {
  constructor(detail: string) {
    super(`${detail} Use --stdin (pipe the value in) or --prompt (type it hidden) instead.`);
  }
}

// Reads and clears in one call; the value travels base64-encoded so no
// console code page can alter it. Then removes every copy of exactly this
// value from the Windows clipboard history (never the whole history) and
// reports HIST:deleted|notfound|off|fail on a second line.
const HISTORY_STEPS = [
  "Add-Type -AssemblyName System.Runtime.WindowsRuntime",
  "$cb = [Windows.ApplicationModel.DataTransfer.Clipboard, Windows.ApplicationModel.DataTransfer, ContentType = WindowsRuntime]",
  "if (-not $cb::IsHistoryEnabled()) { $h = 'off'; return }",
  "$asTask = [System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.IsGenericMethod -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' } | Select-Object -First 1",
  "$r = $asTask.MakeGenericMethod([Windows.ApplicationModel.DataTransfer.ClipboardHistoryItemsResult]).Invoke($null, @($cb::GetHistoryItemsAsync())).GetAwaiter().GetResult()",
  "if ($r.Status -ne 'Success') { return }",
  "$n = 0",
  "foreach ($i in @($r.Items)) { if ($i.Content.Contains('Text')) { $t = $asTask.MakeGenericMethod([string]).Invoke($null, @($i.Content.GetTextAsync())).GetAwaiter().GetResult(); if ($t -ceq $v) { if (-not $cb::DeleteItemFromHistory($i)) { return }; $n++ } } }",
  "$h = if ($n -gt 0) { 'deleted' } else { 'notfound' }",
];

// Reads and clears in one call; the value travels base64-encoded so no
// console code page can alter it. Then removes every copy of exactly this
// value from the Windows clipboard history (never the whole history) and
// reports HIST:deleted|notfound|off|fail on a second line.
const WINDOWS_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$v = Get-Clipboard -Raw",
  "if ([string]::IsNullOrEmpty($v)) { exit 0 }",
  "Add-Type -AssemblyName System.Windows.Forms",
  "[System.Windows.Forms.Clipboard]::Clear()",
  "[Console]::Out.WriteLine([Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($v)))",
  "$h = 'fail'",
  `try { . { ${HISTORY_STEPS.join("; ")} } } catch { $h = 'fail' }`,
  "[Console]::Out.WriteLine('HIST:' + $h)",
].join("; ");

function readWindows(deps: ClipboardDeps): string {
  const r = deps.run(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-Command", WINDOWS_SCRIPT],
    { capture: true },
  );
  if (r.error) throw new ClipboardUnavailableError("Cannot start PowerShell to read the clipboard.");
  if (r.status !== 0) throw new ClipboardUnavailableError("Reading or clearing the clipboard failed. Nothing was stored.");
  const [b64 = "", history] = r.stdout.trim().split(/\r?\n/);
  if (b64 === "") return "";
  if (history !== "HIST:deleted" && history !== "HIST:notfound" && history !== "HIST:off") {
    deps.warn(
      "Warning: the value could not be removed from the Windows clipboard history. Remove it there manually (Win+V).",
    );
  }
  return Buffer.from(b64, "base64").toString("utf8");
}

function readMac(deps: ClipboardDeps): string {
  const r = deps.run("pbpaste", [], { capture: true });
  if (r.error) throw new ClipboardUnavailableError("pbpaste is not available.");
  if (r.status !== 0) throw new CliError("Reading the clipboard failed (pbpaste).");
  if (r.stdout !== "") clearOrFail(deps.run("pbcopy", [], { input: "", capture: false }));
  return r.stdout;
}

interface LinuxTool {
  read: [string, string[]];
  clear: [string, string[]];
}

function linuxTools(env: NodeJS.ProcessEnv): LinuxTool[] {
  const tools: LinuxTool[] = [];
  if (env.WAYLAND_DISPLAY) {
    tools.push({ read: ["wl-paste", ["--no-newline"]], clear: ["wl-copy", ["--clear"]] });
  }
  if (env.DISPLAY) {
    tools.push(
      {
        read: ["xclip", ["-selection", "clipboard", "-o"]],
        clear: ["xclip", ["-selection", "clipboard", "-i", "/dev/null"]],
      },
      { read: ["xsel", ["--clipboard", "--output"]], clear: ["xsel", ["--clipboard", "--clear"]] },
    );
  }
  return tools;
}

function readLinux(deps: ClipboardDeps): string {
  const tools = linuxTools(deps.env);
  if (tools.length === 0) throw new ClipboardUnavailableError("No clipboard available (no graphical session).");
  for (const tool of tools) {
    const r = deps.run(tool.read[0], tool.read[1], { capture: true });
    if (r.error) continue;
    // wl-paste and xclip exit non-zero when the clipboard holds no text.
    if (r.status !== 0 || r.stdout === "") return "";
    clearOrFail(deps.run(tool.clear[0], tool.clear[1], { capture: false }));
    return r.stdout;
  }
  throw new ClipboardUnavailableError("No clipboard tool found (install wl-clipboard, xclip or xsel).");
}

function clearOrFail(r: RunResult): void {
  if (r.error || r.status !== 0) {
    throw new CliError("The clipboard could not be cleared. Nothing was stored; clear it manually.");
  }
}

/**
 * Returns the clipboard text and clears the clipboard. Returns "" when the
 * clipboard holds no text. Throws ClipboardUnavailableError when there is no
 * clipboard to read.
 */
export function readAndClearClipboard(deps: Partial<ClipboardDeps> = {}): string {
  const d: ClipboardDeps = { platform: process.platform, env: process.env, run: defaultRun, warn, ...deps };
  if (d.platform === "win32") return readWindows(d);
  if (d.platform === "darwin") return readMac(d);
  return readLinux(d);
}
