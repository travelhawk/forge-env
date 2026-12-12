# Contributing

Thanks for helping. Bug reports, fixes and small focused features are welcome.
For larger changes, open an issue first.

## Setup

Requires Node.js 20 or newer.

```sh
npm ci
npm run typecheck
npm run build
npm test
```

The CLI lives in `packages/cli` (TypeScript, ESM, built with tsup, tested with
vitest). Each command is one file in `src/commands/` with a `register(program)`
function; shared logic is in `src/core/`.

## Rules

- **Never print a secret value**, not in output, errors, logs or tests. Every
  command test checks its output with `expectNoLeak()` (test/helpers.ts).
- **Never touch your real store in tests.** Use the `useTempHome()` helper. It
  sets `FORGE_ENV_HOME` to a temp directory and `FORGE_ENV_KEY_MODE=file`. For
  manual runs do the same:
  ```sh
  FORGE_ENV_HOME=/tmp/fe-try FORGE_ENV_KEY_MODE=file node packages/cli/dist/index.js ls
  ```
  If you must test the OS keychain, set
  `FORGE_ENV_KEYCHAIN_SERVICE=forge-env-test-<random>` and remove the entry
  afterwards.
- No new runtime dependencies without discussion. No custom crypto.
- English only in code, output and docs. Keep output short.
- Add a line to `CHANGELOG.md` under `Unreleased`.

## Pull requests

- One topic per PR, with tests.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org)
  (`feat(cli): ...`, `fix: ...`, `docs: ...`).
- CI runs typecheck, build and tests on Windows, macOS and Linux with Node 20,
  22 and 24. It must be green.

## Releasing (maintainers)

1. Move the `Unreleased` entries in `CHANGELOG.md` to a new version with date.
2. `npm version <major|minor|patch> -w packages/cli`, then `npm install --package-lock-only`.
3. Commit, push, wait for green CI on master.
4. Tag `vX.Y.Z` and push the tag. The release workflow tests, publishes to npm
   with provenance (trusted publishing, no token) and creates the GitHub release.
