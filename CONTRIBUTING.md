# Contributing to Longhall

Longhall is an independent, self-hosted project in active development. Small fixes, reproducible bug reports and documentation improvements are welcome. Discuss substantial changes in an issue before investing in an implementation.

## Development setup

Use macOS or Linux, Node.js 24, npm and git. Install tmux for agent integration work. Each package has its own lockfile; use `npm ci`. Run commands from the repository root unless shown otherwise.

```bash
for package in collector agent server web mcp; do
  (cd "$package" && npm ci && npm run build) || exit 1
done
```

The agent build copies `collector/dist/collect.mjs`, so build the collector first. The server imports collector and agent source files, and its integration tests launch the built agent. Build the agent before running server tests and keep the full checkout available. The [README](README.md#quick-start) explains how to run a local installation.

## Make and verify a change

1. Create a branch for one coherent change. Preserve unrelated work already in the checkout.
2. Follow the surrounding TypeScript conventions. Backend modules use `.mts`; the panel uses React and `.tsx`. Keep user-facing text and documentation in English.
3. Add or update tests when behavior changes. Explain contract or configuration changes in the relevant package README and [architecture](docs/architecture.md).
4. Run the affected packages' checks. For a change spanning packages, run all of these:

   ```bash
   npm --prefix collector test
   npm --prefix agent test
   npm --prefix server test
   npm --prefix mcp test
   npm --prefix web test
   npm --prefix web run build
   node --test roles/builder/hooks/guard.test.mjs
   ```

5. Open a pull request describing the problem, the resulting behavior and what you tested. Mention checks you could not run. Keep unrelated formatting and dependency changes separate.

The GitHub workflow runs package tests and builds on Node.js 24. Agent and server jobs also run on macOS. A local pass does not establish that a change has been deployed or tested against live coding tools.

## Live and end-to-end tests

For `mac/` changes, run `swift test` in that directory and build the app with `mac/scripts/build-app.sh`. The default Swift tests use disposable child processes and sockets. Real launchd tests require explicit opt-in (`LONGHALL_LAUNCHD_IT=1`); do not use the real app or services for routine verification. See [mac/README.md](mac/README.md).

The default package suites use fixtures and fake peers. Tests under `e2e/` use a running hub, SSH and real coding CLI sessions; they can consume provider usage and change test machines. Run them only against your own disposable test setup. Configure the targets with [e2e/e2e.example.env](e2e/e2e.example.env) and follow [e2e/README.md](e2e/README.md). Live E2E is not part of the default GitHub workflow.

## Protect private data

Keep configuration in `~/.config/longhall/` and runtime data in `~/.local/state/longhall/`. Never commit tokens, login links, cookies, SSH keys, databases, real transcripts, customer information or screenshots of private sessions. Use `example.com`, synthetic names and made-up data in fixtures. Intentionally fake credentials in redaction tests must remain clearly identifiable as test data.

Before submitting, inspect `git diff --cached`, including filenames. `.gitignore` protects untracked files only and is not a secret scanner. Do not attach raw Playwright traces or logs without reviewing them. Report vulnerabilities using [SECURITY.md](SECURITY.md), rather than a normal issue.

## Releases

- The maintainer releases Longhall from `main`. Every release has a version `X.Y.Z` (before 1.0 a minor version may change interfaces), a `vX.Y.Z` tag, a GitHub Release with its CHANGELOG section, and the same build on longhall.ai, where `longhall update` and new installs pick it up.
- Regular releases: once a week, on Monday (Central European Time), with everything merged to `main` and green in CI by then.
- Fixes for security issues and serious bugs are released as soon as they are ready, outside the weekly rhythm.
- A pull request is merged after a maintainer's review with CI green, and ships with the next release. Add a line for it under `## Unreleased` in CHANGELOG.md.
- Work on a branch of your fork and open the pull request to `main`; there are no release branches for contributors.

## Licensing and conduct

Contributions are made under the project's [Apache 2.0 license](LICENSE). Retain third-party notices when bringing in code or assets. Participate according to the [Code of Conduct](CODE_OF_CONDUCT.md).
