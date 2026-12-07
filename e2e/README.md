# Longhall - end-to-end tests

Playwright with headless Chromium against a real Longhall panel. The specs create their own test sessions (Haiku, effort low) in dedicated test directories and end them at the end; existing sessions are only read.

## Offline panel tests (no hub)

`offline/formcard.mjs` (0.18.12) serves the built panel (`web/dist`) and answers its API and live connection itself, using a made-up machine, session and requests. Nothing reaches a hub, an agent or a real session. It runs headless in Chromium and WebKit and covers the question and permission card: dictation as a composition, growing fields, the default Deny, drafts across a reload, the card staying until the hub confirms, and a decision Claude Code did not take; since 0.23.4 also the status line under a docked form and answering a question on another model (the pending choice, the request body, the three failure modes, the old behaviour without the agent feature). Run `cd web && npm run build && cd ../e2e && node offline/formcard.mjs`. To use another Playwright install, set `LONGHALL_PW=/path/to/playwright/index.js`. To run one engine, set `LONGHALL_OFFLINE_BROWSERS=chromium`.

`offline/routinelimits.mjs` (0.22.0) works the same way for a routine's usage limits: a session routine with only the legacy threshold shows one rule row, "Add limit" with a stop value and the retry hours saves `limitRules` and `limitRetryHours` without the legacy fields (the exact body is checked), inline validation and the hub's 400 message, a routine with two rules, a pending retry and a `stopped (limit)` run, the order routine dialog, and no horizontal scroll at 390 px. `LONGHALL_OFFLINE_SHOTS=/dir` saves screenshots of the block (desktop dark, phone).

`offline/library.mjs` (0.19.0, rebuilt in 0.23.0) does the same for Armory > Library with a made-up library (a Private section, one shared section, a project folder): sections, Skills and Roles, search, the skill detail (WHERE IT GOES with its role rows, TOOLS, copies) and the role detail, controls not wired yet stay disabled and the deploy bar hidden, "Source: node mappings" to "Use bindings.json" (preview, confirm, the exact POST bodies, then "Source: bindings.json"), a refused preview and a refused confirm, an agent too old, an invalid file, the Visibility block (an offline machine, save snapshot with its body, compare and its differences), and no horizontal scroll at 390 px. Since the editing slice (W2) the made-up hub also applies the edits and records every request body: grid cells post exactly the expected `set` ops with the bindings hash, a project row added in each mode, the mode switched, a row removed, a tool switch, a stale hash ("Changed elsewhere, reloaded") and a refusal next to the grid; role rows of the table ticked and unticked, the role's Add skill and remove with the design's chips; Edit SKILL.md (save body, stale hash keeps the edit, discard guard, focus back); the pending dot, chips, bar and drawer, Deploy to all linked places with a failing machine and with a stale pending hash; Prepare branch with the instruction and Copy, Accept into library; Import from a project folder, a machine (replace) and git (licence warning, refusal); Connect to library; node mappings lock editing with the pointer; the old Skills screen points to Library when bindings.json is the source. `LONGHALL_OFFLINE_SHOTS=/dir` saves screenshots in Chromium (desktop dark and light, phone; a skill and a role selected; W2: `w2-*` for the skill with place states, the role, the editor, the import preview, the deploy drawer and a prepared branch). Since 0.23.3 (contract C1, artificial delays on the library and pending routes): the first-load skeleton, the screen usable before the pending list arrives, a grid tick that flips at once and rolls back on a refusal, no second library read after a write, Refresh with `fresh=1` for both reads, the age line from `cachedAt`, role rows under All projects and under their project (exact `role-skills` bodies), a role's Project (exact `role-project` body, the role moves under the project, the Roles list groups), the copy actions (Show differences, Take this version into the library, Replace with the library version with a refused tracked copy) and the old Skills screen reusing the library's source; `c1-*` screenshots. Since 0.23.4 (contract C2): the file viewer and the editors in the large modal (width at 1440 px, full screen at 390 px, Escape, focus), the differences side by side and unified with nothing clipped, a state label and contained buttons on every copy row, Remove from this project (dry-run dialogs, the commit option, exact bodies, the `MANAGED` refusal), the Built-in group (View prompt, Customize, Customize this skill, a local addition) and role prompt editing with Replace the base prompt and the role settings; `LONGHALL_OFFLINE_SHOTS_C2=/dir` saves `c2-*` screenshots.

## Configure

Copy `e2e.example.env` to `~/.config/longhall/e2e.env` (or point `LONGHALL_E2E_ENV` at another file) and fill in your targets. Variables from the process environment override the file.

| variable | meaning |
| --- | --- |
| `LONGHALL_URL` | panel URL from this machine (default `http://localhost:8740`, e.g. through an ssh tunnel) |
| `LONGHALL_E2E_HUB_SSH` | ssh args to reach the hub where `longhall-server` runs, e.g. `-i ~/.ssh/key dev@hub.example`; empty = the hub is this machine |
| `LONGHALL_E2E_MACHINE` | remote test machine name in the panel (assumed to be the hub: git and file checks run there over ssh) |
| `LONGHALL_E2E_LOCAL_MACHINE` | name of the machine running Playwright |
| `LONGHALL_E2E_TEST_DIR` | test dir on the remote machine (`~` is expanded there) |
| `LONGHALL_E2E_LOCAL_TEST_DIR` | test dir on this machine |
| `LONGHALL_E2E_SHOTS_DIR` | screenshots (default `e2e/screenshots`, gitignored) |
| `LONGHALL_E2E_PROTECTED_SESSIONS` | comma list of tmux sessions that must never be touched |
| `LONGHALL_E2E_BOOTSTRAP_USER`, `LONGHALL_E2E_BOOTSTRAP_KEY` | ssh user and key path on the hub for the "Add machine" test |
| `LONGHALL_E2E_UNMANAGED_SESSION_NAME` | optional: an existing unmanaged tmux session on the remote machine that read-only tests may open |
| `LONGHALL_E2E_REAL_REPOS` | optional: comma list of absolute repo paths on the remote machine for the opt-in plan-mode test |
| `LONGHALL_E2E_INSTALL_DIR` | optional: Longhall install dir on the hub (default `~/.local/share/longhall`) |
| `LONGHALL_E2E_CODEX_MACHINE` | optional: machine with a 0.11.0+ agent and Codex installed (default `LONGHALL_E2E_LOCAL_MACHINE`) |
| `LONGHALL_E2E_CODEX_DIR` | optional: directory on that machine for NEW throwaway Codex threads (live test only) |
| `LONGHALL_E2E_CODEX_MODEL` | optional: the cheapest Codex model for the live test (e.g. a "luna" model from the new session dialog) |
| `LONGHALL_E2E_CODEX_LIVE` | `1` = run the one live Codex turn (uses the Codex weekly limit); default off |

A test whose settings are missing is skipped with the name of the variable it needs.

## Run

```bash
cd e2e && npm ci && PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium
npm run list                  # compile and list the specs (no login, no browser)
npm test                      # all specs
npm test -- ui2               # one spec
npm run screens               # English screenshots of the main views (en-*.png)
FIX_TARGET=local npm test -- fixes        # TUI dialog specs on the local machine
BOARD_REAL_REPOS=1 npm test -- board      # include the read-only plan-mode test in real repos
```

`global-setup.ts` logs in with a one-time link (`server.mjs login-link --hours 1` on the hub) and stores the cookie in `.auth/state.json`. `LONGHALL_E2E_SKIP_SETUP=1` skips the login and reuses the existing state.

| spec | covers |
| --- | --- |
| `longhall.spec.ts` | tree, unmanaged session (read-only), a remote test session: permissions (allow, deny with a reason), question, live effort/mode, restart with a model change, session usage, end; a local test session; usage page, audit log, phone layout, directory MCP panel |
| `board.spec.ts` | dispatcher test session with the Longhall MCP creates and starts a Builder order; permissions from the panel, worktree, report -> To review, close -> Done; opt-in read-only plan mode in real repos |
| `phase5.spec.ts` | a Longhall routine (create, run now, report, disable, delete), "Add machine" bootstrap, browser notifications for a permission request |
| `fixes.spec.ts` | TUI dialog banner after an expired request, terminal draft after an interrupt, plan approval with a mode choice, a session without Longhall hooks, usage page load time |
| `dock.spec.ts` | the answer form in the session's dock (0.16.5), on desktop and phone width: in place of the input box, folds on scrolling up with the picked answers kept, pin, "Write a message instead", answer |
| `reload.spec.ts` | hard reload with the live connection held back: no rotating element while connecting or in the first 600 ms, frames of the reload recorded (read-only) |
| `xsession.spec.ts` | messages from other Claude sessions (delivered and queued) as folded cards with the sender, the whole text on a tap; desktop and phone width (the two messages are added to a throwaway session's history in the browser) |
| `dispatcher.spec.ts` | the dispatcher's Codex full access switch in Settings (on the board until 0.16.26): off by default, a confirmation before turning it on (the hub API answered in the browser) |
| `routines-dispatcher.spec.ts` | routines managed by the dispatcher (0.16.26): the Settings switch "Dispatcher: manage routines" (off, a confirmation before on), a made-up routine with pending dispatcher changes - the approval card (allow rules added, variables before / after), phone width without horizontal scroll, Approve with a confirmation sending the version on screen (the hub API answered in the browser) |
| `sidefoot.spec.ts` | the sidebar footer (Settings first, 0.16.27) in one row at sidebar widths 220-420 px, no label cut, a tooltip on every item (read-only) |
| `undeployed.spec.ts` | undeployed armory changes: the count on Armory, on the node chip, the "not deployed" box opening the read-only deploy preview (the pending list answered in the browser) |
| `permissions.spec.ts` | Claude Code's `/permissions` in the terminal card (0.16.23): a settings screen, not a permission request - tabs switched with ←/→, rows reached with ↑/↓ and Enter (never a digit), a rule typed from the panel, the search box, "Recently blocked" asks before Enter, Esc closes. The screens are the agent parser's readings of `agent/test-fixtures/screens/permissions-*.ansi` (build the agent first), made up in the browser, the keys caught there; one idle test session |
| `ended-menu.spec.ts` | the session panel's "more" menu for ended sessions (0.16.25): a closed Codex thread's menu opens inside the panel with Reopen and Log; an ended Claude Code session and another client's Codex thread have no menu; a live Codex thread keeps Clear, Close and Restart (made-up sessions in the browser, the restart call caught) |
| `menus.spec.ts` | Claude Code's full-screen menus in the terminal card (0.16.28): `/mcp` server menu with Reconnect, `/model` (Enter asks first, "s" button), `/config` tabs, `/resume` (Enter asks first), the project MCP servers prompt; the routine page's save bar (what is missing, a refused create stays). Parser readings of the fixtures, made up in the browser, keys and the create caught; one idle test session |
| `scroll.spec.ts` | the conversation keeps its scroll position: A -> B -> A at the bottom, higher up and a little above the bottom; a session not seen in the tab (after a reload) opens at the bottom; desktop and phone width (read-only, a made-up history in the browser) |
| `ui2.spec.ts` | tree hover and collapse state, tool call groups, compact session settings, usage in limit periods, prompt cache banner (read-only) |
| `screens.spec.ts` | English screenshots of the main views and dialogs (read-only) |
| `codex.spec.ts` | Codex (0.11.0), read-only by default: tool badges and filter in the tree, a foreign Codex thread opened read-only, the Codex weekly limit meter with its as-of time, the Codex section of the armory inventory, the Codex fields of the new session dialog; with `LONGHALL_E2E_CODEX_LIVE=1` one live turn on a new throwaway thread (approval card denied) |
| `canon.spec.ts` | one canon for all tools (0.12.0) on a throwaway node (second agent instance on a throwaway HOME with Claude Code, Codex and Antigravity configs and a fake token) and a throwaway armory: Layers tool switch with the Antigravity preview (Claude-only block left out), MCP tab (adoptable servers, adopt dry run with the token moved to the node's store, adopt from Claude and Codex, conflict, take over, deploy to Codex and Antigravity), per-tool skills; the page never shows the token; live node read-only screenshots of the MCP tab and Codex layers |
| `armory.spec.ts` | armory views on a throwaway node (a second agent instance on a throwaway HOME in the test dir, attached by socket) and throwaway armories: inventory (also a live node, read-only), differences, layers editor with the preview diff, enroll and deploy, drift (accept into canon, overwrite with canon), skills (mapping, adopt), settings fragments, learned approvals, teams (mapping preview, invitation form, member removal), history; everything removed at the end |

## Safety rules

- **The user's own computer is not loaded while they work** (0.16.12). Its agent serves their sessions, and e2e runs on it coincided with missed pings. Tests that only need some real idle session put it on the remote test machine (`sessionTarget()` in `env.ts`), whose agent sits next to the hub. Tests that need the local machine itself (`longhall.spec.ts` test 11, `FIX_TARGET=local`, the live Codex test on the local machine) skip Monday to Friday from 8:00 to 20:00 local time. `LONGHALL_E2E_FORCE=1` runs them anyway. Tests on made-up data run any time.
- Test sessions run only on cheap models (Haiku, effort low; Sonnet only where a spec says so) and only in the test directories; every spec ends what it created.
- **No test puts anything into the user's "Waiting for you"** (0.16.10). A real permission request, question, plan or terminal dialog of a test session shows on every panel and phone of the user, and the user may answer it. Cards and dialogs are made up in the test browser with `fake.ts` (`fakeLive`: added to the live connection's messages, the panel's answers caught before the hub) and the specs check what the panel sent. Test sessions that do real work run without asking: allow lists (`--allowedTools`, the demo repo's `.claude/settings.json`) or disallowed tools. A real request that still appears is denied at once through the API and fails the test (`noRequests` in `board.spec.ts`). The path from the terminal to the hub (hooks, dialogs read from the screen, keys sent back) is covered by the agent's and server's unit tests.
- Codex: existing Codex threads (Codex Desktop, TUI, `codex exec`) are only read; the live test creates one new thread in `LONGHALL_E2E_CODEX_DIR` with the model from `LONGHALL_E2E_CODEX_MODEL`, low effort, a read-only sandbox and the `untrusted` approval policy, asks for a plain reply without commands and denies a made-up approval card.
- Unmanaged sessions and real repos are only read; the real-repo test checks that commit, branch, tree state and worktrees are unchanged.
- Every spec snapshots `tmux ls` on the hub and locally at the start and asserts that each protected session still exists, with the same creation time, at the end. Specs never open or touch protected sessions.
- `screens.spec.ts` and `ui2.spec.ts` never submit dialogs, send messages or answer permissions.
