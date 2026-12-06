import type { Command } from "commander";
import { dpapiDecrypt, LEGACY_GLOBAL, legacyStorePath, readLegacyStore } from "../core/envault.js";
import { CliError } from "../core/errors.js";
import { EXIT_ERROR } from "../core/exitcodes.js";
import { hasNul, isKeyName, isProjectName } from "../core/names.js";
import { out, warn } from "../core/output.js";
import { findEntry, GLOBAL_SCOPE, newEntryId, updateStore } from "../core/store.js";
import type { Store } from "../core/store.js";
import { openVault } from "../core/vault.js";

interface Row {
  name: string;
  scope: string;
  fp: string | null;
  state: "imported" | "skipped (already in forge-env)" | "failed: cannot be decrypted" | "failed: invalid name" | "failed: value contains a NUL byte";
}

function markDone(store: Store, now: string): void {
  store.migrations = { ...store.migrations, envault: { ...store.migrations?.envault, completedAt: now } };
}

export function register(program: Command): void {
  program
    .command("migrate")
    .description("import all secrets from envault (Windows only); the envault file is never changed")
    .option("--from <file>", "envault store file (default: ENVAULT_STORE, else ~/.envault/store.json)")
    .action(async (opts: { from?: string }) => {
      const file = legacyStorePath(opts.from);
      const secrets = readLegacyStore(file);
      const now = new Date().toISOString();
      if (secrets.length === 0) {
        await updateStore((store) => markDone(store, now));
        out(`No secrets in ${file}. Nothing to migrate.`);
        return;
      }
      if (process.platform !== "win32") {
        throw new CliError(
          'Migration from envault is only possible on Windows, where its values are encrypted with DPAPI. Run "forge-env migrate" there, then move the store with "forge-env backup" and "forge-env restore".',
        );
      }
      const values = dpapiDecrypt(secrets.map((s) => s.cipher));

      const rows = await updateStore(async (store) => {
        const vault = await openVault(store, { allowCreate: true });
        const done: Row[] = [];
        for (const [i, s] of secrets.entries()) {
          const scope = s.project === LEGACY_GLOBAL ? GLOBAL_SCOPE : s.project;
          const row: Row = { name: s.name, scope, fp: null, state: "imported" };
          done.push(row);
          if (!isKeyName(s.name) || (scope !== GLOBAL_SCOPE && !isProjectName(scope))) {
            row.state = "failed: invalid name";
            continue;
          }
          const existing = findEntry(store, s.name, scope, null);
          if (existing) {
            Object.assign(row, { fp: existing.fp, state: "skipped (already in forge-env)" });
            continue;
          }
          const value = values[i];
          if (value === null || value === undefined) {
            row.state = "failed: cannot be decrypted";
            continue;
          }
          if (hasNul(value)) {
            row.state = "failed: value contains a NUL byte";
            continue;
          }
          row.fp = vault.fingerprint(value);
          store.entries.push({
            id: newEntryId(),
            name: s.name,
            scope,
            env: null,
            cipher: await vault.encrypt(value),
            fp: row.fp,
            createdAt: s.createdAt ?? now,
            updatedAt: now,
            source: "local",
          });
        }
        if (done.every((r) => !r.state.startsWith("failed"))) markDone(store, now);
        return done;
      });

      const n = rows.length;
      out(`Migrating ${n} ${n === 1 ? "secret" : "secrets"} from ${file}:`);
      const nameWidth = Math.max(...rows.map((r) => r.name.length));
      const scopeWidth = Math.max(...rows.map((r) => r.scope.length));
      for (const r of rows) {
        const fp = r.fp === null ? " ".repeat(11) : `fp ${r.fp}`;
        out(`  ${r.name.padEnd(nameWidth)}  ${r.scope.padEnd(scopeWidth)}  ${fp}  ${r.state}`);
      }
      const failed = rows.filter((r) => r.state.startsWith("failed"));
      const imported = rows.filter((r) => r.state === "imported").length;
      out(`Imported ${imported}, skipped ${n - imported - failed.length}, failed ${failed.length}. The envault file was not changed.`);
      if (failed.length > 0) {
        warn(
          `Migration is not complete: ${failed.map((r) => `${r.name} (${r.scope})`).join(", ")} could not be migrated. ` +
            'DPAPI values open only for the Windows user who stored them. Fix the cause and run "forge-env migrate" again; migrated entries are skipped.',
        );
        process.exitCode = EXIT_ERROR;
      }
    });
}
