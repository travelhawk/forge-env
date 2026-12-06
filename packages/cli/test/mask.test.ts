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
