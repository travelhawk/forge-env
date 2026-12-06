// Prints env vars in several forms, the way a careless program might.
// Usage: print-env.cjs NAME [raw|base64|hex|url|split|stderr]...
const [name, ...forms] = process.argv.slice(2);
const v = process.env[name] ?? "<unset>";
for (const form of forms) {
  if (form === "raw") console.log(`raw=${v}`);
  if (form === "base64") console.log(`b64=${Buffer.from(v).toString("base64")}`);
  if (form === "hex") console.log(`hex=${Buffer.from(v).toString("hex")}`);
  if (form === "url") console.log(`url=https://x.test/?k=${encodeURIComponent(v)}`);
  if (form === "stderr") console.error(`err=${v}`);
}
if (forms.includes("split")) {
  const half = Math.floor(v.length / 2);
  process.stdout.write(`split=${v.slice(0, half)}`);
  setTimeout(() => process.stdout.write(`${v.slice(half)}\n`), 50);
}
