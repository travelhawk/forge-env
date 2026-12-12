# forge-env — Product Specification

- **Version:** 1.0 · **Date:** 2026-12-06
- **Target releases:** forge-env 1.0 (local CLI), then forge-env 2.0 (team server)
- **Starting point:** the tool `envault` (Node CLI, Windows only, DPAPI)

## Product goal and users

**Problem:** Developers now work with AI coding agents. Secrets from `.env` files easily end up in the agent's context, in logs or in transcripts. From there they can leak. At the same time, people maintain the same keys many times across many projects. In teams, secrets are shared over chat or in files.

**Solution:** `forge-env` is an open-source CLI for secrets and environment variables. Agents and humans can store, use and distribute secrets. **forge-env itself never prints a plaintext value.** Output of programs that `run` starts is masked (FR-11). The only intended exception is revealing a value in the web dashboard (FR-30). A global store makes keys reusable across all projects. A self-hosted team server shares project secrets with permissions and an audit log.

**Users:**
- Individual developers on Windows, macOS and Linux who work with AI agents, e.g. Claude Code, Codex or Cursor.
- AI agents that call the CLI on behalf of the user.
- Small teams that run a shared server.

**Success criteria:**
- Existing `envault` users switch completely, without losing a secret.
- A new user can follow the README to install, store a secret and use `run` in under 5 minutes, on each of the three systems.
- No CLI command writes a secret value, a service token or a session to stdout, stderr, logs or files. The exception is forge-env's own encrypted files: store, cache and backup.
- A team uses Release 2 for at least one real project.

## Scope

### In scope — Release 1.0 (local CLI)
All requirements FR-01 to FR-16 and NFR-01 to NFR-10.

### In scope — Release 2.0 (team server)
All requirements FR-20 to FR-31 and NFR-20 to NFR-26.

Release 1 is published first. Release 2 builds on it without breaking the store format or the project file.

### Later, explicitly not in this scope
- Hosted SaaS with several teams per server. The data model must not rule this out, though.
- End-to-end encryption in the team (option A was rejected).

### Non-goals
- MCP server.
- Languages other than English in the CLI, dashboard and docs.
- Login with email and password, sending email.
- Protection against an agent that deliberately writes its own code to read secrets. It runs as the same user. README and SECURITY.md state this openly.
- Protection against a child program of `run` that deliberately sends values out.

## User journeys and UX

**J1 — First secret (single user):** The user installs with `npm i -g forge-env`. They copy an API key and tell the agent: "Store OPENAI_API_KEY globally." The agent calls `forge-env add OPENAI_API_KEY`. The value comes from the clipboard, which is cleared afterwards. The output shows name, location and fingerprint, never the value. On the first call with an empty store, the master key is created automatically and saved in the keychain, without a prompt.

**J2 — Set up a project:** In the repo, the user or agent calls `forge-env init`. This creates `.forge-env.json` with the project name and the required keys from `.env.example`, if present. `forge-env check` shows missing keys and suggests matching existing keys. `forge-env map DATABASE_URL NEON_URL_SHOPX` adds a mapping. `forge-env run -- npm run dev` starts the app with all secrets. App output that contains a secret appears masked.

**J3 — Set deploy secrets:** `forge-env sync gh` writes all project secrets as GitHub Actions secrets. `forge-env sync vercel --env production` writes the production values to Vercel. Plaintext flows only via stdin to `gh` or `vercel`.

**J4 — Migration:** An existing `envault` user starts forge-env for the first time. forge-env finds `~/.envault/store.json` and points once to `forge-env migrate`, without asking or blocking. `migrate` takes over all entries and reports the count. The old file stays unchanged.

**J5 — Moving to a new machine:** `forge-env backup ~/fe.backup` asks for a passphrase in the terminal. On the new machine, `forge-env restore ~/fe.backup` restores everything.

**J6 — Team (Release 2):** An owner signs in with `forge-env login` (GitHub device flow). In the repo, `forge-env link` binds the project to the server, similar to `vercel link`. After that, `add` and `rm` write to the server. `run` uses the team values. The owner invites members via CLI or dashboard. A team member clones the repo, runs `forge-env login` and `forge-env link`, and can use `run` right away.

**UX rules:**
- All output is in English, short and easy to parse by machines. Errors name the next step, e.g. "Copy the value, then run …".
- `--json` gives stable, machine-readable output without values for `ls`, `check` and `status`.
- Exit codes are documented: 0 = ok, 1 = error, a separate code for "required keys missing".
- Interactive input such as passphrases and confirmations goes directly through the terminal. Without a TTY, it aborts with a clear message.
- Dashboard: shadcn/Tailwind, little text, desktop and 390 px width, with loading, empty and error states.

## Functional requirements

Priority: **P1** = core of the release, **P2** = part of the release, may come later in the order. Both are required for the release.

### Release 1.0 — local CLI

**FR-01 Store and encryption (P1)**
Each value is encrypted with age (X25519). forge-env creates the key automatically on first use. It lives in the system keychain: Windows Credential Manager or DPAPI, macOS Keychain, Linux Secret Service. The user never enters anything for it. The store lives in a user directory and contains only ciphertext and metadata.
A new key is created only when the store is empty. The store remembers the ID of its key. If the key cannot be read although the store has entries, forge-env never creates a new one. Reasons include a locked keychain, an SSH session without Secret Service or a reset keychain. forge-env then aborts and points to `doctor` and `restore`.
- *AC:* On all three systems, `add` → `run` works without forge-env itself asking for input. Prompts from the operating system are allowed, e.g. unlocking the keychain.
- *AC:* The store contains no plaintext value and no unsalted hash of a value.
- *AC:* If the key is removed from the keychain, `add` aborts with exit 1 and the store stays unchanged.

**FR-02 Fallback without a keychain (P1)**
If there is no keychain, e.g. on servers, in containers, in WSL or on Linux without a desktop, forge-env creates a key file. Only the user may read it (0600). It reports this once, clearly. `forge-env doctor` shows which mode is active.
- *AC:* On Linux without Secret Service, `add` → `run` works. The key file has permissions 0600.

**FR-03 Fingerprint (P1)**
`ls` and the confirmations show a short fingerprint per value. It lets users compare values and detect changes. The fingerprint is computed with a secret. Without that secret it cannot be reversed, not even for short values. Local values use a secret of the store. It is part of backup and restore, so fingerprints stay the same after moving to a new machine. Team values (Release 2) use a secret per project on the server. This way all members and the dashboard see the same fingerprint. SECURITY.md states the limit: anyone who can use `add` and `ls` as the same user can guess short values by comparison.
- *AC:* The same team value shows the same fingerprint for two members.

**FR-04 Add secrets (P1)**
`add NAME` reads the value from the clipboard and clears it afterwards. On Windows, forge-env then deletes the entry with the secret from the clipboard history, if the history is on. If that fails, a warning appears. SECURITY.md names clipboard cloud sync as a limit. `--stdin` reads from stdin. `--prompt` asks with hidden input in the terminal. Options: `--project`/`-p`, `--env`, `--global`. If `add` overwrites a value, the output shows the old and the new fingerprint.
- *AC:* An empty clipboard or empty input aborts with a hint. Nothing is stored.
- *AC:* Without clipboard access, e.g. over SSH, in a container or on Linux without a clipboard tool, `add` aborts with a hint to `--stdin` or `--prompt`.
- *AC:* The value appears in no output.

**FR-05 Import (P1)**
`import <file>` and `import --clip` take over dotenv content: comments, `export`, quotes and `=` in the value. Multi-line values in quotes are supported. The file is read internally. The output lists only names and fingerprints.

**FR-06 List, remove, rename (P1)**
`ls` shows name, level (global/project), environment, fingerprint, date and origin (local/team). It never shows values. Outside a project it shows everything, inside a project the effective values. `rm NAME` removes exactly one entry, given by level and environment. `mv` renames or copies an entry.

**FR-07 Project file (P1)**
`.forge-env.json` in the repo contains: project name, list of required keys, optional mappings (a key's project name → name in the store). It contains no values and is committed. forge-env looks for it in the current folder and above. `-p` overrides the project name.
- *AC:* In a subfolder of the repo, `run` works without `-p`.
- *AC:* Outside a project and without `-p`, `run` uses only global values and says so.

**FR-08 init, check, map (P1)**
- `init` creates the project file. It derives the project name from the folder name, unless the user gives one. It takes required keys from `.env.example`, if present. It does not overwrite an existing file without `--force`.
- `check` lists for each required key: present (with source) or missing. If a key is missing, it names up to three similar names from the store as candidates. The exit code is non-zero if something is missing.
- `map NAME TARGET` adds a mapping, but only if TARGET exists in the store.

**FR-09 Environments (P1)**
A key can have a default value and different values per environment, e.g. `development`, `production` or `preview`. The resolution order is: project plus environment → project → global plus environment → global. Mappings from FR-07 are applied before this lookup. The default environment for `run` is `development`, selectable with `--env`.
- *AC:* There is `DATABASE_URL` globally and `DATABASE_URL` in the project with `--env production`. Then `run --env production` returns the project value and `run` without the option returns the global value.

**FR-10 run (P1)**
`run -- CMD ARGS` starts the command with all effective secrets as environment variables. Arguments are passed on without shell interpretation, unless the user chooses `--shell`. If required keys are missing, `run` aborts before starting, names all missing keys and uses its own exit code. `--allow-missing` allows the start anyway. The child process's exit code is passed through.
- *AC:* On Windows, `run -- npm run dev` works without `--shell`, including for `.cmd` shims. Arguments with spaces and special characters (`&`, `^`, `"`) arrive unchanged in the child process.

**FR-11 Masking output (P1)**
`run` replaces secret values in the child process's stdout and stderr with `[REDACTED:NAME]`. This applies to the raw value and to the common encodings Base64, hex and URL encoding. Interactive programs must not break. Masking is best effort. If it gets in the way of a program, there is a documented option to turn it off. It prints a warning on stderr and is outside the no-plaintext promise. The agent guardrails forbid it. Very short values below a minimum length are not masked, and `run` reports this with the key's name. README and SECURITY.md state the limits: partial values and other transformations are not detected.
- *AC:* `run -- node -e "console.log(process.env.X)"` shows `[REDACTED:X]`, not the value.
- *AC:* A value that the child program prints in two separate write calls is still masked.
- *AC:* A fixed list of interactive programs runs to completion under `run` on all three systems, e.g. a readline prompt and `npm init`.

**FR-12 sync (P1)**
`sync gh [--repo o/r]` and `sync vercel [--env …]` transfer a project's effective values. Plaintext flows only through stdin. Before sending, the output shows the target and the list of names. An error on one key does not abort the rest, but is reported at the end. The Vercel environment follows the forge-env environment. `--dry-run` only shows what would happen.

**FR-13 Backup and restore (P1)**
`backup <file>` writes the personal store with metadata and the fingerprint secret to a file. The team cache and the values of bound projects are not included. The file is encrypted with a passphrase. The passphrase is asked twice, hidden, in the terminal. `restore <file>` restores the data on any system. On conflicts it asks: skip, overwrite, or for all. Without a TTY, both abort.
- *AC:* A backup from Windows can be restored on macOS and Linux. Afterwards all names and values match, checked via `run`.

**FR-14 Migration from envault (P1)**
If `~/.envault/store.json` exists, forge-env points once to `forge-env migrate`. It does not ask and does not block. `migrate` runs without a prompt and takes over the old format `{version:1, secrets:[{name, project, cipher, fp, createdAt}]}` as follows:
- `project == "global"` becomes the global level, any other value a project with that name.
- All entries are taken over without an environment, as the default value. `createdAt` is kept.
- `cipher` is decrypted with DPAPI and re-encrypted with age. The old `fp` is discarded and recomputed per FR-03.

Error cases: If the file is unreadable or broken, `migrate` aborts and takes over nothing. Entries that cannot be decrypted are reported one by one with their names. The exit code is then non-zero, and the migration does not count as done. On a repeat run, existing forge-env entries are not overwritten, but skipped and reported. The old file always stays unchanged. Migration is only possible on Windows, because the old values are encrypted with DPAPI.
- *AC:* For each old project, a child process computes a hash over all values under `envault run` and under `forge-env run`. The hashes match.
- *AC:* A test store with a global and a project entry of the same name is correctly split across both levels.

**FR-15 Agent guardrails (P1)**
`forge-env agent setup` sets up on request: a text block in the project's or the global `AGENTS.md` and/or `CLAUDE.md`, and deny rules for Claude Code (store directory, key file, `.env` files). Existing content is kept. Running it again changes nothing twice. The README documents the same for manual setup.

**FR-16 doctor (P2)**
`doctor` checks: key mode, store readability, store format version, project file, whether `gh` and `vercel` are present. It shows no values.

### Release 2.0 — team server

**FR-20 Server operation (P1)**
Delivered as a Docker image with an example `docker-compose.yml`. One installation belongs to exactly one team. The server runs only behind HTTPS. It is configured via environment variables: GitHub OAuth app, server key, public URL, first owner. The docs describe installing, updating, backing up and restoring the server.

**FR-21 Encryption on the server (P1)**
The server encrypts each value before storing it, with a server key that is not in the database. A database dump alone reveals no values. The server key can be rotated without data loss.

**FR-22 Login (P1)**
Humans sign in with GitHub. The CLI uses the device flow (`forge-env login`, `logout`, `whoami`). The CLI session is stored locally, encrypted, in the keychain. Only invited GitHub users get access.

**FR-23 Roles (P1)**
Roles apply per project:
- **Owner:** everything, plus managing members, managing service tokens, deleting the project.
- **Member:** use, create, change and delete secrets, plus `sync`.
- **Viewer:** use only.

Write permissions can be restricted per environment, e.g. a member may only use `production`. `sync` for an environment needs write permission on that environment. Permission to use alone is not enough. The server checks every request. The CLI and dashboard only hide things.
- *AC:* A viewer gets a clear error message when changing a value, and the value stays unchanged, via CLI and via the API directly.

**FR-24 Manage members (P1)**
`forge-env team add|rm|ls|role` and the dashboard invite GitHub users, change roles and remove members. On removal, all of the member's sessions become invalid immediately. The output names the secrets the member could read as candidates for rotation. A revocation only prevents new access. Values already loaded count as compromised. SECURITY.md says the same.

**FR-25 Bind a project (P1)**
`forge-env link` binds the project in the project file to the server. If the project is missing on the server, the owner creates it. `unlink` removes the binding. The binding is stored in the project file: server URL and project ID, without tokens. So everyone who clones the repo inherits the binding. Existing local project secrets can be moved to the server on the first `link`, after a prompt.

**FR-26 Server as the single source (P1)**
For bound projects, `add`, `import`, `rm` and `mv` write directly to the server. No diverging local copies are created. The resolution from FR-09 still applies. Team project values take precedence over the personal global store. The personal global store never goes to the server.

**FR-27 Offline cache (P1)**
`run` and `sync` fetch the values from the server. They store them locally, encrypted with the user's age key. Without a connection, `run` uses the cache and reports its age. Without a connection, write commands are blocked with a clear message. If the server is reachable, `run` never uses the cache. It falls back to it only on a network error, not on server responses. On 401 or 403, the CLI deletes the project's cache and aborts. The cache has a maximum age. After that, `run` refuses to start.
- *AC:* A removed member with a reachable server gets an abort on the next `run`, and their cache is deleted afterwards.

**FR-28 Service tokens (P1)**
Owners create tokens, each for one project and one environment. They are read-only, revocable and optionally have an expiry date. A token is shown only once, at creation, and only in the dashboard. The CLI can create tokens but never prints them. It puts the token in the clipboard and says so. In CI, `forge-env run` uses the token via an environment variable.

**FR-29 Audit log (P1)**
The server logs: login, reading values (who, which project, which environment, which keys), changes, reveals in the dashboard, changes to members, roles and tokens. The log never contains values. Owners see it in the dashboard and via `forge-env audit`.

**FR-30 Web dashboard (P1)**
Features: login with GitHub, projects, secrets (name, environment, fingerprint, changed by, date), create, change and delete according to role, members and roles, service tokens, audit log. Only owners and members may **reveal a value**. This requires a fresh GitHub sign-in within the last 5 minutes. The value is shown only on click, is hidden again after 30 seconds, and every reveal is logged. The dashboard is protected against CSRF and XSS. Sessions are secure.

**FR-31 sync from the team (P2)**
`sync gh` and `sync vercel` work for bound projects with the team values. This requires write permission on the environment (FR-23). A viewer may not do this.

## Cross-cutting and nonfunctional requirements

### Release 1.0

- **NFR-01 No plaintext:** No command writes a secret value, a service token or a session to stdout or stderr, logs, error messages, stack traces or unencrypted files. Output of child processes under `run` is masked on a best-effort basis (FR-11). An automated test runs every command with known test values, `run` with masking on. It checks that the values appear nowhere, and that the option to turn masking off prints a warning.
- **NFR-02 Platforms:** Windows 10/11, macOS (current and previous version, arm64 and x64), Linux (glibc, with and without Secret Service). CI tests on all three systems.
- **NFR-03 Installation:** Installation works via `npm i -g forge-env` and `npx forge-env`. Native components that do not build on a system must not make the installation fail. This also applies to any terminal emulation for FR-11. The minimum Node version is documented.
- **NFR-04 Data safety:** The store is written atomically, so an abort does not damage it. A lock prevents parallel calls from deleting each other's entries. Store files have user-only permissions.
- **NFR-05 Format:** The store format is versioned. Later versions migrate automatically and without loss. The format is designed so that team projects, environments and a later tenant can be added.
- **NFR-06 Performance:** `run` with 50 secrets starts the child process in under 1 second, measured without network. There is no separate process per secret.
- **NFR-07 Dependencies:** Few, maintained libraries are used, for age and for keychain access. No custom crypto: forge-env uses proven methods.
- **NFR-08 Publishing:** README (English), CHANGELOG (Keep a Changelog, SemVer), LICENSE (MIT), SECURITY.md (threat model, honest limits, reporting channel), CONTRIBUTING.md, templates for issues and PRs, CI, release process to npm. The README contains: installation, quick start, all commands, project file, environments, agent setup, migration from envault, limits.
- **NFR-09 Tests:** Automated tests for resolution, parser, migration, masking, backup/restore, permissions and the no-plaintext test from NFR-01.
- **NFR-10 Language:** All text in the CLI, docs and repo is in English.

### Release 2.0

- **NFR-20 Server security:** Every API request is authenticated and authorized per project, environment and role. There are rate limits for login and token use. Values never appear in server logs. Dependencies are checked for vulnerabilities.
- **NFR-21 Operation:** The server starts with one command via Docker Compose. It is light enough for a small VPS. Data can be backed up and restored with a documented command.
- **NFR-22 Compatibility:** CLI 2.x works exactly like 1.x without a server. Project files from 1.x stay valid.
- **NFR-23 Versions:** CLI and server exchange their API version. If the version is not compatible, the CLI says clearly what to update.
- **NFR-24 SaaS-ready:** The server's data model has an organization reference, even if there is only one organization.
- **NFR-25 Dashboard quality:** The dashboard uses shadcn/Tailwind and is in English. It works on desktop and at 390 px width. It can be used with the keyboard, with meaningful labels. Loading, empty and error states exist.
- **NFR-26 Tests:** The no-plaintext test from NFR-01 also covers all Release 2 commands: `login`, `link`, `team`, `audit` and creating tokens. There are API tests for every role against every action, including `sync` with a use-only environment, an E2E test for login → link → add → run with a second user, and dashboard tests of the main flows.

## Decisions and open questions

### Decisions
1. The project is developed further as open source, not replaced by an existing tool. Name: **forge-env**.
2. Windows, macOS and Linux. The master key is stored automatically in the keychain, without input.
3. Encryption with age (X25519) per value. Masking output in `run`. Both ideas come from MildyNora/envault (MIT).
4. Lossless migration from `envault`.
5. No MCP server. Only the CLI plus instructions for agents.
6. English only.
7. Project file with required keys and mappings, with `init`, `check` and `map`.
8. Optional environments with the order from FR-09.
9. Backup and restore with a passphrase.
10. The team server is in scope. The server encrypts itself (option B, no end-to-end).
11. The server has a CLI and a web dashboard.
12. Login with GitHub, plus service tokens.
13. For bound projects, the server is the single source. Binding happens via `link`, as with Vercel.
14. Three roles with permissions per environment.
15. Self-hosted, one team per server. SaaS may come later.
16. Order: Release 1.0 (CLI) before Release 2.0 (server).

### Compatibility
- Existing `envault` data is not lost (FR-14). The `envault` command does not need to keep existing.
