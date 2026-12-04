---
name: final-report
description: Format and rules of the Builder role's final report - what changed, how it was checked, what is open. Use as the last step of every task, also when the task was interrupted or blocked.
---

# Final report

The report is the last message of the task. The user reads it (often in the Longhall panel or on a phone), so it must be short, concrete and honest.

## Rules

- Language and style as in the role's Communication rules. No introductions or thank-yous.
- Only facts you checked. What you did not run or what did not pass - say so plainly.
- No secrets in the report.

## Format

The `## Report` heading at the start is mandatory: after it Longhall recognizes the end of the order and moves it to review on the board.

```
## Report: <short task title>

**Status:** done | done with notes | unfinished - <reason>
**Branch:** `<branch>` (from `<base>` @ `<base sha>`), commits: `<sha>` <title>, ...

**What I changed**
- `<file>` - <what and why, in one sentence>
- ...

**How I checked**
- `<command>` - <result, e.g. 24 tests, 0 failures>
- ...
- Not run: <what and why> (if applicable)

**Open**
- Push and PR - for the user: `git push -u origin <branch>`
- <decisions made on my own that are worth confirming>
- <unrelated problems found; steps blocked by the role rules>
```

The "Open" section always includes push and PR (the role does not do them). If a role hook blocked a step, say which one and why it was needed.
