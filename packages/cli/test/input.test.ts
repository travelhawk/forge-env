import { EventEmitter } from "node:events";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readHidden, readStdin } from "../src/core/input.js";

afterEach(() => vi.restoreAllMocks());

function fakeTty() {
  const s = new EventEmitter() as EventEmitter & Record<string, unknown>;
  const raw: boolean[] = [];
  Object.assign(s, {
    isTTY: true,
    setRawMode: (v: boolean) => raw.push(v),
    resume: () => {},
    pause: () => {},
  });
  return {
    stream: s as unknown as NodeJS.ReadStream,
    raw,
    emit: (d: string) => s.emit("data", Buffer.from(d)),
    emitBytes: (b: Buffer) => s.emit("data", b),
  };
}

describe("readStdin", () => {
  it("reads all piped input", async () => {
    const stream = Readable.from([Buffer.from("ab"), Buffer.from("c\n")]) as unknown as NodeJS.ReadStream;
    expect(await readStdin(stream)).toBe("abc\n");
  });

  it("refuses a terminal, where typing would echo the value", async () => {
    const tty = fakeTty();
    await expect(readStdin(tty.stream)).rejects.toThrow(/piped input.*--prompt/);
  });
});

describe("readHidden", () => {
  it("fails clearly without a TTY", async () => {
    const stream = Readable.from([]) as unknown as NodeJS.ReadStream;
    await expect(readHidden("Value: ", stream)).rejects.toThrow(/interactive terminal/);
  });

  it("reads without echoing, handles backspace and restores the terminal", async () => {
    let echoed = "";
    vi.spyOn(process.stderr, "write").mockImplementation((c: string | Uint8Array) => {
      echoed += c.toString();
      return true;
    });
    const tty = fakeTty();
    const p = readHidden("Value: ", tty.stream);
    tty.emit("hunter");
    tty.emit("3\u007f2\r");
    expect(await p).toBe("hunter2");
    expect(echoed).toBe("Value: \n");
    expect(tty.raw).toEqual([true, false]);
  });

  it("keeps a multi-byte character that arrives split across chunks", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const tty = fakeTty();
    const p = readHidden("Value: ", tty.stream);
    const bytes = Buffer.from("grüner\r", "utf8");
    const cut = bytes.indexOf(0xc3) + 1;
    tty.emitBytes(bytes.subarray(0, cut));
    tty.emitBytes(bytes.subarray(cut));
    expect(await p).toBe("grüner");
  });

  it("cancels on Ctrl+C", async () => {
    vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    const tty = fakeTty();
    const p = readHidden("Value: ", tty.stream);
    tty.emit("abc\u0003");
    await expect(p).rejects.toThrow(/Cancelled/);
  });
});
