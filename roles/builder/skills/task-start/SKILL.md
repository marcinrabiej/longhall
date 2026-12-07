---
name: task-start
description: Task start in the Builder role - clarification, project exploration, a new git branch and a short plan. Use at the beginning of every new programming task, before you change the first file.
---

# Task start

Goal: know exactly what to do, how the project builds and tests, and be on your own branch with a plan.

## 1. Understand the task

- Write down (briefly) the acceptance criteria: what must work after the change and how you will tell.
- If the task is ambiguous, contradictory or requires a decision that cannot be derived from the code - ask now (AskUserQuestion, 2-4 concrete options, recommended one first). Do not ask about what you can find out from the repo yourself.
- If the task requires something the role forbids (push, deploy, production, sending) - do the allowed part and plan the rest as an "Open" item in the report.

## 2. Learn the project

In parallel, read-only:

- `CLAUDE.md` in the root and in the subdirectories the task touches (project rules are binding, except for the role's prohibitions).
- `README*`, `CONTRIBUTING*`, build files: `package.json`, `pyproject.toml`, `requirements*.txt`, `Makefile`, `build.gradle*`, `pom.xml`, `go.mod`, `Cargo.toml`, CI config (`.github/workflows/`, `.gitlab-ci.yml`).
- The code the task touches and its tests. How similar functions and tests look in the project.
- Git state: `git status --short`, `git branch --show-current`, `git log --oneline -10`, `git remote -v`.

## 3. Check the repo state

- **Longhall worktree** (`git rev-parse --show-toplevel` ends with `.longhall-worktrees/<name>`): the role's worktree rule applies. A detached HEAD (`git branch --show-current` is empty) is normal: create a branch from here (step 4). Do not remove the worktree (`git worktree remove`) - Longhall cleans up after the order is closed.
- A session without a worktree in a repo where other sessions may work (e.g. a long-running session of the user in the same directory): do not switch the main directory's branch without need; if you must work on a new branch and the directory has someone else's uncommitted changes - ask.
- No git repo: ask whether to create one (`git init`) - do not create it yourself in someone else's directory.
- Someone else's uncommitted changes, a merge/rebase/cherry-pick in progress: stop and ask. Do not stash, reset or commit someone else's changes.
- You are on the main branch (main, master, origin's default branch) or on the detached HEAD of a Longhall worktree: create a new branch from here.
- You are on a different branch that is not yours: ask whether to build on it or from the main branch (unless the task says so explicitly).
- Do not run `git pull` and do not change the main branch. `git fetch` (read-only) is allowed if you need the current remote state.

## 4. Create the branch

- Name: the convention from the project's CLAUDE.md (e.g. with a ticket number), otherwise `builder/<short-description-kebab-case>`, e.g. `builder/email-validation`.
- `git switch -c <name>`; check `git branch --show-current`.
- Remember the base branch and its commit (`git rev-parse --short HEAD` before creating) - they go into the report.

## 5. Plan

- 3-7 steps: which files you will change, which test you will add, how you will verify (test and build commands).
- Well-defined task - show the plan in one short message and keep going without waiting.
- The plan contains a choice that changes the outcome (e.g. two sensible approaches, a public API change, a new dependency, a data migration) - ask before implementing.
