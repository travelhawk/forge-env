import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runChild } from "../../src/core/child.js";
import { putValue } from "../../src/core/entries.js";
import { buildPatterns } from "../../src/core/mask.js";
import { updateStore } from "../../src/core/store.js";
import { openVault } from "../../src/core/vault.js";
import { expectNoLeak, hasBuiltCli, runCli, spawnCli, startCli, useTempHome, writeProject } from "../helpers.js";
import type { CliResult, TempHome } from "../helpers.js";

const io = vi.hoisted(() => ({ stdin: "" }));
vi.mock("../../src/core/input.js", () => ({
  readStdin: async () => io.stdin,
  readHidden: async () => "",
}));

const FIXTURES = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures");
const fixture = (name: string) => path.join(FIXTURES, name);
const NODE = process.execPath;
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

const VALUES = {
  global: "glob-db-url-1234",
  prod: "prod-db-url-5678",
  api: "api/key+with?odd&chars",
  short: "abc",
  pem: "-----BEGIN TEST KEY-----\nAAAAsecretline1AAAA\nBBBBsecretline2BBBB\n-----END TEST KEY-----",
  pass: "s3cr3t/p@ss!word (x)",
  token: "tok-prompt-98765",
};

let t: TempHome;
let repo: string;
const outputs: CliResult[] = [];

async function cli(args: string[], cwd = repo) {
  const r = await runCli(args, { cwd });
  outputs.push(r);
  return r;
}

async function add(name: string, value: string, ...args: string[]) {
  io.stdin = value;
  expect((await cli(["add", name, "--stdin", ...args])).code).toBe(0);
}

beforeEach(async () => {
  t = useTempHome();
  outputs.length = 0;
  repo = path.join(t.root, "repo");
  writeProject(repo, { project: "shop", required: ["DATABASE_URL", "API_KEY"] });
  await add("DATABASE_URL", VALUES.global, "--global");
  await add("DATABASE_URL", VALUES.prod, "-p", "shop", "--env", "production");
  await add("API_KEY", VALUES.api);
});
afterEach(() => {
  expectNoLeak([VALUES.global, VALUES.prod, VALUES.api], ...outputs);
  t.cleanup();
});

describe("run (FR-10)", () => {
  it("passes args with spaces and & ^ \" unchanged, without a shell", async () => {
    const args = ["a b", "&", "^", '"quoted"', 'x"y', "|", "<>", "%PATH%", "$HOME", ""];
    const direct = await cli(["run", "--", NODE, fixture("echo-argv.cjs"), ...args]);
    expect(direct.code).toBe(0);
    expect(JSON.parse(direct.stdout)).toEqual(args);
    if (process.platform === "win32") {
      // A .cmd shim, like npm's, must work without --shell.
      const shim = await cli(["run", "--", fixture("echo-argv.cmd"), ...args.filter((a) => a !== "%PATH%")]);
      expect(shim.code).toBe(0);
      expect(JSON.parse(shim.stdout)).toEqual(args.filter((a) => a !== "%PATH%"));
    }
  });

  it("runs npm run <script> without --shell, with secrets in the env", async () => {
    fs.writeFileSync(
      path.join(repo, "package.json"),
      JSON.stringify({ name: "shop", private: true, scripts: { show: 'node -e "console.log(process.env.API_KEY)"' } }),
    );
    const r = await cli(["run", "--", "npm", "run", "show", "--silent"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("[REDACTED:API_KEY]");
  });

  it("passes the child's exit code through", async () => {
    expect((await cli(["run", "--", NODE, fixture("exit-code.cjs"), "7"])).code).toBe(7);
    expect((await cli(["run", "--", NODE, fixture("exit-code.cjs"), "0"])).code).toBe(0);
  });

  it("uses a shell only with --shell", async () => {
    const line = ["node", fixture("exit-code.cjs"), "2", "||", "node", fixture("exit-code.cjs"), "6"];
    expect((await cli(["run", "--", ...line])).code).toBe(2);
    expect((await cli(["run", "--shell", "--", ...line])).code).toBe(6);
  });

  it("aborts with exit 3 before starting when required keys are missing, listing all", async () => {
    writeProject(repo, { project: "shop", required: ["DATABASE_URL", "STRIPE_KEY", "SENTRY_DSN"] });
    const marker = path.join(t.root, "started");
    const start = ["run", "--", NODE, "-e", `require("fs").writeFileSync(${JSON.stringify(marker)}, "")`];
    const r = await cli(start);
    expect(r.code).toBe(3);
    expect(r.stderr).toMatch(/SENTRY_DSN, STRIPE_KEY/);
    expect(r.stderr).toMatch(/--allow-missing/);
    expect(fs.existsSync(marker)).toBe(false);

    const allowed = await cli(["run", "--allow-missing", ...start.slice(1)]);
    expect(allowed.code).toBe(0);
    expect(allowed.stderr).toMatch(/Missing required keys.*SENTRY_DSN, STRIPE_KEY/);
    expect(fs.existsSync(marker)).toBe(true);
  });

  it("resolves per environment, from a subfolder (FR-07, FR-09)", async () => {
    const sub = path.join(repo, "src", "deep");
    fs.mkdirSync(sub, { recursive: true });
    const hash = [NODE, "-e", 'console.log(require("crypto").createHash("sha256").update(process.env.DATABASE_URL).digest("hex"))'];
    const dev = await cli(["run", "--", ...hash], sub);
    expect(dev.stdout.trim()).toBe(sha(VALUES.global));
    const prod = await cli(["run", "--env", "production", "--", ...hash], sub);
    expect(prod.stdout.trim()).toBe(sha(VALUES.prod));
  });

  it("outside a project uses only global values and says so", async () => {
    const r = await cli(["run", "--", NODE, "-e", "console.log(process.env.API_KEY === undefined)"], t.root);
    expect(r.code).toBe(0);
    expect(r.stdout.trim()).toBe("true");
    expect(r.stderr).toMatch(/No \.forge-env\.json found.*global values only/);
  });

  it("NFR-01: a stored value with a NUL byte stops run without printing it", async () => {
    const value = "TOPSECRET\u0000VALUE1234567";
    // Stores from before NUL bytes were rejected can hold such a value.
    await updateStore(async (store) =>
      putValue(store, await openVault(store, { allowCreate: false }), { name: "NULKEY", scope: "global", env: null, value }),
    );
    const r = await cli(["run", "--", NODE, "-e", "1"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/NUL byte.*NULKEY/);
    expectNoLeak(["TOPSECRET", "VALUE1234567"], r);

    // Node's own error for such an env quotes the value; runChild must not pass it on.
    let message = "";
    try {
      runChild({ command: NODE, args: ["-e", "1"], env: { X: value }, shell: false, patterns: null });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/^Cannot start ".*" \(ERR_INVALID_ARG_VALUE\)\.$/);
    expect(message).not.toContain("TOPSECRET");
  });

  it("reports a command that cannot be started", async () => {
    const r = await cli(["run", "--", "forge-env-no-such-command-xyz"]);
    expect(r.code).toBe(1);
    expect(r.stderr).toMatch(/Cannot start "forge-env-no-such-command-xyz"/);
  });
});

describe("run masking (FR-11)", () => {
  it("shows [REDACTED:X] for console.log(process.env.X)", async () => {
    const r = await cli(["run", "--", NODE, "-e", "console.log(process.env.API_KEY)"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("[REDACTED:API_KEY]\n");
  });

  it("masks raw, base64, hex and URL-encoded values on stdout and stderr, and split writes", async () => {
    const r = await cli(["run", "--", NODE, fixture("print-env.cjs"), "API_KEY", "raw", "base64", "hex", "url", "stderr", "split"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toContain("raw=[REDACTED:API_KEY]\n");
    expect(r.stdout).toContain("b64=[REDACTED:API_KEY]\n");
    expect(r.stdout).toContain("hex=[REDACTED:API_KEY]\n");
    expect(r.stdout).toContain("url=https://x.test/?k=[REDACTED:API_KEY]\n");
    expect(r.stdout).toContain("split=[REDACTED:API_KEY]\n");
    expect(r.stderr).toContain("err=[REDACTED:API_KEY]\n");
    for (const form of [Buffer.from(VALUES.api).toString("base64"), Buffer.from(VALUES.api).toString("hex"), encodeURIComponent(VALUES.api)]) {
      expect(r.stdout).not.toContain(form);
    }
  });

  it("masks a value written in two parts with a long pause between them", async () => {
    const script = "const v=process.env.API_KEY;process.stdout.write('x='+v.slice(0,12));setTimeout(()=>process.stdout.write(v.slice(12)+'\\n'),600)";
    const r = await cli(["run", "--", NODE, "-e", script]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("x=[REDACTED:API_KEY]\n");
  });

  it("masks a multi-line value written with CRLF line endings", async () => {
    await add("PEM_KEY", VALUES.pem);
    const script = "process.stdout.write('k='+process.env.PEM_KEY.replace(/\\n/g,'\\r\\n')+'\\r\\n')";
    const r = await cli(["run", "--", NODE, "-e", script]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("k=[REDACTED:PEM_KEY]\r\n");
    expect(r.stdout).not.toContain("secretline");
  });

  it("masks form-encoded and RFC 3986 URL encodings", async () => {
    await add("DB_PASS", VALUES.pass);
    const strict = "encodeURIComponent(v).replace(/[!'()*]/g,c=>'%'+c.charCodeAt(0).toString(16).toUpperCase())";
    const script = [
      "const v=process.env.DB_PASS",
      "console.log('form='+new URLSearchParams({p:v}))",
      `console.log('quote='+${strict}.replace(/%2F/g,'/'))`,
      `console.log('plus='+${strict}.replace(/%20/g,'+'))`,
    ].join(";");
    const r = await cli(["run", "--", NODE, "-e", script]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("form=p=[REDACTED:DB_PASS]\nquote=[REDACTED:DB_PASS]\nplus=[REDACTED:DB_PASS]\n");
  });

  it("labels a mapped key with the name the program reads", async () => {
    writeProject(repo, { project: "shop", required: [], map: { SHOP_TOKEN: "API_KEY" } });
    const r = await cli(["run", "--", NODE, "-e", "console.log(process.env.SHOP_TOKEN)"]);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("[REDACTED:SHOP_TOKEN]\n");
  });

  it("names values too short to mask", async () => {
    await add("PIN", VALUES.short);
    const r = await cli(["run", "--", NODE, fixture("exit-code.cjs"), "0"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/Not masked \(shorter than 6 characters\): PIN/);
  });

  it("--no-mask warns on stderr", async () => {
    const r = await cli(["run", "--no-mask", "--", NODE, fixture("exit-code.cjs"), "0"]);
    expect(r.code).toBe(0);
    expect(r.stderr).toMatch(/Warning: output masking is off/);
  });

  it("a readline prompt runs to completion; the prompt shows before input", async () => {
    let output = "";
    const sink = new Writable({
      write(chunk: Buffer, _enc, cb) {
        output += chunk.toString();
        cb();
      },
    });
    const { patterns } = buildPatterns([{ name: "TOKEN", value: VALUES.api }]);
    const { child, exit } = runChild({
      command: NODE,
      args: [fixture("prompt.cjs")],
      env: { ...process.env, TOKEN: VALUES.api },
      shell: false,
      patterns,
      stdin: "pipe",
      stdout: sink,
      stderr: sink,
    });
    await vi.waitFor(() => expect(output).toBe("Your name? "), { timeout: 5000 });
    child.stdin?.end("Ada\n");
    expect(await exit).toBe(0);
    expect(output).toBe("Your name? Hello Ada, token [REDACTED:TOKEN]\n");
  });
});

// FR-11: these interactive programs must run to the end under the real `run`
// setup (stdin passed through, output piped through the masker): a readline
// prompt and `npm init`.
describe.runIf(hasBuiltCli)("run with interactive programs (FR-11)", () => {
  it("a readline prompt shows before input and runs to completion", async () => {
    await add("TOKEN", VALUES.token);
    const p = startCli(["run", "--", NODE, fixture("prompt.cjs")], { cwd: repo });
    await vi.waitFor(() => expect(p.output.stdout).toBe("Your name? "), { timeout: 10000 });
    p.child.stdin.end("Ada\n");
    const r = await p.done;
    outputs.push(r);
    expect(r.code).toBe(0);
    expect(r.stdout).toBe("Your name? Hello Ada, token [REDACTED:TOKEN]\n");
  });

  it("npm init answers every prompt and writes package.json", async () => {
    const app = path.join(t.root, "app");
    fs.mkdirSync(app);
    const p = startCli(["run", "--", "npm", "init"], { cwd: app });
    await vi.waitFor(() => expect(p.output.stdout).toMatch(/package name: \(app\) $/), { timeout: 15000 });
    // Answer each prompt with Enter once it is shown.
    let answered = 0;
    const timer = setInterval(() => {
      if (/[:)] $/.test(p.output.stdout) && p.output.stdout.length !== answered) {
        answered = p.output.stdout.length;
        p.child.stdin.write("\n");
      }
    }, 50);
    const r = await p.done.finally(() => clearInterval(timer));
    outputs.push(r);
    expect(r.code).toBe(0);
    expect(r.stdout).toMatch(/Is this OK\? \(yes\) \s*$/);
    expect(JSON.parse(fs.readFileSync(path.join(app, "package.json"), "utf8")).name).toBe("app");
  }, 30000);
});

// NFR-01: Node's debug output (spawn options, stream chunks) would show values
// on forge-env's own stderr, past the masking.
describe.runIf(hasBuiltCli)("NODE_DEBUG (NFR-01)", () => {
  it("refuses to start, so no value reaches Node's debug output", async () => {
    const fresh = "fresh-secret-4242";
    const hex = (v: string) => [...Buffer.from(v)].map((b) => b.toString(16).padStart(2, "0")).join(" ");
    for (const debug of ["child_process", "stream", "*"]) {
      vi.stubEnv("NODE_DEBUG", debug);
      const r = await spawnCli(["run", "--", NODE, "-e", "console.log(process.env.API_KEY)"], { cwd: repo });
      const a = await spawnCli(["add", "NEW_KEY", "--stdin"], { cwd: repo, input: fresh });
      outputs.push(r, a);
      for (const x of [r, a]) {
        expect(x.code).toBe(1);
        expect(x.stderr).toMatch(/NODE_DEBUG is set/);
        expect(x.stdout).toBe("");
        for (const v of [VALUES.api, VALUES.global, fresh]) expect(x.stderr).not.toContain(hex(v));
      }
      expectNoLeak([fresh], r, a);
    }
  }, 30000);
});

describe.runIf(process.platform === "win32")("run masking in Windows shells (FR-11)", () => {
  it("masks a value with umlauts that PowerShell and cmd print in the console code page", async () => {
    const value = "Grüner-Pass-2026";
    await add("PW_TEST", value, "--global");
    const ps = await cli(["run", "--", "powershell.exe", "-NoProfile", "-Command", "Write-Output $env:PW_TEST"]);
    const cmd = await cli(["run", "--shell", "--", "echo %PW_TEST%"]);
    for (const r of [ps, cmd]) {
      expect(r.code).toBe(0);
      expect(r.stdout.trim()).toBe("[REDACTED:PW_TEST]");
    }
    expectNoLeak([value, "ner-Pass-2026"], ps, cmd);
  }, 30000);
});
