---
name: verification
description: Finds and runs the current project's tests, build, lint and typecheck and evaluates the result. Use after every significant code change and always before the diff review and the final report in the Builder role.
---

# Verification

Goal: have proof that the change works and breaks nothing, with exact commands and results for the report.

## 1. Find the commands

Sources in order (the first one that gives an answer wins; CI tells what really has to pass):

1. The project's `CLAUDE.md` (sections about tests, build, running).
2. `README`, `CONTRIBUTING`.
3. Scripts: `package.json` (`test`, `build`, `lint`, `typecheck`, package manager from the lockfile: `package-lock.json` -> npm, `pnpm-lock.yaml` -> pnpm, `yarn.lock` -> yarn), `Makefile`, `pyproject.toml` (pytest, ruff, mypy), `tox.ini`, `./gradlew test`, `./mvnw test`, `go test ./...`, `cargo test`.
4. CI config (`.github/workflows/*.yml`, `.gitlab-ci.yml`).

Missing dependencies (e.g. no `node_modules`, `.venv`): install them with the project's command (`npm ci`, `pip install -r ...` in a virtual environment) if it is a plain local install. Do not install anything globally and do not change lock files without need.

## 2. Run

- Narrowest scope first: tests for the files you changed (e.g. `npx vitest run src/x.test.ts`, `pytest tests/test_x.py`).
- Then the full set: tests, build, lint, typecheck - everything the project has that can run locally in reasonable time. Long commands in the background or with a timeout.
- Do not run anything that touches production or external services with real data (deploy, migrations on a real database, E2E tests against production, scripts with "prod" in the name or config). Tests that need real secrets or services - skip them and describe that in the report.

## 3. Evaluate the result

- Green: note the command and the numeric result (e.g. `npm test` - 24 tests, 0 failures).
- Red because of your change: fix the code (not the test), run again.
- Red, but the failure existed before: establish that from the error text and history (`git log`, `git diff <base>...HEAD`); if in doubt, run that test on the base branch in a separate `git worktree` outside the repo and remove the worktree afterwards. Do not silently fix other people's bugs - describe them in the report.
- Never weaken tests, add skip/xfail, change coverage thresholds or use `--no-verify` to get a green result.

## 4. Project without tests

- If the project has test infrastructure but no test for the code you change - add a test in the project's style.
- If there is no test infrastructure at all - do not introduce a new framework without asking. Check the change by hand (run the function, CLI, endpoint locally) and describe how in the report.

## 5. Record for the report

For each command: the exact command, the result (test counts, failures, warnings), and what was not run and why.
