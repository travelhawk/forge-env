export interface DotenvEntry {
  name: string;
  value: string;
  /** 1-based line where the entry starts. */
  line: number;
}

export interface DotenvError {
  line: number;
  /** Never contains file content. */
  reason: string;
}

export interface DotenvResult {
  entries: DotenvEntry[];
  errors: DotenvError[];
}

const ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

function unescapeDouble(s: string): string {
  return s.replace(/\\([nrt"\\])/g, (_, c: string) =>
    c === "n" ? "\n" : c === "r" ? "\r" : c === "t" ? "\t" : c,
  );
}

/** Index of the closing quote in `s` (which starts after the opening quote), or -1. */
function closingQuote(s: string, quote: string): number {
  for (let i = 0; i < s.length; i++) {
    if (quote === '"' && s[i] === "\\") {
      i++;
      continue;
    }
    if (s[i] === quote) return i;
  }
  return -1;
}

/**
 * Parses dotenv text: comments, `export`, single/double/backtick quotes,
 * `=` inside values, inline `# comments` after unquoted values, and quoted
 * values spanning several lines. Escapes (\n, \t, \", \) only apply inside
 * double quotes. Later duplicates are returned too; callers decide.
 */
export function parseDotenv(text: string): DotenvResult {
  const lines = text.replace(/^\uFEFF/, "").split(/\r?\n/);
  const entries: DotenvEntry[] = [];
  const errors: DotenvError[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const m = ASSIGNMENT.exec(line);
    if (!m) {
      errors.push({ line: i + 1, reason: "not a KEY=VALUE line" });
      continue;
    }
    const name = m[1] as string;
    const rest = (m[2] as string).trimStart();
    const quote = rest[0];
    if (quote === '"' || quote === "'" || quote === "`") {
      const start = i;
      let body = rest.slice(1);
      let end = closingQuote(body, quote);
      while (end === -1 && i + 1 < lines.length) {
        i++;
        body += "\n" + (lines[i] ?? "");
        end = closingQuote(body, quote);
      }
      if (end === -1) {
        errors.push({ line: start + 1, reason: "quote is never closed" });
        break;
      }
      const after = body.slice(end + 1).trim();
      if (after !== "" && !after.startsWith("#")) {
        errors.push({ line: i + 1, reason: "unexpected text after closing quote" });
        continue;
      }
      const raw = body.slice(0, end);
      entries.push({ name, value: quote === '"' ? unescapeDouble(raw) : raw, line: start + 1 });
    } else {
      const value = rest.replace(/(^|\s+)#.*$/, "").trimEnd();
      entries.push({ name, value, line: i + 1 });
    }
  }
  return { entries, errors };
}
