// Prints a sha256 over NAME=value lines of the given env vars, never the values.
// Usage: hash-env.cjs NAME...
const { createHash } = require("node:crypto");
const lines = process.argv.slice(2).map((n) => `${n}=${process.env[n] ?? "<unset>"}`);
process.stdout.write(createHash("sha256").update(lines.join("\n")).digest("hex") + "\n");
