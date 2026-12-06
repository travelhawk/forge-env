import { Transform } from "node:stream";

/** Values shorter than this are not masked; run names them instead (FR-11). */
export const MIN_MASK_LENGTH = 6;
/** How long a short possible secret prefix is held back before it is shown anyway. */
const IDLE_FLUSH_MS = 200;
/** Longer prefixes are held until more output or the end of the stream. */
const IDLE_SHOW_MAX = 3;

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

/** Characters a URL encoder leaves as they are, besides A-Z a-z 0-9. */
const URL_SAFE = [
  "-_.!~*'()", // encodeURIComponent
  "-_.~", // RFC 3986, e.g. Python quote_plus, Go QueryEscape
  "-_.~/", // Python quote
  "-_.*", // application/x-www-form-urlencoded, e.g. URLSearchParams
];

function percentEncode(bytes: Buffer, safe: string, plus: boolean): string {
  let s = "";
  for (const b of bytes) {
    const c = String.fromCharCode(b);
    if (/[A-Za-z0-9]/.test(c) || (b < 0x80 && safe.includes(c))) s += c;
    else if (plus && c === " ") s += "+";
    else s += `%${b.toString(16).toUpperCase().padStart(2, "0")}`;
  }
  return s;
}

/**
 * Bytes 0x80-0xFF of the code pages Windows shells use for redirected output:
 * OEM 437 and 850 (cmd, PowerShell) and ANSI 1252.
 */
const CODE_PAGES = [
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ",
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´­±‗¾¶§÷¸°¨·¹³²■ ",
  // CP1252 written out: TextDecoder("windows-1252") falls back to Latin-1 on some Node builds.
  "€�‚ƒ„…†‡ˆ‰Š‹Œ�Ž��‘’“”•–—˜™š›œ�žŸ ¡¢£¤¥¦§¨©ª«¬­®¯°±²³´µ¶·¸¹º»¼½¾¿ÀÁÂÃÄÅÆÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖ×ØÙÚÛÜÝÞßàáâãäåæçèéêëìíîïðñòóôõö÷øùúûüýþÿ",
];

/** A value in a legacy code page, as latin1; characters it lacks become "?". */
function encodeCodePage(value: string, high: string): string {
  let s = "";
  for (const c of value) {
    if (c.charCodeAt(0) < 0x80) s += c;
    else {
      const i = high.indexOf(c);
      s += i < 0 ? "?" : String.fromCharCode(0x80 + i);
    }
  }
  return s;
}

function variants(value: string): string[] {
  const bytes = Buffer.from(value, "utf8");
  const b64 = bytes.toString("base64");
  const hex = bytes.toString("hex");
  const out = [bytes.toString("latin1"), b64, b64.replace(/=+$/, ""), bytes.toString("base64url"), hex, hex.toUpperCase()];
  out.push(Buffer.from(value, "utf16le").toString("latin1"));
  if (/[^\x00-\x7f]/.test(value)) out.push(...CODE_PAGES.map((cp) => encodeCodePage(value, cp)));
  for (const safe of URL_SAFE) {
    for (const plus of [false, true]) {
      const url = percentEncode(bytes, safe, plus);
      out.push(url, url.replace(/%[0-9A-F]{2}/g, (s) => s.toLowerCase()));
    }
  }
  return out;
}

/**
 * Forms of a value to mask. A multi-line value also counts with LF and CRLF
 * line endings (Windows text-mode output), with escaped newlines, and line by
 * line; lines below the minimum length are left out.
 */
function forms(value: string): { whole: string[]; lines: string[] } {
  if (!/[\r\n]/.test(value)) return { whole: variants(value), lines: [] };
  const lf = value.replace(/\r\n/g, "\n");
  const endings = ["\n", "\r\n", "\\n", "\\r\\n"];
  const whole = [value, ...endings.map((e) => lf.replace(/\n/g, e))].flatMap(variants);
  const lines = lf
    .split("\n")
    .map((l) => l.trim())
    .filter((l) => l.length >= MIN_MASK_LENGTH)
    .map((l) => Buffer.from(l, "utf8").toString("latin1"));
  return { whole, lines };
}

export function buildPatterns(secrets: MaskSecret[]): { patterns: Patterns; tooShort: string[] } {
  const tooShort: string[] = [];
  const all = new Map<string, Pattern>();
  const lines: Array<[string, string]> = [];
  for (const s of secrets) {
    if (s.value === "") continue;
    if (s.value.length < MIN_MASK_LENGTH) {
      tooShort.push(s.name);
      continue;
    }
    const f = forms(s.value);
    for (const text of f.whole) {
      if (!all.has(text)) all.set(text, { text, replacement: `[REDACTED:${s.name}]` });
    }
    for (const text of f.lines) lines.push([text, s.name]);
  }
  // A whole value keeps its own label when it equals a line of another value.
  for (const [text, name] of lines) {
    if (!all.has(text)) all.set(text, { text, replacement: `[REDACTED:${name}]` });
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
  /** Length of the partial match being held, including any part already shown. */
  private partial = 0;

  constructor(private readonly p: Patterns) {}

  get pending(): boolean {
    return this.held !== "";
  }

  write(chunk: string): string {
    return this.process(chunk, false);
  }

  /**
   * Called when the stream is idle: shows a short held partial, so a prompt
   * is not stuck, but keeps a longer one, which is most likely a secret.
   */
  idleFlush(): string {
    return this.partial > IDLE_SHOW_MAX ? "" : this.flush();
  }

  /** Emits everything held back (end of stream). */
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
    this.partial = 0;
    if (!final) {
      // A partial match may start in history, after an idle flush showed its start.
      for (let k = Math.max(0, work.length - this.p.maxLength + 1); k < work.length; k++) {
        if (this.isPartial(work.slice(k))) {
          holdFrom = Math.max(k, cursor);
          this.partial = work.length - k;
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
      if (masker.pending) timer = setTimeout(() => push(t, masker.idleFlush()), IDLE_FLUSH_MS);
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
