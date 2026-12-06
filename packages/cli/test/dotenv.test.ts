import { describe, expect, it } from "vitest";
import { parseDotenv } from "../src/core/dotenv.js";

function values(text: string): Record<string, string> {
  const r = parseDotenv(text);
  expect(r.errors).toEqual([]);
  return Object.fromEntries(r.entries.map((e) => [e.name, e.value]));
}

describe("parseDotenv", () => {
  it("handles comments, export, spacing, = in values and inline comments", () => {
    const text = [
      "# comment",
      "",
      "export API_KEY=abc123",
      "  SPACED = value with spaces  ",
      "DB_URL=postgres://u:p@h/db?a=b&c=d",
      "WITH_HASH=pa#ss",
      "INLINE=value # trailing comment",
      "EMPTY=",
    ].join("\n");
    expect(values(text)).toEqual({
      API_KEY: "abc123",
      SPACED: "value with spaces",
      DB_URL: "postgres://u:p@h/db?a=b&c=d",
      WITH_HASH: "pa#ss",
      INLINE: "value",
      EMPTY: "",
    });
  });

  it("handles single, double and backtick quotes, escapes only in double quotes", () => {
    const text = [
      `D="a \\"quoted\\" # not a comment\\nnext"`,
      `S='raw \\n kept # too'`,
      "B=`back = tick`",
      `Q="x" # comment after quote`,
    ].join("\n");
    expect(values(text)).toEqual({
      D: 'a "quoted" # not a comment\nnext',
      S: "raw \\n kept # too",
      B: "back = tick",
      Q: "x",
    });
  });

  it("reads quoted values spanning several lines, with CRLF and a BOM", () => {
    const text =
      "﻿KEY=\"-----BEGIN KEY-----\r\nline2\r\n-----END KEY-----\"\r\nAFTER=1\r\nS='a\r\nb'\r\n";
    const r = parseDotenv(text);
    expect(r.errors).toEqual([]);
    expect(r.entries).toEqual([
      { name: "KEY", value: "-----BEGIN KEY-----\nline2\n-----END KEY-----", line: 1 },
      { name: "AFTER", value: "1", line: 4 },
      { name: "S", value: "a\nb", line: 5 },
    ]);
  });

  it("reports bad lines by number only, never with their content", () => {
    const r = parseDotenv(["GOOD=1", "this is sup3rsecret", "1BAD=x", 'TAIL="v" junk', 'OPEN="sup3rsecret'].join("\n"));
    expect(r.entries.map((e) => e.name)).toEqual(["GOOD"]);
    expect(r.errors.map((e) => e.line)).toEqual([2, 3, 4, 5]);
    expect(JSON.stringify(r.errors)).not.toContain("sup3rsecret");
    expect(r.errors[3]!.reason).toMatch(/never closed/);
  });

  it("keeps duplicates in order so callers can let the last one win", () => {
    const r = parseDotenv("A=1\nA=2");
    expect(r.entries.map((e) => e.value)).toEqual(["1", "2"]);
  });
});
