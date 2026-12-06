import { describe, expect, it } from "vitest";
import { buildPatterns, MIN_MASK_LENGTH, StreamMasker } from "../src/core/mask.js";

const SECRET = "s3cr3t-Välue/+?&=";

function maskAll(chunks: string[], secrets = [{ name: "TOKEN", value: SECRET }]): string {
  const m = new StreamMasker(buildPatterns(secrets).patterns);
  // The masker works on latin1 strings that carry the raw bytes.
  const bytes = (s: string) => Buffer.from(s, "utf8").toString("latin1");
  let out = "";
  for (const c of chunks) out += m.write(bytes(c));
  out += m.flush();
  return Buffer.from(out, "latin1").toString("utf8");
}

describe("output masking (FR-11)", () => {
  it("replaces the raw value and its base64, hex and URL-encoded forms", () => {
    const buf = Buffer.from(SECRET, "utf8");
    const forms = [
      SECRET,
      buf.toString("base64"),
      buf.toString("base64").replace(/=+$/, ""),
      buf.toString("base64url"),
      buf.toString("hex"),
      buf.toString("hex").toUpperCase(),
      encodeURIComponent(SECRET),
    ];
    for (const form of forms) {
      expect(maskAll([`a ${form} b\n`])).toBe("a [REDACTED:TOKEN] b\n");
    }
  });

  it("masks a non-ASCII value in the Windows console code pages and UTF-16LE", () => {
    const value = "Grüner-Pass-€2026";
    const m = new StreamMasker(buildPatterns([{ name: "PW", value }]).patterns);
    const raw = (bytes: number[]) => Buffer.from(bytes).toString("latin1");
    const ascii = (s: string) => [...Buffer.from(s, "latin1")];
    // ü is 0x81 in CP437/850 and 0xFC in CP1252; € is 0x80 in CP1252, "?" in the OEM pages.
    const encoded = [
      raw([...ascii("Gr"), 0x81, ...ascii("ner-Pass-?2026")]),
      raw([...ascii("Gr"), 0xfc, ...ascii("ner-Pass-"), 0x80, ...ascii("2026")]),
      Buffer.from(value, "utf16le").toString("latin1"),
    ];
    for (const form of encoded) expect(m.write(`a ${form} b\n`) + m.flush()).toBe("a [REDACTED:PW] b\n");
  });

  it("masks a value split across chunks at every position, in bytes", () => {
    const text = `before ${SECRET} after`;
    const raw = Buffer.from(text, "utf8");
    for (let cut = 1; cut < raw.length; cut++) {
      const m = new StreamMasker(buildPatterns([{ name: "TOKEN", value: SECRET }]).patterns);
      const out = m.write(raw.subarray(0, cut).toString("latin1")) + m.write(raw.subarray(cut).toString("latin1")) + m.flush();
      expect(Buffer.from(out, "latin1").toString("utf8")).toBe("before [REDACTED:TOKEN] after");
    }
  });

  it("emits text right away unless it may be the start of a secret", () => {
    const m = new StreamMasker(buildPatterns([{ name: "TOKEN", value: "abcdefgh" }]).patterns);
    expect(m.write("Your name? ")).toBe("Your name? ");
    expect(m.write("x abc")).toBe("x ");
    expect(m.pending).toBe(true);
    expect(m.write("dxyz")).toBe("abcdxyz");
    expect(m.pending).toBe(false);
  });

  it("after an idle flush of a held prefix, still redacts the rest of the value", () => {
    const m = new StreamMasker(buildPatterns([{ name: "TOKEN", value: "abcdefgh" }]).patterns);
    expect(m.write("key: abc")).toBe("key: ");
    expect(m.flush()).toBe("abc");
    expect(m.write("defgh done")).toBe("[REDACTED:TOKEN] done");
  });

  it("keeps holding a long prefix through idle time, so a slowly streamed value stays masked", () => {
    const value = "sk-test-VALUE-0123456789";
    const m = new StreamMasker(buildPatterns([{ name: "API_KEY", value }]).patterns);
    let out = m.write("reply: ");
    for (let i = 0; i < value.length; i += 4) {
      out += m.write(value.slice(i, i + 4));
      // The idle timer may fire between any two tokens.
      out += m.idleFlush();
    }
    out += m.write("\n") + m.flush();
    expect(out).toBe("reply: [REDACTED:API_KEY]\n");
  });

  it("an idle flush shows a short partial, but a value continuing from it is held again", () => {
    const m = new StreamMasker(buildPatterns([{ name: "TOKEN", value: "abcdefghij" }]).patterns);
    expect(m.write("Name? ab")).toBe("Name? ");
    expect(m.idleFlush()).toBe("ab");
    expect(m.write("cd")).toBe("");
    expect(m.idleFlush()).toBe("");
    expect(m.write("efghij!")).toBe("[REDACTED:TOKEN]!");
  });

  it("masks multi-line values with LF or CRLF line endings, escaped, and line by line", () => {
    const pem = "-----BEGIN TEST KEY-----\nAAAAsecretline1AAAA\nBBBBsecretline2BBBB\n-----END TEST KEY-----";
    const crlf = pem.replace(/\n/g, "\r\n");
    const secrets = [{ name: "PEM_KEY", value: pem }];
    for (const form of [pem, crlf, pem.replace(/\n/g, "\\n"), Buffer.from(crlf).toString("base64")]) {
      expect(maskAll([`k=${form}\n`], secrets)).toBe("k=[REDACTED:PEM_KEY]\n");
    }
    expect(maskAll(["line: BBBBsecretline2BBBB\n"], secrets)).toBe("line: [REDACTED:PEM_KEY]\n");
    // A value stored with CRLF is also found with LF.
    expect(maskAll([`k=${pem}\n`], [{ name: "PEM_KEY", value: crlf }])).toBe("k=[REDACTED:PEM_KEY]\n");
  });

  it("masks form-encoded and RFC 3986 URL encodings", () => {
    const value = "s3cr3t/p@ss!word (x)*~";
    const strict = (v: string) => encodeURIComponent(v).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
    const forms = [
      new URLSearchParams({ p: value }).toString().slice(2),
      strict(value).replace(/%2F/g, "/"),
      strict(value).replace(/%20/g, "+"),
      strict(value).replace(/%[0-9A-F]{2}/g, (s) => s.toLowerCase()),
    ];
    for (const form of forms) {
      expect(maskAll([`a ${form} b\n`], [{ name: "DB_PASS", value }])).toBe("a [REDACTED:DB_PASS] b\n");
    }
  });

  it("prefers the longest value and skips values below the minimum length", () => {
    const short = "x".repeat(MIN_MASK_LENGTH - 1);
    const { patterns, tooShort } = buildPatterns([
      { name: "A", value: "longvalue" },
      { name: "B", value: "longvalue-extended" },
      { name: "PORT", value: short },
      { name: "EMPTY", value: "" },
    ]);
    expect(tooShort).toEqual(["PORT"]);
    const m = new StreamMasker(patterns);
    expect(m.write(`longvalue-extended longvalue ${short}`) + m.flush()).toBe(
      `[REDACTED:B] [REDACTED:A] ${short}`,
    );
  });
});
