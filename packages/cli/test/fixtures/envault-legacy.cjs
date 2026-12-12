#!/usr/bin/env node
// Test fixture: unchanged copy of the legacy envault CLI (German original), used by migrate.test.ts.
// envault — lokaler Secrets-Backlog für KI-gestützte Entwicklung (Windows).
// Designprinzip: Es existiert KEIN Befehl, der einen Klartext-Wert ausgibt.
// Werte gehen rein über Clipboard/stdin und raus nur als Env-Injection in
// Kindprozesse oder per stdin-Pipe an gh/vercel.
// Verschlüsselung: Windows DPAPI (CurrentUser) — kein Keyfile, kein Passwort.

"use strict";
const { spawnSync } = require("child_process");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const STORE_DIR = path.join(os.homedir(), ".envault");
const STORE = path.join(STORE_DIR, "store.json");

function loadStore() {
  try {
    return JSON.parse(fs.readFileSync(STORE, "utf8"));
  } catch {
    return { version: 1, secrets: [] };
  }
}
function saveStore(s) {
  fs.mkdirSync(STORE_DIR, { recursive: true });
  fs.writeFileSync(STORE, JSON.stringify(s, null, 2));
}

function ps(script, input) {
  const r = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { input: input ?? "", encoding: "utf8", windowsHide: true }
  );
  if (r.status !== 0) {
    throw new Error((r.stderr || "").trim() || `powershell exit ${r.status}`);
  }
  return r.stdout;
}

const PROTECT = `
Add-Type -AssemblyName System.Security
$b64 = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($b64)
$enc = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($enc)`;

const UNPROTECT = `
Add-Type -AssemblyName System.Security
$b64 = [Console]::In.ReadToEnd().Trim()
$bytes = [Convert]::FromBase64String($b64)
$dec = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
[Convert]::ToBase64String($dec)`;

// Liest den Wert direkt in PowerShell aus der Zwischenablage, verschlüsselt
// ihn dort und leert das Clipboard — der Klartext durchläuft Node nie.
const CLIP_PROTECT = `
Add-Type -AssemblyName System.Security
$plain = Get-Clipboard -Raw
if ([string]::IsNullOrWhiteSpace($plain)) { [Console]::Error.WriteLine('CLIPBOARD_EMPTY'); exit 2 }
$plain = $plain.Trim()
$bytes = [Text.Encoding]::UTF8.GetBytes($plain)
$enc = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser)
$sha = [Security.Cryptography.SHA256]::Create().ComputeHash($bytes)
$fp = ([BitConverter]::ToString($sha) -replace '-','').ToLower().Substring(0,8)
Set-Clipboard -Value ' '
Write-Output ([Convert]::ToBase64String($enc))
Write-Output $fp`;

function encrypt(plaintext) {
  const out = ps(PROTECT, Buffer.from(plaintext, "utf8").toString("base64"));
  return out.trim();
}
function decrypt(cipher) {
  const out = ps(UNPROTECT, cipher);
  return Buffer.from(out.trim(), "base64").toString("utf8");
}
function fingerprint(v) {
  return crypto.createHash("sha256").update(v).digest("hex").slice(0, 8);
}

// Liest den Clipboard-Rohtext (für Bulk-Import eines KEY=VALUE-Blocks) und
// leert die Zwischenablage danach. Rückgabe an Node zum Parsen — der Klartext
// wird nie auf stdout geschrieben.
const CLIP_READ = `
$plain = Get-Clipboard -Raw
if ([string]::IsNullOrWhiteSpace($plain)) { [Console]::Error.WriteLine('CLIPBOARD_EMPTY'); exit 2 }
Set-Clipboard -Value ' '
Write-Output $plain`;

// Parst dotenv-artige Zeilen: KEY=VALUE, ignoriert Leerzeilen/Kommentare,
// entfernt optionales 'export ' und umschließende Quotes. Werte dürfen '='
// enthalten. Rückgabe: Array von { name, value }.
function parseDotenv(text) {
  const out = [];
  for (const raw of text.split(/\r?\n/)) {
    let line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    if (line.startsWith("export ")) line = line.slice(7).trim();
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const name = line.slice(0, eq).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (!value) continue;
    out.push({ name, value });
  }
  return out;
}

function upsert(store, entry) {
  const i = store.secrets.findIndex(
    (s) => s.name === entry.name && s.project === entry.project
  );
  if (i >= 0) store.secrets[i] = entry;
  else store.secrets.push(entry);
}

function secretsFor(store, project) {
  // "global" gilt für alle Projekte; projektspezifische Werte überschreiben.
  const merged = new Map();
  for (const s of store.secrets) if (s.project === "global") merged.set(s.name, s);
  for (const s of store.secrets) if (s.project === project) merged.set(s.name, s);
  return [...merged.values()];
}

function parseFlags(argv) {
  const flags = {};
  const rest = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--") {
      flags._cmd = argv.slice(i + 1);
      break;
    } else if (a === "-p" || a === "--project") flags.project = argv[++i];
    else if (a === "--repo") flags.repo = argv[++i];
    else if (a === "--target") flags.target = argv[++i];
    else if (a === "--stdin") flags.stdin = true;
    else if (a === "--clip") flags.clip = true;
    else rest.push(a);
  }
  return { flags, rest };
}

function die(msg) {
  console.error(msg);
  process.exit(1);
}

const [, , cmd, ...argv] = process.argv;
const { flags, rest } = parseFlags(argv);
const store = loadStore();

switch (cmd) {
  case "add": {
    const name = rest[0] || die("Usage: envault add NAME [-p projekt] [--stdin]");
    const project = flags.project || "global";
    let cipher, fp;
    if (flags.stdin) {
      const val = fs.readFileSync(0, "utf8").trim();
      if (!val) die("Kein Wert auf stdin.");
      cipher = encrypt(val);
      fp = fingerprint(val);
    } else {
      let out;
      try {
        out = ps(CLIP_PROTECT).trim().split(/\r?\n/);
      } catch (e) {
        die(
          /CLIPBOARD_EMPTY/.test(String(e))
            ? "Zwischenablage ist leer. Erst den Secret-Wert kopieren, dann envault add ausführen."
            : String(e)
        );
      }
      [cipher, fp] = out;
    }
    upsert(store, {
      name,
      project,
      cipher,
      fp,
      createdAt: new Date().toISOString(),
    });
    saveStore(store);
    const src = flags.stdin ? "stdin" : "Zwischenablage (danach geleert)";
    console.log(
      `Gespeichert: ${name} (Projekt: ${project}, Fingerprint: ${fp}). Quelle: ${src}, Klartext nicht angezeigt.`
    );
    break;
  }

  case "import": {
    const project = flags.project || "global";
    let text;
    if (flags.clip) {
      try {
        text = ps(CLIP_READ);
      } catch (e) {
        die(
          /CLIPBOARD_EMPTY/.test(String(e))
            ? "Zwischenablage ist leer. Erst den KEY=VALUE-Block kopieren, dann envault import --clip."
            : String(e)
        );
      }
    } else {
      const file = rest[0] || die("Usage: envault import <datei> [-p projekt]  |  envault import --clip [-p projekt]");
      try {
        text = fs.readFileSync(file, "utf8");
      } catch {
        die(`Datei nicht lesbar: ${file}`);
      }
    }
    const pairs = parseDotenv(text);
    if (!pairs.length) die("Keine KEY=VALUE-Zeilen gefunden.");
    const done = [];
    for (const { name, value } of pairs) {
      upsert(store, {
        name,
        project,
        cipher: encrypt(value),
        fp: fingerprint(value),
        createdAt: new Date().toISOString(),
      });
      done.push(`${name} (fp:${fingerprint(value)})`);
    }
    saveStore(store);
    const src = flags.clip ? "Zwischenablage (danach geleert)" : rest[0];
    console.log(
      `Importiert nach Projekt '${project}' aus ${src}: ${done.length} Secret(s), Klartext nicht angezeigt.`
    );
    for (const d of done) console.log(`  ${d}`);
    break;
  }

  case "ls": {
    const list = flags.project ? secretsFor(store, flags.project) : store.secrets;
    if (!list.length) {
      console.log("(leer)");
      break;
    }
    for (const s of list)
      console.log(
        `${s.project.padEnd(14)} ${s.name.padEnd(28)} fp:${s.fp}  ${s.createdAt.slice(0, 10)}`
      );
    break;
  }

  case "rm": {
    const name = rest[0] || die("Usage: envault rm NAME -p projekt");
    const project = flags.project || "global";
    const before = store.secrets.length;
    store.secrets = store.secrets.filter(
      (s) => !(s.name === name && s.project === project)
    );
    if (store.secrets.length === before) die("Nicht gefunden.");
    saveStore(store);
    console.log(`Entfernt: ${name} (${project})`);
    break;
  }

  case "run": {
    const project = flags.project || die("Usage: envault run -p projekt -- cmd ...");
    if (!flags._cmd || !flags._cmd.length) die("Kein Befehl nach '--' angegeben.");
    const env = { ...process.env };
    for (const s of secretsFor(store, project)) env[s.name] = decrypt(s.cipher);
    const r = spawnSync(flags._cmd[0], flags._cmd.slice(1), {
      stdio: "inherit",
      env,
      shell: true,
    });
    process.exit(r.status ?? 1);
  }

  case "sync": {
    const target = rest[0];
    const project = flags.project || die("Usage: envault sync gh|vercel -p projekt");
    const secrets = secretsFor(store, project);
    if (!secrets.length) die(`Keine Secrets für Projekt '${project}'.`);
    if (target === "gh") {
      // Klartext geht ausschließlich per stdin an gh — nie auf Disk/stdout.
      const dotenv = secrets
        .map((s) => `${s.name}=${decrypt(s.cipher)}`)
        .join("\n");
      const args = ["secret", "set", "-f", "-"];
      if (flags.repo) args.push("--repo", flags.repo);
      const r = spawnSync("gh", args, {
        input: dotenv + "\n",
        stdio: ["pipe", "inherit", "inherit"],
        shell: true,
      });
      process.exit(r.status ?? 1);
    } else if (target === "vercel") {
      const envTarget = flags.target || "production";
      let failed = 0;
      for (const s of secrets) {
        const r = spawnSync("vercel", ["env", "add", s.name, envTarget, "--force"], {
          input: decrypt(s.cipher) + "\n",
          stdio: ["pipe", "inherit", "inherit"],
          shell: true,
        });
        if (r.status !== 0) failed++;
      }
      process.exit(failed ? 1 : 0);
    } else die("Sync-Ziel muss 'gh' oder 'vercel' sein.");
    break;
  }

  default:
    console.log(`envault — lokaler Secrets-Backlog (KI-sicher: kein Lese-Befehl)

  envault add NAME [-p projekt] [--stdin]   Wert aus Zwischenablage (Default) oder stdin speichern
  envault import <datei> [-p projekt]       Ganze .env-Datei auf einmal importieren (Bulk)
  envault import --clip [-p projekt]        Kopierten KEY=VALUE-Block auf einmal importieren
  envault ls [-p projekt]                   Namen + Fingerprints anzeigen (nie Werte)
  envault rm NAME -p projekt                Eintrag löschen
  envault run -p projekt -- CMD ...         Befehl mit injizierten Secrets starten (global + projekt)
  envault sync gh -p projekt [--repo o/r]   Alle Secrets als GitHub-Actions-Secrets setzen
  envault sync vercel -p projekt [--target production|preview|development]

  Projekt "global" gilt für alle Projekte; projekteigene Werte überschreiben.`);
}
