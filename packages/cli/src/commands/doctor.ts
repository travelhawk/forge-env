import fs from "node:fs";
import type { Command } from "commander";
import { CliError } from "../core/errors.js";
import { EXIT_ERROR } from "../core/exitcodes.js";
import { backendFor, keychainModuleAvailable, requestedKeyMode } from "../core/keyring.js";
import { out, outJson } from "../core/output.js";
import { storeFile } from "../core/paths.js";
import { findProjectFile } from "../core/projectfile.js";
import { emptyStore, FORMAT_VERSION, parseStore } from "../core/store.js";
import type { Store } from "../core/store.js";
import { openVault } from "../core/vault.js";
import { findExecutable } from "../core/which.js";

type Level = "ok" | "warn" | "FAIL";

function message(e: unknown): string {
  return e instanceof CliError ? e.message : "unexpected failure";
}

/** Reads only metadata; values are never decrypted except the fingerprint secret as a key check. */
async function diagnose() {
  const path = storeFile();
  const exists = fs.existsSync(path);
  let store: Store | null = null;
  let formatVersion: number | null = null;
  let storeError: string | null = null;
  try {
    const text = exists ? fs.readFileSync(path, "utf8") : null;
    if (text !== null) {
      try {
        const v = (JSON.parse(text) as { formatVersion?: unknown }).formatVersion;
        if (typeof v === "number") formatVersion = v;
      } catch {
        /* parseStore below reports it */
      }
    }
    store = text === null ? emptyStore() : parseStore(text, path);
  } catch (e) {
    storeError = e instanceof CliError ? e.message : `Cannot read store file ${path}.`;
  }

  let requested: string | null = null;
  let keyError: string | null = null;
  try {
    requested = requestedKeyMode();
  } catch (e) {
    keyError = message(e);
  }
  const mode = store?.key?.mode ?? null;
  const id = store?.key?.id ?? null;
  let readable: boolean | null = null;
  if (store?.key && keyError === null) {
    try {
      await openVault(store, { allowCreate: false });
      readable = true;
    } catch (e) {
      readable = false;
      keyError = message(e);
    }
  }

  let project = {
    path: null as string | null,
    project: null as string | null,
    required: 0,
    error: null as string | null,
  };
  try {
    const found = findProjectFile();
    if (found) {
      project = { path: found.path, project: found.data.project, required: found.data.required.length, error: null };
    }
  } catch (e) {
    project.error = message(e);
  }

  const entries = store?.entries.length ?? 0;
  const keyFails = keyError !== null && (readable === null || entries > 0);
  return {
    ok: storeError === null && !keyFails && project.error === null,
    store: {
      path,
      exists,
      readable: storeError === null,
      formatVersion,
      supportedFormatVersion: FORMAT_VERSION,
      entries,
      error: storeError,
    },
    key: {
      mode,
      id,
      location: mode && id ? backendFor(mode).describe(id) : null,
      readable,
      requestedMode: requested,
      keychainModule: await keychainModuleAvailable(),
      error: keyError,
    },
    project,
    tools: { gh: findExecutable("gh"), vercel: findExecutable("vercel") },
  };
}

function line(level: Level, what: string, detail: string): void {
  out(`${level.padEnd(5)} ${what.padEnd(8)} ${detail}`);
}

export function register(program: Command): void {
  program
    .command("doctor")
    .description("check key mode, store, project file and gh/vercel - never shows values")
    .option("--json", "machine-readable output")
    .action(async (opts: { json?: boolean }) => {
      const d = await diagnose();
      if (!d.ok) process.exitCode = EXIT_ERROR;
      if (opts.json) {
        outJson(d);
        return;
      }
      const s = d.store;
      if (s.error) line("FAIL", "store", s.error);
      else if (!s.exists) line("ok", "store", `${s.path} (not created yet)`);
      else line("ok", "store", `${s.path} (format ${s.formatVersion}, ${s.entries} ${s.entries === 1 ? "entry" : "entries"})`);

      const k = d.key;
      const auto = k.keychainModule ? "OS keychain, else key file" : "key file (keychain module not available)";
      const next =
        k.requestedMode === "file"
          ? "key file (FORGE_ENV_KEY_MODE=file)"
          : k.requestedMode === "keychain"
            ? "OS keychain (FORGE_ENV_KEY_MODE=keychain)"
            : auto;
      if (k.mode === null) {
        if (k.error) line("FAIL", "key", k.error);
        else line("ok", "key", `none yet; the first add creates one in: ${next}`);
      } else if (k.readable) {
        line("ok", "key", `${k.mode}: ${k.location}`);
      } else if (k.error) {
        line(d.ok ? "warn" : "FAIL", "key", k.error);
      } else {
        line("warn", "key", `${k.mode}: ${k.location} (not checked)`);
      }

      const p = d.project;
      if (p.error) line("FAIL", "project", p.error);
      else if (p.path === null) line("ok", "project", 'no .forge-env.json here (run "forge-env init" in a repo)');
      else line("ok", "project", `${p.project} (${p.path}), ${p.required} required keys`);

      for (const [tool, found] of Object.entries(d.tools)) {
        if (found) line("ok", tool, found);
        else line("warn", tool, `not found on PATH (needed for "forge-env sync ${tool}")`);
      }
    });
}
