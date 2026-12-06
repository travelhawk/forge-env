import type { ChildProcess } from "node:child_process";
import os from "node:os";
import type { Writable } from "node:stream";
import { finished } from "node:stream/promises";
import spawn from "cross-spawn";
import { CliError } from "./errors.js";
import { EXIT_ERROR } from "./exitcodes.js";
import { maskTransform } from "./mask.js";
import { resolveForSpawn, safeChildEnv } from "./which.js";
import type { Patterns } from "./mask.js";

export interface ChildOptions {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  shell: boolean;
  /** null = no masking: stdout and stderr are inherited. */
  patterns: Patterns | null;
  stdin?: "inherit" | "pipe";
  stdout?: Writable;
  stderr?: Writable;
}

const FORWARDED: NodeJS.Signals[] = ["SIGTERM", "SIGHUP"];

/**
 * Starts the child. Without a shell, cross-spawn passes args unchanged, also
 * to .cmd shims on Windows. Resolves with the child's exit code once all its
 * output is written.
 */
export function runChild(opts: ChildOptions): { child: ChildProcess; exit: Promise<number> } {
  const masked = opts.patterns !== null;
  // Never a program from the current directory (Windows looks there first).
  const env = safeChildEnv(opts.env);
  const command = opts.shell ? opts.command : resolveForSpawn(opts.command, env);
  if (command === null) throw new CliError(`Cannot start "${opts.command}": not found on PATH.`, EXIT_ERROR);
  let child: ChildProcess;
  try {
    child = spawn(command, opts.args, {
      env,
      shell: opts.shell,
      stdio: [opts.stdin ?? "inherit", masked ? "pipe" : "inherit", masked ? "pipe" : "inherit"],
    });
  } catch (e) {
    // Node's message for an invalid env quotes the value.
    throw new CliError(`Cannot start "${opts.command}" (${(e as NodeJS.ErrnoException).code ?? "error"}).`, EXIT_ERROR);
  }
  const drained: Promise<void>[] = [];
  if (opts.patterns) {
    const pairs: Array<[NodeJS.ReadableStream | null, Writable]> = [
      [child.stdout, opts.stdout ?? process.stdout],
      [child.stderr, opts.stderr ?? process.stderr],
    ];
    for (const [from, to] of pairs) {
      if (!from) continue;
      const t = maskTransform(opts.patterns);
      from.pipe(t).pipe(to, { end: false });
      const done = finished(t);
      done.catch(() => {});
      drained.push(done);
    }
  }

  // Ctrl+C reaches the child from the terminal; stay alive to pass on its exit code.
  const onSigint = () => {};
  const forward = (signal: NodeJS.Signals) => child.kill(signal);
  process.on("SIGINT", onSigint);
  for (const s of FORWARDED) process.on(s, forward);
  const cleanup = () => {
    process.off("SIGINT", onSigint);
    for (const s of FORWARDED) process.off(s, forward);
  };

  const exit = new Promise<number>((resolve, reject) => {
    child.on("error", (e: NodeJS.ErrnoException) => {
      cleanup();
      reject(new CliError(`Cannot start "${opts.command}" (${e.code ?? "error"}).`, EXIT_ERROR));
    });
    child.on("close", (code, signal) => {
      cleanup();
      const exitCode = code ?? 128 + (signal ? (os.constants.signals[signal] ?? 0) : 0);
      Promise.all(drained).then(
        () => resolve(exitCode),
        () => resolve(exitCode),
      );
    });
  });
  return { child, exit };
}
