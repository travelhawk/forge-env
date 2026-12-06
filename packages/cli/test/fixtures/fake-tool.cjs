// Stands in for gh/vercel in sync tests. Appends {tool, args, stdin} as one
// JSON line to FAKE_TOOL_LOG; fails when FAKE_TOOL_FAIL names an argument;
// answers after FAKE_TOOL_DELAY_MS.
const fs = require("node:fs");
const [tool, ...args] = process.argv.slice(2);
const chunks = [];
process.stdin.on("data", (c) => chunks.push(c));
process.stdin.on("end", () => {
  const stdin = Buffer.concat(chunks).toString("utf8");
  fs.appendFileSync(process.env.FAKE_TOOL_LOG, JSON.stringify({ tool, args, stdin }) + "\n");
  if (process.env.FAKE_TOOL_FAIL && args.includes(process.env.FAKE_TOOL_FAIL)) {
    process.stderr.write(`${tool}: failed to set ${process.env.FAKE_TOOL_FAIL}\n`);
    process.exit(1);
  }
  setTimeout(() => process.stdout.write(`${tool}: ok\n`), Number(process.env.FAKE_TOOL_DELAY_MS ?? 0));
});
