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
    const done = (err: Error | null) => {
      stream.setRawMode(false);
      stream.pause();
      stream.removeListener("data", onData);
      process.stderr.write("\n");
      if (err) reject(err);
      else resolve(value);
    };
    const onData = (data: Buffer | string) => {
      for (const ch of data.toString("utf8")) {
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
