import { createInterface } from "node:readline/promises";
import { StringDecoder } from "node:string_decoder";
import { CliError } from "./errors.js";

/** Reads all of piped stdin. Refuses a terminal, where typing would echo the value. */
export async function readStdin(stream: NodeJS.ReadStream = process.stdin): Promise<string> {
  if (stream.isTTY) {
    throw new CliError("--stdin expects piped input. Pipe the value in, or use --prompt to type it hidden.");
  }
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString("utf8");
}

/** Hidden terminal input. Nothing is echoed; Ctrl+C cancels. */
export function readHidden(question: string, stream: NodeJS.ReadStream = process.stdin): Promise<string> {
  if (!stream.isTTY || typeof stream.setRawMode !== "function") {
    return Promise.reject(
      new CliError("--prompt needs an interactive terminal. Use --stdin or the clipboard instead."),
    );
  }
  return new Promise((resolve, reject) => {
    let value = "";
    // Multi-byte characters can arrive split across chunks.
    const decoder = new StringDecoder("utf8");
    const done = (err: Error | null) => {
      stream.setRawMode(false);
      stream.pause();
      stream.removeListener("data", onData);
      process.stderr.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (data: Buffer | string) => {
      for (const ch of typeof data === "string" ? data : decoder.write(data)) {
        if (ch === "\r" || ch === "\n" || ch === "\u0004") return done(null);
        if (ch === "\u0003") return done(new CliError("Cancelled. Nothing was stored."));
        if (ch === "\u007f" || ch === "\b") value = [...value].slice(0, -1).join("");
        else value += ch;
      }
    };
    process.stderr.write(question);
    stream.setRawMode(true);
    stream.resume();
    stream.on("data", onData);
  });
}

/** Passphrases and confirmations are typed, never piped (spec UX rules). */
export function assertTty(action: string, stream: Pick<NodeJS.ReadStream, "isTTY"> = process.stdin): void {
  if (!stream.isTTY) {
    throw new CliError(`${action} needs an interactive terminal. Run it directly in a terminal, not from a script or pipe.`);
  }
}

/** One visible line from the terminal, e.g. an answer to a question. */
export async function readLine(question: string, stream: NodeJS.ReadStream = process.stdin): Promise<string> {
  const rl = createInterface({ input: stream, output: process.stderr, terminal: true });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}
