# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and the project uses [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.0.0] - 2026-12-06

First public release of forge-env, the successor of the private `envault` tool.

### Added

- Encrypted store: age (X25519) per value, key in the OS keychain, created
  automatically for an empty store. Key-file fallback (0600) without a
  keychain. Atomic writes, lock file, versioned format.
- Keyed fingerprints (HMAC-SHA256 with a store secret).
- `add` from clipboard (cleared, removed from Windows clipboard history),
  `--stdin` or `--prompt`.
- `import` for dotenv files and the clipboard, including quoted multi-line
  values.
- `ls`, `rm`, `mv` with global and project scope and environments.
- Project file `.forge-env.json` with required keys and name mapping; `init`,
  `check`, `map`, `status`.
- Resolution order: project + env, project, global + env, global.
- `run` without a shell, with required-key check (exit 3), exit code
  passthrough and output masking (raw, Base64, Base64URL, hex, URL-encoded).
- `sync gh` and `sync vercel`, values via stdin only, `--dry-run`; global keys only when the project lists them (`--include-global` for all); always asks before sending (`--yes`).
- `backup` and `restore` with an age passphrase.
- `doctor` for key mode, store, format, project file and tools.
- `migrate` from envault (Windows, DPAPI) with a one-time hint.
- `agent setup` for AGENTS.md / CLAUDE.md guardrails and Claude Code deny
  rules.
- `--json` for `ls`, `check`, `status` and `doctor`.

[Unreleased]: https://github.com/travelhawk/forge-env/compare/v1.0.0...HEAD
[1.0.0]: https://github.com/travelhawk/forge-env/releases/tag/v1.0.0
