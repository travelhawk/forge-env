import { Transform } from "node:stream";

/** Values shorter than this are not masked; run names them instead (FR-11). */
export const MIN_MASK_LENGTH = 6;
/** How long a possible secret prefix is held back before it is shown anyway. */
const IDLE_FLUSH_MS = 200;

export interface MaskSecret {
  name: string;
  value: string;
}

/**
 * Masking works on latin1 strings, which map one char to one byte, so child
 * output passes through byte for byte and UTF-8 split across chunks is safe.
 */
interface Pattern {
  text: string;
  replacement: string;
}

export interface Patterns {
  /** By first char, longest first. */
  byFirst: Map<string, Pattern[]>;
  maxLength: number;
}

function variants(value: string): string[] {
  const bytes = Buffer.from(value, "utf8");
  const b64 = bytes.toString("base64");
  const url = encodeURIComponent(value);
  const hex = bytes.toString("hex");
  return [
    bytes.toString("latin1"),
    b64,
    b64.replace(/=+$/, ""),
    bytes.toString("base64url"),
    hex,
    hex.toUpperCase(),
    url,
    url.replace(/%[0-9A-F]{2}/g, (s) => s.toLowerCase()),
  ];
}

export function buildPatterns(secrets: MaskSecret[]): { patterns: Patterns; tooShort: string[] } {
  const tooShort: string[] = [];
  const all = new Map<string, Pattern>();
  for (const s of secrets) {
    if (s.value === "") continue;
    if (s.value.length < MIN_MASK_LENGTH) {
      tooShort.push(s.name);
      continue;
    }
    for (const text of variants(s.value)) {
      if (!all.has(text)) all.set(text, { text, replacement: `[REDACTED:${s.name}]` });
    }
  }
  const byFirst = new Map<string, Pattern[]>();
  let maxLength = 0;
  for (const p of [...all.values()].sort((a, b) => b.text.length - a.text.length)) {
    const first = p.text[0] as string;
    const list = byFirst.get(first) ?? [];
    list.push(p);
    byFirst.set(first, list);
    maxLength = Math.max(maxLength, p.text.length);
  }
  return { patterns: { byFirst, maxLength }, tooShort: tooShort.sort() };
}

/**
 * Masks one output stream. Text that could be the start of a secret is held
 * back until the next chunk shows whether it is one; everything else is
 * emitted at once, so prompts stay visible.
 */
export class StreamMasker {
  /** Recently emitted raw text, to catch a value that continues after an idle flush. */
  private history = "";
  private held = "";

  constructor(private readonly p: Patterns) {}

  get pending(): boolean {
    return this.held !== "";
  }

  write(chunk: string): string {
    return this.process(chunk, false);
  }

  /** Emits everything held back (idle or end of stream). */
  flush(): string {
    return this.process("", true);
  }

  private matchAt(text: string, i: number): Pattern | undefined {
    return this.p.byFirst.get(text[i] as string)?.find((p) => text.startsWith(p.text, i));
  }

  private isPartial(suffix: string): boolean {
    return !!this.p.byFirst.get(suffix[0] as string)?.some((p) => p.text.length > suffix.length && p.text.startsWith(suffix));
  }

  private process(chunk: string, final: boolean): string {
    const emitted = this.history.length;
    const work = this.history + this.held + chunk;
    let out = "";
    let cursor = emitted;
    for (let i = 0; i < work.length; ) {
      const m = this.matchAt(work, i);
      if (!m) {
        i++;
        continue;
      }
      const end = i + m.text.length;
      // Matches that end in history were masked when they were emitted.
      if (end > emitted) {
        out += work.slice(cursor, Math.max(cursor, i)) + m.replacement;
        cursor = end;
      }
      i = end;
    }
    let holdFrom = work.length;
    if (!final) {
      for (let k = Math.max(cursor, work.length - this.p.maxLength + 1); k < work.length; k++) {
        if (this.isPartial(work.slice(k))) {
          holdFrom = k;
          break;
        }
      }
    }
    out += work.slice(cursor, holdFrom);
    this.held = work.slice(holdFrom);
    this.history = work.slice(Math.max(0, holdFrom - this.p.maxLength + 1), holdFrom);
    return out;
  }
}

/** A byte stream transform that masks secrets, with an idle flush for held text. */
export function maskTransform(patterns: Patterns): Transform {
  const masker = new StreamMasker(patterns);
  let timer: NodeJS.Timeout | undefined;
  const push = (t: Transform, s: string) => {
    if (s !== "") t.push(Buffer.from(s, "latin1"));
  };
  const t: Transform = new Transform({
    transform(chunk: Buffer, _enc, cb) {
      clearTimeout(timer);
      push(t, masker.write(chunk.toString("latin1")));
      if (masker.pending) timer = setTimeout(() => push(t, masker.flush()), IDLE_FLUSH_MS);
      cb();
    },
    flush(cb) {
      clearTimeout(timer);
      push(t, masker.flush());
      cb();
    },
  });
  return t;
}
