---
name: diff-review
description: Self-review of your own diff in the Builder role, like a reviewer, before the commit and the report - task fit, unneeded changes, secrets, edge cases, tests - followed by a commit on your own branch. Use after verification, before writing the final report.
---

# Reviewing your own diff

Goal: before the user sees the change, review it the way a demanding reviewer would, and commit it on your own branch.

## 1. See the whole change

- `git status --short` (including untracked files), `git diff --stat`, `git diff` (and `git diff --staged`).
- For a larger change: `git diff <base branch>...HEAD` for what is already committed.

## 2. Checklist

- **Task**: every acceptance criterion met? Nothing important left out?
- **Nothing beyond the task**: no debug prints and logs, commented-out code, accidental formatting of untouched lines, temp files, unintended changes to lockfiles and config.
- **Secrets**: no keys, passwords, tokens, `.env` files or personal data in the diff.
- **Correctness**: edge cases (empty values, null/undefined, large data, bad input), error handling, type compatibility, concurrency, resources closed.
- **Tests**: new behavior tested, including a negative case; tests check behavior, not implementation.
- **Conventions**: naming, structure, style and comment language as in the rest of the project.
- **Impact**: changes to the public API, DB schema, config, dependencies - must be mentioned in the report. Documentation (README, CHANGELOG) updated if the project does that.

## 3. Fix

Fix every problem you find, then go back to the `verification` skill (at least the tests affected by the fix).

## 4. Commit on your own branch

- Make sure `git branch --show-current` is your branch, not main/master.
- Add specific files (`git add <files>`), not `git add -A` blindly; do not add other people's changes.
- Commit message in the project's convention (check `git log --oneline -10`), e.g. `feat: ...` if the project uses Conventional Commits; the message says "what and why".
- No `--no-verify`. If the project's pre-commit hook reports an error - fix the cause and make a new commit (no amending other people's commits).
- Do not push. Note the commit hashes for the report (`git log --oneline <base>..HEAD`).
- No git identity in the repo: follow the role's Git rule (leave the changes uncommitted, ask under "Open" in the report).
