# forge-env

Secrets for AI-assisted development. Store, use and sync API keys and passwords
without the value ever reaching your coding agent's context.

**forge-env itself never prints a secret value.** No command writes a value to
stdout, stderr, logs, error messages or unencrypted files. Output of programs
started with `forge-env run` is masked on a best-effort basis (see
[Limits](#security-model-and-limits)).

- One encrypted store per user, reusable across all projects.
- Each value encrypted with [age](https://age-encryption.org) (X25519). The key
  lives in the OS keychain; you never type a password.
- A checked-in project file lists required keys, so `check` tells you (or your
  agent) what is missing.
- Windows, macOS and Linux. Node.js 20 or newer.

## Install

```sh
npm i -g forge-env
# or without installing
npx forge-env --help
```

Optional tools: on Linux, `add` reads the clipboard with wl-clipboard, xclip or
xsel. `sync` needs `gh` (logged in) or `vercel` (project linked).

The keychain module (`@napi-rs/keyring`) is an optional dependency. If it cannot
be installed or no keychain is available (servers, containers, WSL, Linux
without Secret Service), forge-env uses a key file readable only by you and says
so once.

## Quickstart (5 minutes)

```sh
# 1. Copy an API key to the clipboard, then store it globally.
#    The clipboard is cleared afterwards.
forge-env add OPENAI_API_KEY
# Saved OPENAI_API_KEY (global), fp 6fa7a1a0. Source: clipboard (cleared).

# 2. In your repo: create .forge-env.json (required keys from .env.example).
cd my-app
forge-env init
forge-env check          # exit 3 if a required key is missing

# 3. Start your app with the secrets as environment variables.
forge-env run -- npm run dev
```

If the app prints a secret, you see `[REDACTED:OPENAI_API_KEY]` instead.

No clipboard (SSH, container)? Use `--prompt` for hidden input, or pipe a
value with `--stdin`.

## Commands

| Command | Purpose |
|---|---|
| `add NAME` | Store one value. From the clipboard (then cleared), `--stdin`, or `--prompt` (hidden input). Overwriting shows old and new fingerprint. |
| `import [FILE]` | Import a dotenv file, or the clipboard with `--clip`. Handles comments, `export`, quotes, `=` in values and quoted multi-line values. Prints names and fingerprints only. |
| `ls` | List name, scope, env, fingerprint, date and source. In a project: the values in effect (`--env`, `--all` for every entry). `--json`. |
| `rm NAME` | Delete exactly one entry, chosen by scope and `--env`. |
| `mv FROM TO` | Rename an entry, or copy it with `--copy`. `--force` replaces an existing target. |
| `run -- CMD [ARGS...]` | Run a command with the secrets in effect. See [run](#run). |
| `init [PROJECT]` | Create `.forge-env.json` (name defaults to the folder). `--force` to replace. |
| `check` | Per required key: present (with source) or missing, plus up to three similar names. Exit 3 if anything is missing. `--json`. |
| `map NAME TARGET` | Use the stored secret `TARGET` as `NAME` in this project. `TARGET` must exist. |
| `status` | Project, environment, key mode, store path. `--json`. |
| `sync gh` / `sync vercel` | Send the values in effect to GitHub Actions or Vercel. See [Sync](#sync). |
| `backup FILE` / `restore FILE` | Passphrase-encrypted backup. See [Backup and restore](#backup-and-restore). |
| `doctor` | Check key mode, store, store format, project file, `gh` and `vercel`. `--json`. |
| `migrate` | Import everything from the old `envault` tool (Windows). |
| `agent setup` | Add guardrails for AI agents. See [Agent setup](#agent-setup). |

Scope options for `add`, `import`, `rm` and `mv`: `-p, --project <name>`,
`--global`, `--env <env>`. Without them the scope is the project of
`.forge-env.json`, else global, and the entry is the default value (no env).

Exit codes: `0` ok, `1` error, `3` required keys missing (`check`, `run`).
`run` passes through the exit code of the child.

## Project file

`.forge-env.json` lives in the repo root and is committed. It holds no values.

```json
{
  "project": "shopx",
  "required": ["DATABASE_URL", "OPENAI_API_KEY", "STRIPE_KEY"],
  "map": { "STRIPE_KEY": "STRIPE_SHOP_KEY" }
}
```

forge-env looks for it in the current directory and its parents, so commands
work from any subfolder. `-p <name>` overrides the project name. Outside a
project, `run` uses global values only and says so.

## Environments and resolution order

A key can have a default value and values per environment (`development`,
`preview`, `production`, any name):

```sh
forge-env add DATABASE_URL --global                 # default, all projects
forge-env add DATABASE_URL --env production         # this project, production only
forge-env run --env production -- node server.js    # project production value
forge-env run -- node server.js                     # global value
```

For each name, the first match wins:

1. project + env
2. project (default value)
3. global + env
4. global (default value)

The default environment for `run`, `check`, `ls` and `sync` is
`development`.

## Mapping

Projects often need the same secret under a different name. `map` adds an
alias to the project file, applied before the lookup above:

```sh
forge-env map DATABASE_URL NEON_URL_SHOPX
```

`run` then sets `DATABASE_URL` to the value of `NEON_URL_SHOPX`.

## run

```sh
forge-env run [-p project] [--env env] -- <command> [args...]
```

- Arguments go to the program unchanged, without a shell. Windows `.cmd` shims
  such as `npm` work. Use `--shell` to run the line through the system shell.
- Missing required keys stop `run` before the start (exit 3) and are all
  listed. `--allow-missing` starts anyway.
- stdout and stderr are masked: each value, and its Base64, Base64URL, hex and
  URL-encoded forms (including form encoding), its UTF-16LE form and, for
  values with non-ASCII characters, its form in the Windows console code pages
  437, 850 and 1252, becomes `[REDACTED:NAME]`, also
  when split across writes. Multi-line values are also masked with CRLF line
  endings and line by line. stdin stays connected, so prompts work.
- Values shorter than 6 characters are not masked; `run` names those keys.
- `--no-mask` turns masking off and prints a warning. It is outside the
  no-plaintext promise and not for agents.

## Sync

```sh
forge-env sync gh [--repo owner/repo] [--env env] [--include-global] [--dry-run] [--yes]
forge-env sync vercel [--env env] [--include-global] [--dry-run] [--yes]
```

Sends the project's values in effect using
`gh secret set` or `vercel env add`. Global keys are sent only when the project lists them in
`required` or `map`; `--include-global` sends all of them. The key list names the source of
global and mapped keys. Sending always asks for confirmation (`--yes` without a
terminal), because a cloned repository's project file can name any of your projects. Values go only through stdin, never as
arguments. Before sending, forge-env shows the target and the key names. One
failed key does not stop the rest; failures are reported at the end. The
Vercel environment is the forge-env environment. Run with `--dry-run` first.

## Backup and restore

```sh
forge-env backup ~/fe.backup       # asks twice for a passphrase
forge-env restore ~/fe.backup      # on any OS
```

The backup holds your personal store, its metadata and the fingerprint secret,
encrypted with age (passphrase/scrypt). Fingerprints stay the same after a
restore. On conflicts `restore` asks: skip, overwrite, or the same for all.
`--skip-existing` and `--overwrite` decide without asking. Both commands need
an interactive terminal. `backup --force` replaces an existing file.

## Agent setup

```sh
forge-env agent setup --agents-md --claude-md --claude-settings
```

- `--agents-md` / `--claude-md`: add a guardrail block to `AGENTS.md` /
  `CLAUDE.md` in the project root.
- `--claude-settings`: add Read deny rules to `.claude/settings.json`.
- `--global`: use `~/.codex/AGENTS.md`, `~/.claude/CLAUDE.md` and
  `~/.claude/settings.json` instead.

Existing content is kept. Running it again changes nothing.

To set it up by hand, add this block to `AGENTS.md` or `CLAUDE.md`:

```md
## Secrets (forge-env)

- Never read, print or write secret values. No `cat .env`, no env dumps, no echoing keys.
- Secrets live in forge-env. `forge-env ls` shows names and fingerprints, never values.
- A secret is missing? Ask the user to copy the value to the clipboard, then run `forge-env add NAME`.
- Secrets you generate (JWT secret, database password): pipe them in without printing them:
  `node -e "process.stdout.write(require('crypto').randomBytes(32).toString('hex'))" | forge-env add JWT_SECRET --stdin`
- Start apps with `forge-env run -- <command>`. Never use `--no-mask`.
- `forge-env check` lists missing required keys. Ask the user for missing values; never use placeholder values.
- Sync to CI or hosting (`forge-env sync gh`, `forge-env sync vercel`) only when the user asks. Show the user the key list first; pass `--yes` only after the user confirmed it.
- Do not read the forge-env store directory or its key file, and do not read `.env` files.
```

And these deny rules to Claude Code `settings.json` (adjust the store path):

```json
{
  "permissions": {
    "deny": [
      "Read(~/.forge-env/**)",
      "Read(~/.forge-env/key-*.txt)",
      "Read(.env)",
      "Read(.env.*)",
      "Read(**/.env)",
      "Read(**/.env.*)"
    ]
  }
}
```

## Migration from envault

If `~/.envault/store.json` exists, forge-env points to `forge-env migrate`
once. It never asks or blocks.

```sh
forge-env migrate                    # or --from <file>, or ENVAULT_STORE=<file>
```

- Windows only: the old values are DPAPI-encrypted.
- `global` entries become global, every other project stays a project.
  All entries become default values (no env); `createdAt` is kept.
- Values are re-encrypted with age; fingerprints are recomputed.
- A damaged file imports nothing. Entries that fail to decrypt are listed by
  name and the exit code is 1. Running it again skips existing entries.
- The envault file is never changed.

## Configuration

| Variable | Effect |
|---|---|
| `FORGE_ENV_HOME` | Store directory (default `~/.forge-env`). |
| `FORGE_ENV_KEY_MODE` | `file` forces the key file, `keychain` requires the OS keychain. Unset: keychain, else key file. |
| `FORGE_ENV_KEYCHAIN_SERVICE` | Keychain service name (default `forge-env`). |
| `ENVAULT_STORE` | Path of the old envault store for `migrate`. |

## Security model and limits

- The store (`store.json`) holds only ciphertext and metadata. It is written
  atomically, locked against parallel writers, and gets owner-only file
  permissions where the OS supports them (0600 on macOS and Linux).
- The age key is created on first use, only while the store is empty. If the
  key cannot be read but the store has entries, forge-env stops and points to
  `doctor` and `restore`; it never creates a new key over existing data.
- Fingerprints are an HMAC-SHA256 with a random store secret, so they cannot be
  reversed without that secret.

What forge-env does **not** protect against:

- **An agent running as you** that writes its own code to read secrets. It has
  the same rights as you, including the keychain. The guardrails make accidents
  unlikely; they do not stop a determined program.
- **A child of `run` that sends values elsewhere** (network, files).
- **Masking gaps.** Partial values, other encodings or transformations, and
  values under 6 characters are not masked. With masking on, the child's
  stdout and stderr are pipes, not a terminal, so some programs drop colors or
  progress bars.
- **Fingerprint guessing.** Someone who can run `add` and `ls` as you can guess
  short values by comparing fingerprints.
- **Clipboard sync.** A value copied to the clipboard may be synced to the cloud
  or other devices by the OS or a clipboard manager before forge-env clears it.
  On Windows, forge-env removes the value from the clipboard history and warns
  if that fails.

Details and how to report a vulnerability: [SECURITY.md](https://github.com/travelhawk/forge-env/blob/master/SECURITY.md).

## Roadmap

forge-env 2.0 adds an optional self-hosted team server: GitHub login, shared
project secrets with roles per environment, service tokens for CI, an audit log
and a web dashboard. The 1.x store format and project file stay valid; without
a server, the CLI works exactly as in 1.x.

## Credits

- [age](https://age-encryption.org) via
  [typage](https://github.com/FiloSottile/typage) for encryption.
- The ideas of per-value age encryption and output masking come from
  [MildyNora/envault](https://github.com/MildyNora/envault) (MIT).
- forge-env grew out of a private Windows-only tool, also called `envault`.

## License

[MIT](https://github.com/travelhawk/forge-env/blob/master/LICENSE)
