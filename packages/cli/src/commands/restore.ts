import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { openBackup } from "../core/backup.js";
import type { BackupEntry } from "../core/backup.js";
import { encryptValue } from "../core/crypto.js";
import { CliError } from "../core/errors.js";
import { fingerprint } from "../core/fingerprint.js";
import { assertTty, readHidden, readLine } from "../core/input.js";
import { out, warn } from "../core/output.js";
import { forgeHome } from "../core/paths.js";
import { describeLocation } from "../core/scope.js";
import { StoreDamagedError, findEntry, newEntryId, readStore, serializeStore, updateStore, writeFileAtomic } from "../core/store.js";
import { storeFile } from "../core/paths.js";
import type { Vault } from "../core/vault.js";
import { openVault } from "../core/vault.js";

interface RestoreOptions {
  skipExisting?: boolean;
  overwrite?: boolean;
}

type Action = "add" | "overwrite" | "skip" | "unchanged";

async function askConflict(b: BackupEntry): Promise<"s" | "o" | "S" | "O"> {
  const where = describeLocation(b.scope, b.env);
  for (;;) {
    const answer = (
      await readLine(`${b.name} (${where}) differs from the backup. [s]kip, [o]verwrite, [S]kip all, [O]verwrite all: `)
    ).trim();
    if (answer === "s" || answer === "o" || answer === "S" || answer === "O") return answer;
  }
}

export function register(program: Command): void {
  program
    .command("restore")
    .argument("<file>", "backup file written by forge-env backup")
    .description("restore a backup into the personal store; asks on conflicts")
    .option("--skip-existing", "keep entries that differ from the backup, without asking")
    .option("--overwrite", "replace entries that differ from the backup, without asking")
    .action(async (file: string, opts: RestoreOptions) => {
      if (opts.skipExisting && opts.overwrite) throw new CliError("Use either --skip-existing or --overwrite, not both.");
      assertTty("restore");
      const source = path.resolve(file);
      let text: string;
      try {
        text = fs.readFileSync(source, "utf8");
      } catch (e) {
        throw new CliError(`Cannot read ${source} (${(e as NodeJS.ErrnoException).code ?? "error"}).`);
      }
      const backup = await openBackup(text, await readHidden("Backup passphrase: "));

      // Decide everything before taking the store lock: questions can take a while.
      let snapshot;
      try {
        snapshot = readStore();
      } catch (e) {
        if (!(e instanceof StoreDamagedError)) throw e;
        // The damaged file is kept as it is, next to the new store.
        const damaged = path.join(forgeHome(), `store.damaged-${Date.now()}.json`);
        warn("The current store file is damaged and cannot be read.");
        const answer = await readLine(`Move it to ${damaged} and restore into a new store? [y/N] `);
        if (!/^y(es)?$/i.test(answer.trim())) throw new CliError("Cancelled. Nothing was changed.");
        fs.renameSync(storeFile(), damaged);
        out(`Moved the damaged store to ${damaged}.`);
        snapshot = readStore();
      }
      let current: Vault | null = null;
      let aside: string | null = null;
      if (snapshot.entries.length > 0) {
        try {
          current = await openVault(snapshot, { allowCreate: false });
        } catch (e) {
          if (!(e instanceof CliError)) throw e;
          aside = path.join(forgeHome(), `store.unreadable-${Date.now()}.json`);
          warn(`The current store key cannot be read, so its ${snapshot.entries.length} entries cannot be used.`);
          const answer = await readLine(`Move the current store to ${aside} and restore into a new store? [y/N] `);
          if (!/^y(es)?$/i.test(answer.trim())) throw new CliError("Cancelled. Nothing was changed.");
        }
      }
      let policy: "skip" | "overwrite" | null = opts.overwrite ? "overwrite" : opts.skipExisting ? "skip" : null;
      const plan: Array<{ entry: BackupEntry; action: Action }> = [];
      for (const b of backup.entries) {
        const existing = current ? findEntry(snapshot, b.name, b.scope, b.env) : undefined;
        if (!existing || !current) {
          plan.push({ entry: b, action: "add" });
        } else if ((await current.decrypt(existing.cipher)) === b.value) {
          plan.push({ entry: b, action: "unchanged" });
        } else {
          if (policy === null) {
            const answer = await askConflict(b);
            if (answer === "S") policy = "skip";
            if (answer === "O") policy = "overwrite";
            plan.push({ entry: b, action: policy ?? (answer === "o" ? "overwrite" : "skip") });
          } else {
            plan.push({ entry: b, action: policy });
          }
        }
      }

      const secret = Buffer.from(backup.fpSecret, "base64");
      const result = await updateStore(async (store) => {
        if (aside !== null) {
          writeFileAtomic(aside, serializeStore(store));
          Object.assign(store, { key: null, fpSecret: null, entries: [] });
        }
        const vault = await openVault(store, { allowCreate: true });
        // The backup's fingerprint secret wins, so fingerprints match the old machine (FR-03).
        let recomputed = 0;
        if (Buffer.compare(Buffer.from(vault.fpSecret), secret) !== 0) {
          store.fpSecret = await encryptValue(vault.recipient, secret);
          for (const e of store.entries) {
            if (e.source !== "local") continue;
            e.fp = fingerprint(secret, await vault.decrypt(e.cipher));
            recomputed++;
          }
        }
        const counts = { add: 0, overwrite: 0, skip: 0, unchanged: 0 };
        const skipped: string[] = [];
        const now = new Date().toISOString();
        for (const { entry: b, action } of plan) {
          const existing = findEntry(store, b.name, b.scope, b.env);
          // An entry that appeared since the plan was made is kept.
          const effective: Action = action === "add" && existing ? "skip" : action;
          counts[effective]++;
          if (effective === "skip") skipped.push(b.name);
          if (effective !== "add" && effective !== "overwrite") continue;
          const cipher = await vault.encrypt(b.value);
          const fp = fingerprint(secret, b.value);
          if (existing) {
            Object.assign(existing, { cipher, fp, updatedAt: now, source: "local" });
          } else {
            store.entries.push({
              id: store.entries.some((e) => e.id === b.id) ? newEntryId() : b.id,
              name: b.name,
              scope: b.scope,
              env: b.env,
              cipher,
              fp,
              createdAt: b.createdAt,
              updatedAt: b.updatedAt,
              source: "local",
            });
          }
        }
        return { counts, skipped, recomputed };
      });

      const { counts, skipped, recomputed } = result;
      if (aside !== null) out(`Moved the unreadable store to ${aside}.`);
      out(
        `Restored from ${source}: ${counts.add} added, ${counts.overwrite} overwritten, ` +
          `${counts.skip} skipped${skipped.length > 0 ? ` (${skipped.join(", ")})` : ""}, ${counts.unchanged} unchanged.`,
      );
      if (recomputed > 0) out(`Fingerprint secret taken from the backup; ${recomputed} existing fingerprints recomputed.`);
    });
}
