# Security policy

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub:
**Security > Report a vulnerability** on this repository
(private vulnerability reporting). Do not open a public issue.

Include the forge-env version, OS, steps to reproduce and the impact. Never
include real secret values; use test values. We aim to answer within 7 days.

Supported versions: the latest 1.x release.

## What forge-env promises

forge-env never writes a secret value to stdout, stderr, logs, error messages,
stack traces or unencrypted files. The only files with secret material are its
own encrypted files: the store, the key file (key-file mode only) and backups.
Automated tests run the commands with known test values and check that
they appear nowhere.

## Threat model

forge-env protects against **accidental exposure**: a coding agent, a log, a
terminal transcript or a screen share picking up a secret because it was
printed or sat in a plain `.env` file.

How:

- **Encryption at rest.** Each value is encrypted with age (X25519). The store
  holds only ciphertext and metadata, no plaintext and no unsalted hash.
- **Key storage.** The age key is created automatically and kept in the OS
  keychain (Windows Credential Manager, macOS Keychain, Linux Secret Service).
  Without a keychain, a key file with mode 0600 is used and reported by
  `forge-env doctor`. A new key is only created for an empty store, so an
  unreadable keychain never leads to a second key over existing data.
- **No values in output.** Commands print names, scopes and fingerprints only.
  `add` reads from the clipboard, stdin or hidden input; `import` reads files
  itself; `sync` hands values to `gh` and `vercel` through stdin only.
- **Masking.** `run` replaces values in the child's output with
  `[REDACTED:NAME]`.
- **No debug output.** forge-env refuses to start while `NODE_DEBUG` is set,
  because Node's debug output can contain values.
- **Fingerprints.** HMAC-SHA256 with a random per-store secret, first 8 hex
  characters. The secret is stored encrypted and travels with backups.
- **Backups.** Encrypted with age using a passphrase (scrypt).
- **Store integrity.** Atomic writes, a lock against parallel writers,
  owner-only permissions where the OS supports them.

## Limits

These are known and not considered vulnerabilities:

- **Agent running as the same user.** An agent that writes and runs its own
  code to read secrets has your rights, including access to the keychain and
  the key file. Guardrails (`forge-env agent setup`) reduce mistakes; they are
  not a sandbox.
- **Exfiltration by a child of `run`.** A program started with `run` gets the
  plaintext values as environment variables and can send them anywhere.
- **Masking is best effort.** forge-env masks the raw value and its Base64,
  Base64URL, hex and URL-encoded forms, its UTF-16LE form, its form in the
  Windows code pages 437, 850 and 1252, and each line of a multi-line value.
  Partial values, other encodings and
  transformations are not detected. Values shorter than 6 characters are not
  masked; `run` names them. `--no-mask` turns masking off with a warning and is
  outside the promise above.
- **Fingerprint oracle.** Anyone who can run `add` and `ls` as you can guess
  short or low-entropy values by storing candidates and comparing fingerprints.
- **Clipboard.** Between copy and `forge-env add`, the value sits in the
  clipboard. Cloud clipboard sync or a clipboard manager may copy it elsewhere
  before forge-env clears it. On Windows, forge-env removes the value from the
  clipboard history and warns if that fails. Use `--prompt` or `--stdin` to
  avoid the clipboard.
- **Programs in the project folder (Windows).** `run` and `sync` start
  programs only from PATH, never from the current directory, and set
  `NoDefaultCurrentDirectoryInExePath=1` for the child. A child that names a
  program by an explicit relative path (`.\build.bat`) still runs it. A
  repository you do not trust can also change what its own scripts do.
- **Key-file mode.** In key-file mode, anyone who can read your files can read
  the key. Protect the store directory like an SSH key.
- **Sync targets.** After `sync`, the values are subject to the security of
  GitHub and Vercel.
