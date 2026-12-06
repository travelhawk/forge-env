import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { askNewPassphrase, buildBackup, sealBackup } from "../core/backup.js";
import { CliError } from "../core/errors.js";
import { out } from "../core/output.js";
import { readStore, writeFileAtomic } from "../core/store.js";
import { openVault } from "../core/vault.js";

export function register(program: Command): void {
  program
    .command("backup")
    .argument("<file>", "backup file to write")
    .description("write the personal store, encrypted with a passphrase you type twice")
    .option("--force", "replace an existing file")
    .action(async (file: string, opts: { force?: boolean }) => {
      const target = path.resolve(file);
      if (!opts.force && fs.existsSync(target)) {
        throw new CliError(`${target} already exists. Choose another file, or use --force to replace it.`);
      }
      const store = readStore();
      if (!store.entries.some((e) => e.source === "local")) throw new CliError("The store is empty. Nothing to back up.");
      const vault = await openVault(store, { allowCreate: false });
      const passphrase = await askNewPassphrase();
      const payload = await buildBackup(store, vault);
      writeFileAtomic(target, await sealBackup(payload, passphrase));
      const n = payload.entries.length;
      out(`Backup written to ${target}: ${n} ${n === 1 ? "entry" : "entries"} and the fingerprint secret.`);
      out('Keep the passphrase safe: without it the backup cannot be opened. Restore with "forge-env restore <file>".');
    });
}
