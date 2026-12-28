# Changelog

## 0.29.9

- Panel: an image attached to a message leaves the input box as soon as the message is sent, together with the text, and shows in the pending message in the conversation. Before, the image stayed in the box until the hub confirmed the send: usually a second or two, but on a slow link a minute and more, with the text already gone, which looked like an image that was never sent. A refused send puts the image back in the box with the text. The image is still kept until the send is confirmed, so a page reload during the send brings it back as a draft. Claude Code, Codex and Antigravity sessions; the phone view already worked this way.

## 0.29.8

A link that loses packets or is busy no longer looks like a broken Longhall. Before, a few seconds of delay on the tunnel made the Mac app cover the panel with "tunnel down" and reload it, the hub marked the machine offline and failed the calls in flight, and the steady traffic of full snapshots kept the one shared connection busy enough to cause exactly that.

- Mac app: a hub that answers slowly is "slow", not "down". An answer that takes more than 4 s turns the menu bar dot orange ("The hub answers slowly") and the panel stays open; the next looks wait up to 15 s. The full-window notice and the panel reload come only after three looks in a row without an answer (about 34 s) while the tunnel reports "up", or at once when the tunnel itself reports that it is down. Before, two answers slower than 4 s were enough.
- Hub: the connection to an agent closes after three missed pings in a row with nothing else from the agent (about 40 s of silence), not two. A stalled link that carried on after 20-30 s was closed, every call in flight failed and the machine showed as offline.
- Agent and hub: the hub's poll of the session list (`sessions.list`, every 3 s) and the periodic usage records (`usage.report {raw}`, every 10 min) travel as changes. The hub sends `delta: true` and the token of the last answer it applied (`since`); the agent answers with the sessions that changed (`{delta, token, ids, changed}`) or with steps over the previous record list (`{delta, token, since, recordSteps, rateLimitSteps}`), and with the full answer when it does not know the token (first call, restart, another range). Measured on a machine with 42 listed sessions and 90,000 usage records: the session list went from 89 kB per poll to the changed sessions (usually none or one, under 2 kB), the usage records from 33 MB per call to about 50 kB. An older agent ignores the new parameters and answers in full; an older hub never sends them. The hub now keeps each machine's records of the periodic range in memory between calls.
- Panel: machine snapshots on the WebSocket travel as changes. After the hello the panel sends `{type: "deltas"}`; from then on a change of a machine comes as `machine.delta` with the small part of the node, the directories that are new or different and, when it changed, their order, against the revision the panel holds. A panel that holds another revision gets the whole node (`machine` with `rev`), and one that cannot apply a delta asks for it (`{type: "resync", machine}`). Clients that do not ask (an older phone app, scripts) get the full `machine` frames as before. Measured before: an idle open panel received 54 kB about every 2 s (about 90 MB per hour), nearly all of it directories that had not changed.
- Panel: the count of routines awaiting approval comes from `GET /api/routines/awaiting` (a number) and is fetched once for the sidebar and the waiting page together, every 2 min and 1.5 s after a burst of notifications. Before, each of the two fetched the whole routine list (over 100 kB) on every notification.
- Panel: the order list is not downloaded again when it did not change. JSON answers to GET above 1 kB carry an `ETag`; the panel sends it back with the order list after a reconnect and the hub answers 304 without the body. Answers stay `no-store`; the panel keeps the list in memory only.
- Panel: a slow link gets more time before the live connection is dropped and set up again: 15 s for the WebSocket handshake (was 8 s) and 10 s for the probe when the tab comes back (was 5 s). Every drop costs a new handshake, the whole tree and the lists again.

## 0.29.7

- Limits and costs: Claude Opus 5.6 (`claude-opus-5-6`) and Claude Sonnet 5.6 (`claude-sonnet-5-6`) are in the limit weights and the API price list: Opus 5.6 $4/$20 per million tokens (cache reads $0.20, fast mode 2x) and model factor 0.6 like Opus 5.5, Sonnet 5.6 $2/$10 (cache reads $0.10) and factor 0.4. Before, their usage counted with the default factor 1.0 (Sonnet 5.6 2.5 times too much toward the weekly limit estimate) and had no cost. The factors are priors until calibrated.
- Models: the `/model` menu of Claude Code 2.1.355 with Opus 5.6 and Sonnet 5.6 is read like the earlier ones, so switching a session to `claude-sonnet-5-6` or `claude-opus-5-6` from the panel picks the 5.6 row; the example model name in the panel is `claude-sonnet-5-6`.
- Panel: a model with the 1M context window suffix is named "Sonnet 5.6 1M" (`claude-sonnet-5-6[1m]`); before, "Sonnet-5-6 1M".

## 0.29.6

- Sessions: a session whose conversation Claude Code compacts in the middle of a turn stays "working". The compaction starts the session again from Claude Code's point of view (`SessionStart` with source `compact`), and the agent took that for a new idle session until the turn ended: the panel showed neither the working marker nor the command in progress, and a session running a long command looked stuck. A compaction now keeps the state and the start time of the session.
- Conversation: the folded line of tool calls names the call in progress, as soon as it starts, with how long it has been running ("Bash: grep -rl … 1:17"). Before, a long command showed nothing until it ended.

## 0.29.5

- Conversation: a subagent report that Claude Code opens with an authorship notice (`<artifact-content-authored-by-others/>` and a sentence about content written by others) is a "subagent report" line with the first line of the report. Before, it was labelled "agent message" and showed the notice tag as its text.

## 0.29.4

- Conversation: a long subagent report is a quiet "subagent report" line too. The agent sends at most 4000 characters of a queued message and marks the cut ("… [+3884 chars]"), so a long report lost its closing `</agent-message>` tag and 0.29.3 still showed it as a queued message from you - about two thirds of all reports. A harness notice cut this way is now recognised without its closing tag.

## 0.29.3

- Conversation: the report of a subagent (Claude Code's "[Subagent hand-back]") and a message from another agent of the session no longer show as a message from you. When the session was working, Claude Code queued them as an `<agent-message from="...">` prompt; the panel recognised such notices only without attributes in the tag, so the whole report appeared in a user bubble. Now it is a quiet system line - "subagent report" or "agent message" - with the first line of the report, like a finished background task. Messages you type while the session works are shown as before.

## 0.29.2

- File preview: the panel also shows the configuration of the agents - `~/.claude` (settings, `CLAUDE.md`, skills, agents, commands, hooks, plugins, backups such as `settings.json.bak-...`, transcripts and history), `~/.claude.json`, `~/.codex` (`config.toml`, `AGENTS.md`, skills, sessions), `~/.gemini` and the folders of Longhall's account profiles. Before, a path there was refused as "outside the working folders". Read-only. Login files stay refused wherever they are (`.credentials.json`, `auth.json`, OAuth credentials and token files), and so do keys, `.env` files, `~/.ssh`, `~/.aws` and `~/.config`. In text from these folders the values of keys, tokens, passwords and cookies in JSON, JSONL (also JSON quoted inside a transcript line) and TOML are shown as `••••`; the path to such a file and dates are not masked. Files in working folders are shown as they are. Backup copies (`*.json.bak-...`, `*.toml.bak`) open as the file they copy.

## 0.29.1

- Panel: the "Keep name (9s)" countdown of the naming prompt after a `/clear` runs on the clock from the moment the prompt first shows and no longer restarts when you come back. Before, it lived in the session view: leaving the session (or a hidden window or app pausing its timers) and coming back started the 10 s again, so the prompt stayed as long as you were away. Now it lasts 9 s whether you watch it or not; leaving and coming back shows the seconds still left, and once the time is up the name is kept even if the prompt is not on the screen at that moment. Typing a name or clicking a button of the prompt still stops it.

## 0.29.0

- Routines: a session routine can deliver a message to a Longhall session on any machine after its post step (`session.deliver {machine, sessionId, file?, kind?}`). A routine session has no team tool and `longhall send` in a step reaches only its own machine, so a post step that prepared a handover (a branch ready for a release session) could not hand it over. Now the post step writes the message to a file - its path into the new `$LONGHALL_DELIVER_FILE`, or at a path matched by the routine's pattern (`out/handoff/{date}-*/message.txt`: `{date}`, `{run}`, `*`, `?`, the newest file changed during the run) - and after the step exits 0 the hub sends it the way `team send` does: with a header naming the routine and the run, typed into the session or queued in its inbox, collected for the coordinator, `fyi` after the turn. Up to 20000 characters; no file = nothing is sent. Each run stores the outcome (delivered, queued, nothing to send, failed) and shows it in `routines get` and in the run log of the panel; a failed delivery ends the run as "delivery failed" (notified) and is never repeated after a hub restart. The dispatcher's `routines` tool takes `deliver` in create, update and preview; a new or changed delivery waits for your approval in the panel, like the steps. The panel's Steps section has the target machine, session (running sessions offered), file and type. Needs the 0.29.0 agent on the routine's machine (an older one fails the delivery with an upgrade hint).

## 0.28.9

- Claude Code sessions no longer get `CLAUDE_CODE_THINKING_DISPLAY_UPDATES=0` (reverts 0.28.3). The API itself turns part of the text Claude writes between tool calls (also an explanation right before a question) into an encrypted `narration` thinking block, whether or not Claude Code asks for a thinking display: in a test with `--thinking-display omitted` as many texts were replaced as without it. In Claude Code's default "updates" display such a block carries a one-line summary ("... · summary"); with the variable set it was empty, so the panel showed nothing above the form instead of that line. Running sessions drop the variable at their next restart. The full text cannot be recovered by the client: put what the reader must see in the turn's last message or in the question itself.
- Phone: "Quiet while at the computer" defaults to 1 min instead of 30 s. Reading a long answer or a form without moving the mouse for half a minute counted as leaving the computer, so the phone rang while you were at the desk. A time chosen in the phone's Settings stays as it is; the default applies only where it was never changed. Needs the new Android app.
- Tests, comments and this changelog use made-up examples only: account, machine, session and routine names, people, purchases, forms and messages from a real setup are replaced with neutral ones. No change in behaviour.

## 0.28.8

- Tests: fixtures use neutral example names (accounts, armories, mail recipients and signatures) instead of names from a real setup. No change in behaviour.
- Tests: the Antigravity adapter test reads an empty account registry, so account profiles of the machine running the tests (and their agy conversations) no longer show up in its session list and fail it.

## 0.28.7

- Antigravity: the decision card of an edit to an existing file ("Accept this file edit?" under the file and its diff) now has Allow and Deny buttons in the panel, like creating a file, a command or an MCP tool call. Before, the card said "This Antigravity dialog requires the agy terminal" and could only be answered there.
- Tests: the 0.28.5 usage report test no longer fails when its two reports are built across a millisecond boundary (`computedAt` is left out of the comparison).

## 0.28.6

- Session inbox: messages still waiting for a session when it is cleared (`/clear`, panel Clear, a routine's `sessions.clear`) now move to the new session id, like peer links, worker tokens, limit alerts and pins already did. Before, the next delivery found the old id ended and marked them failed ("the session has ended").

## 0.28.5

- Usage of account profiles: a Claude session on an account profile (e.g. `work`) now shows its share of that account's own weekly limit as a %, for this week, the 5-hour window and the whole session, like the machine owner's sessions. Longhall calibrates each profile account separately: the limit units of that profile's sessions since its weekly reset, divided by its weekly limit reading (from 5% up; until then the panel shows LU). The agent now tags the usage records of profile sessions (profiles share `~/.claude/projects`, so they were counted as the owner's before): the owner's usage page, limit periods and calibration no longer include them, and the usage page lists each profile account's sessions of its current week in a separate "Sessions · account work" box.
- Percentages show one decimal place everywhere (`0.5%`, `94.0%`), and `< 0.1%` for smaller shares.

## 0.28.4

- Library skills are named by their plain name in shared project instructions. The skill list Longhall gives a session at start and resume now pairs each name with its library ID and selected copy, so `CLAUDE.md` in a team repository says `frontend-design`, not a Longhall-only ID that names nothing for anyone else; when two copies share a name, the list says so and the ID picks one. Library IDs still resolve. A `CLAUDE.md` that names a session's skill only by its plain name is now also passed to Codex and Antigravity. The docs no longer advise putting library IDs into shared files.
- Tests: the Codex usage report test reads its 7-day window as of a fixed day after the fixture, so it no longer fails once the fixture is more than a week old.

## 0.28.3

- Claude Code sessions: the text Claude writes between tool calls (an explanation or a draft right before a question or a permission request) is shown in full again. By default Claude Code 2.1.3xx asks the API for the "updates" thinking display, in which that text comes back as a one-line summary ("... · summary"): the full text reached neither the terminal nor the transcript, so the panel showed one sentence above the form while Claude believed its explanation stood there. Every session Longhall starts now gets `CLAUDE_CODE_THINKING_DISPLAY_UPDATES=0`. Running sessions get it at their next restart.

## 0.28.2

- Antigravity: 0.28.1 refused a start on a signed-in account when agy was renewing an expired token at that moment (agy shows its sign-in screen for 2-3 s while it does). The sign-in screen now counts only when it stays for about 10 s, and before refusing Longhall asks `agy models` for that account: when it says signed in, the session is not refused or closed and waits on.

## 0.28.1

- A new Codex or Antigravity session on an account that is not signed in to that tool is refused at once with a readable reason: which account and tool, the accounts of the machine on which the tool is signed in, and where to sign in (Settings > Accounts). Antigravity: its "You are currently not signed in / Select login method" screen is now recognized (before, create waited 30 s and said "agy did not show its input box"), and the session's tmux and recipe are removed, so no session is left waiting at the sign-in screen. Codex: the profile's login is checked before the thread starts (`codex login status`, about 0.1 s), so no thread is created that fails on its first message.
- New session dialog: when agy waits for its first-run setup, the dialog says so instead of "did not show its input line".

## 0.28.0

- Forms quote the message to approve. When an option's preview is a message - header lines (Do / To, Temat / Subject, CC, BCC, Załączniki / Attachments...) and then its text, as a mail or a Freshdesk reply to approve - the form shows it once above the options as a formatted quote: the headers in a small table, the text with its paragraphs, lists and line breaks. The options that send it say "Sends the message quoted above" instead of repeating the raw text in a monospace box. A preview that is not a message stays as before.
- Phone: question cards show option previews at last (the quote, other texts as before on the desktop). A question whose options carry a text to read is never sent with one tap: a tap picks the option, Send answer sends it (a mail was approved from the phone without its text ever being shown).

## 0.27.9

- Question forms: one way to answer. Text typed into a question's own field ("Or answer in your own words") is the answer - Enter or Send answer sends it to the session as an answer, never as a denial. 0.27.7's separate reply field and its "Send reply" button are gone: they sent the text as a denial ("the user declined"), and two send buttons sat side by side. A form with several questions goes as soon as one is answered; a question left open goes as "(not answered)", said under the buttons; Enter on an option still waits for every question. "Close form" stays the only way to close without answering. The field's tooltip, which covered the buttons, is gone.

## 0.27.8

- Accounts: a new coordinator (Jarl) without a named account starts on the machine's active account, like every other new session (before it always started on the default account, so a new Jarl landed on the owner's account while another one was active). Routine runs keep their own account; running sessions keep theirs.
- New session: the Account field lists every account of the machine, the active one marked "(active)" and preselected, and any of them can be picked - the active one too, then it is sent by name. Before, the active account was an unnamed "(active)" entry and could not be chosen explicitly.

## 0.27.7

- Question forms: a form from Claude (or Codex) closes in one click - "Close form" (Claude is told to wait for your next message) - and takes a reply in your own words at any time: the field under the questions, "Send reply" or Enter, sends your text to the session and closes the form (answers you picked go along as a note). Before, a question card had only Deny, which opened a reason field, and a second Deny (or a reason and Enter) to close it. Permission requests keep Deny with its reason.
- File preview: films and sound play in the right panel (mp4, mov, m4v, webm, mp3, m4a, wav and more), any size: the player reads the file in parts through the hub (HTTP Range, at most 2 MB a part), so it starts at once and can seek. A format the browser cannot play (for example AVI) says so and offers Open on the Mac. A bare film name in the conversation (`promo.mp4`) is a link too. Agents report `media-stream`; an older agent shows "Update Longhall".

## 0.27.6

- Sessions: a session started with the machine's local `longhall create` has no team tool (only the hub gives one), so it could receive messages from the sessions it was linked to but never send any. On 9.12.2026 the coordinator resumed an order session that way, linked it to the release session, and the order session handed its work over through the coordinator instead. Now: the Longhall MCP `sessions create` takes `resumeFrom` (an earlier session's id; the new session continues that conversation with `--resume --fork-session`, its own name and prompt, and the team tool), the tool description tells the coordinator never to start sessions with the local CLI, `sessions link` warns when a side has no team tool and says that a restart through the hub gives it one, and `longhall create` prints the same note.

## 0.27.5

- Panel: closing a session crashed the panel ("refresh" screen). 0.27.4 had put the hooks of the Stop background button below the input box's early return for a session that is no longer writable, so React saw fewer hooks once the session closed (error #300). The hooks are back above the early returns, and a test now fails on any hook below an early return of the input box.

## 0.27.4

- Sessions: "Stop background work" next to the send button of a Claude Code session whose turn has ended but which still runs shells, tasks or agents in the background (the spinning ring). The dialog lists what runs; Longhall then stops all of it through the session's own task list in the terminal (`x` in "↓ to manage" for shells and tasks, `x` in the agent selector for agents) and reports what it stopped. Before, the panel showed the ring with no way to stop anything: Stop (Escape) only interrupts a running turn. Every key is sent only on the view it belongs to; text in the input box, an open dialog or a running turn means no key at all. Stopping an agent tells Claude, which may answer with a short message. Hub: `POST /api/machines/:m/sessions/:sid/stop-background` (web panel only; never a service token or a phone).
- Sessions: an agent row that Claude Code still shows as "stopped" or "completed" below the input box no longer counts as background work.

## 0.27.3

- Plan limits: the probe of Claude Code `/usage` waits until no further section appears (3 s without a new one, at most 12 s). On a second account the "Current week (Fable)" section loaded about 2 s after "Current week (all models)" and the probe, which took the first quiet half second as the end, read only the latter, so that account showed no Fable limit.
- Plan limits: an idle Claude Code session keeps showing the values of its last request; the statusline logged them again whenever another session had logged a different value in between, and the hub read the idle session's old 19-37% as a reset in the middle of the week (an account at 80% shown at 27% or 37% for minutes). The statusline now logs a line only when the values of that session change (`rate-limits[.<profile>].last` keeps the last values of recent sessions), and a statusline reading that repeats its session's previous value never starts or confirms a reset in the middle of the window, also for lines from older statuslines.

## 0.27.2

- Armory > Approve all: of open proposals that change the same file only the newest is accepted; the older ones it covers are closed as replaced by it (new status "superseded", nothing of them is written), and the dialog lists them before anything happens. An older proposal that a newer one covers only in part is left for you. Before, Approve all accepted the newer one and left the older one as a conflict, and accepting that one by hand put the outdated version back.
- Armory > Proposals: a proposal whose file now holds the content of a later accepted proposal says so by name ("#63 changed this file after this one was made; accepting this one undoes it"), the button reads "Accept (undo #63)" and its dialog asks "Undo proposal #63?". The page also lists newer proposals of the same files, with "Close as replaced by #N"; the list marks an open proposal that has a newer one. A forced accept that undoes another proposal is recorded so in the history.
- Hub and MCP: `POST /api/armory/proposals/:id/supersede {by}` (owner only; the newer proposal must change every file of the older one); `armory action=propose` takes `supersedes: [ids]` to close the proposer's own open proposals it replaces, so a corrected version never waits next to the outdated one.

## 0.27.1

- Armory: what waits for you is shown at the top of every Armory section, with two separate buttons. "Deploy all" lists the changes per machine (and the machines left out and why) and deploys exactly that reviewed list; a list that changed meanwhile is refused and has to be looked at again. "Approve all" lists the open proposals and accepts each one as Accept on its page does; a proposal whose files changed in the armory since it was made is never overwritten and is left for you, named in the result. Changes the automatic deploy takes anyway show as "on the way" with "Deploy now".
- Armory > Proposals: Accept on each open row of the list, without opening it; a proposal that would overwrite a newer armory change opens its page instead.
- Routines: routines awaiting your approval are listed first, in their own box, with "Approve all" (one dialog listing each routine, its machine and what the dispatcher changed; each is approved with the version shown, so a change made meanwhile is refused).
- Waiting for you: armory proposals and routines awaiting approval are linked at the top, next to the sessions' questions.

## 0.27.0

- Armory: agents (custom subagents) are the third library item next to skills and roles. An agent is `agents/<name>/AGENT.md` in an armory, a Claude Code subagent file; an optional `longhall.json` holds per-tool settings (Codex model and reasoning effort, Antigravity model and tools, tool selection).
- Longhall translates each agent for every tool: Claude Code gets the file as is (`~/.claude/agents`, `.claude/agents`), Codex a TOML agent (`~/.codex/agents`, `.codex/agents`), Antigravity a Markdown agent with its own tool names (Longhall's plugin `agents/`, `.agents/agents`). The generated files say they come from the armory.
- Agents have the same bindings as skills: All projects, a project in mode link (files in every checkout and worktree, kept out of git) or mode repo (Longhall prepares a branch with the agent for each tool and a marker `.claude/agents/.library.json`). Deploy, preview, drift, the pending list and automatic deploy cover them.
- Armory > Library has an Agents tab: the agent's description, errors, the AGENT.md and longhall.json editor, "How each tool sees it" with the generated file per tool, where it goes, copies and repository places. Import an agent from a project folder or git; "Connect to library" takes a project's agent into a section and binds it to that project in mode repo.
- The agent inventory lists agents in the three tools' folders and in project folders; the MCP `armory` action `library` lists agents.
- Limits: Codex has no per-agent tool list (a read-only agent can still write there) and Codex 0.171 did not load project agents from `.codex/agents` in tests (user-level agents work). A hub older than 0.27.0 refuses a bindings.json with agent records, so remove them before rolling the hub back.

## 0.26.25

- Tunnel: ssh compression on by default (`LONGHALL_TUNNEL_COMPRESSION=no` turns it off). On 7.12 the Mac agent's JSON answers (tens of MB in a few minutes) shared the ssh connection with the panel and stalled its requests for 2-8 s on a good network.
- Mac app: a single panel check that fails or takes over 4 s while the tunnel script reports "up" no longer counts as "tunnel down"; the second in a row does. Before, each stall covered the panel window and reloaded it, which looked like the panel disconnecting several times a minute.
- Hub: logs every 10 min how much each agent sent through its connection and which methods sent the most (`agent traffic mac: ...`, only above 1 MB).

## 0.26.24

- "Quiet while at the computer" holds the phones' alerts again for as long as the panel reports input (7.12: the phone alerted although the user worked on the Mac). 0.26.19 capped the hold at 60 s per waiting item; with the phone's background link working again (0.26.23) the phone rang 3-22 s after the last input in the panel. A hold over 10 minutes is only logged on the hub (which panel kept the desk active); the phones alert once the input stops for the chosen time.

## 0.26.23

Performance of the panel, the phone, the hub and the agent (measurements in headless Chromium and on a hub with 52 sessions).

- Panel, long conversations. Every new transcript entry rebuilt and re-rendered every loaded entry: with 3,000 entries 0.8-2 s of script per entry and 33,000 DOM elements, so a session that worked for hours froze the tab at every step. Now only the newest 300 rows are mounted (scrolling up or "Show earlier messages" brings loaded rows back before an older page is fetched; the view does not move), unchanged rows keep their objects, and appended entries rebuild the conversation only from its last prompt. Per entry with 3,000 loaded: 1.5-11 ms, 7,000 DOM elements. A conversation left at the bottom is kept in the tab cache with its newest 600 entries.
- Panel, hub events. A machine or session event re-rendered the whole app (422 components and every sidebar row with 43 sessions). The open session now takes its own slice of the tree and the sidebar rows are memoized: 60 components and 2 rows per event. Relative times in the sidebar tick every 15 s on their own clock.
- Panel, loading. Pages other than the session and the overview load on demand (main chunk 904 kB to 284 kB, 255 kB to 88 kB gzipped); the session panel's side reads (usage, roles, plan limits, skills) start after the conversation; the prompt cache state is read when a turn ends and every 2 minutes, not on every activity change (each read made the agent read 400 entries); the composer draft is saved 400 ms after the last key, at once when emptied, on blur and when the page hides.
- Phone, what it asks the hub. Eight full answers every 5 s before. Now the session list waits on the hub for a change (`GET /api/tree?version=&wait=`: answered when a session changes state, asks or finishes; otherwise once per 15 s), notifications follow each list answer, the conversation asks only for entries after its newest one (`afterLine`), other sessions are prefetched incrementally and at most every 20 s each, and the device, name style, pins and coordinator are read at start, when the app comes back to the front, after an action and once a minute (a name style changed in the panel shows on the phone within a minute or on the next resume). Idle session list: 66 to 8 requests a minute; open conversation: 102 requests and 138 kB a minute to 38 requests and 3 kB. Needs the new APK; an older hub is polled every 5 s as before.
- Phone, long conversations. The newest 300 entries are shown; "Load earlier" first reveals what the phone already has. With 1,500 entries in a working session 20 s cost 0.6 s of script and 3.4 s of layout on a desktop CPU; now 40 ms.
- Hub. JSON answers above 1 kB are gzipped for clients that accept it (session list 72 kB to about 6-10 kB, a history page 4-5 times smaller). A device request is authenticated once (was twice), writes `last_used_at` at most once a minute, and a successful device read leaves no audit row (92% of the audit rows of three days were phone polls); device writes, refusals, failures and every service-token call are audited as before, and no audit rows are deleted. `GET /api/tree` carries `version`; a held request answers 401 at once when its device is disconnected. An index serves the "sent by others" lookup of every opened conversation.
- Agent. A history, usage, image, file or capture read built the whole session inventory again (every recipe ever created: 692 on one Mac) whenever the last list was older than a second, because the hub's 3-second poll kept its list under another key: 134-442 ms instead of 5-11 ms. Reads now take the session from any list up to 3 s old (live state: 1 s as before); writes are unchanged. Recipes are cached by file identity and read once per list, transcripts outside a session's own project directory are found through a per-directory index (was one `existsSync` per project directory per recipe, about 40,000 per list), and the list runs `ps` without blocking the event loop.
- Phone, alerts with the app closed (found by the on-device tests while checking this release). Since 0.26.4 the background link asks the hub with `quiet=` whenever "Quiet while at the computer" is on (the default, 30 s), but the app's own request policy did not know that parameter and refused every such request before it left the phone ("Operation not available on this device."): the link stayed on "Reconnecting…" and raised no alerts unless the setting was turned off. The policy now lets `quiet` through and a unit test checks every path the link builds against it. Needs the new APK.
- Tests: the on-device link test, stale since 0.25.6 (cancel grace, alert title, finished-turn notices off by default), runs again and would have caught the above; a new on-device test reads a gzipped hub answer through the app's transport; two phone pairing checks that had failed since 0.26.3 are repaired; measurement specs run on demand with `LONGHALL_PERF=1` (`panel-perf`, `panel-shell-perf`, `phone-traffic`, `answer-latency -g typing`) and `agent/bench/list-bench.mjs` times the parts of a session list.

## 0.26.22

- A new session's first prompt survives a loaded machine (routine `nightly-cleanup`, 7.12: "start_failed - the prompt did not reach the session", the session closed unused while the Mac's hook events came 30-96 s late). The agent waits up to 20 s for the input box instead of giving up after 1.5 s, and up to 60 s instead of 20 s for the submit to show, as long as no dialog is open and the text does not stay in the box (firstPromptStuck). An empty box alone still never counts as sent.

## 0.26.21

- An answered question no longer comes back (7.12: the form did not fold after Submit). After an answer from the panel or the phone the agent's cached screen still showed the question's terminal dialog for 1.5-6 s; the hub's session then had no request but a dialog, so the phone mounted a new, fully expanded "Terminal question" card with the same question (measured 4.4 s on screen) and the panel's waiting marker stayed. The agent now hides the dialog it just answered until Claude Code closes it (a dialog that stays comes back with the "not taken" warning), drops the stale capture, and the hub clears the session's dialog on the answer at once. The phone keeps a card that only repeats a question answered moments ago as its one-line answer and reads the tree again 2.5 s after an answer.
- Phone: the conversation's entry list is no longer rebuilt on every render (each typed character and each poll re-rendered the whole conversation: 10-11 ms per keystroke with 600 entries, now about 1 ms).

## 0.26.20

- Session limit per machine (7.12). Jarl and other sessions are refused a new session only when the limit's number of sessions they started already work on the machine it would start on; sessions on other machines no longer count against it. The refusal names the machine; Settings shows the count per machine (`perMachine` in `GET /api/settings/sessions`).
- Tests: the resume-ended agent tests are skipped where tmux is missing (the public repository's CI), like expand.test.
- Examples and tests name an account profile `work` instead of a personal one.

## 0.26.19

- Phone live link heals itself (7.12: "Connecting…" for good and no alerts; the hub saw no request from the phone for over ten minutes). A watchdog checks the link's worker every 30 s and replaces a dead or stuck one; the loop survives any error; a stray interrupt no longer turns the pauses into a busy loop; a refused startForeground on a link that already runs no longer stops the service (0.26.16 stopped it); a stopped link never re-posts its notification.
- Hub: "quiet while at the computer" holds a waiting question at most a minute; after that phones and watches alert even while a panel has input (an open panel with a mouse passing over it held every question). The log names the panel that kept the desk active when a hold runs out, and logs when a phone stops polling for over 3 minutes and when it is back.
- Phone questions: the question is always shown whole, never clamped (7.12); only long option notes stay one line until "Show all". Forms show their questions whole too.

## 0.26.18

- Plan limits for sessions (6.12). `team action=limits` in every session Longhall starts: the plan limits of the account the session runs on (its profile - the machine's own logins or an account profile such as work; another one with `profile=`, another machine's login with `machine=`) - 5-hour, weekly, per-model weekly (Fable), Codex - with % used, reset and reading time, plus the session's own usage (tokens, cost, its share of the week and the 5-hour window). Of the machine's own accounts the one read on the session's machine wins (Codex logs in differently on two machines).
- Limit alerts. `team action=limit_alert limit=fable pct=30` (a limitId, or 5h, week, codex or a model name; optionally profile/machine): the hub checks every limits poll (about a minute) and sends that session ONE message `[Longhall limit alert ...]` when the limit reaches the threshold, through the inbox like any message; then the alert is done. No polling by the session. At most 20 per session; `cancel=true` removes; alerts follow /clear and are dropped when the session ends. Routes `GET /api/worker/limits`, `POST /api/worker/limit-alerts`, `POST /api/worker/limit-alerts/cancel` (session token only).

## 0.26.17

- Resume an ended session (6.12). A Claude Code session Longhall started that ended (closed, killed, its tmux session gone) resumes its conversation with `--resume` in a new longhall-* tmux session (its old name when free) - no moveToTmux needed; refused with a clear reason when there is no transcript or its directory is gone (a removed worktree). Agent feature `resume-ended`.
- Orders: restart resumes the order's ended session (same conversation) instead of starting a new one with the original brief; only when the agent refuses (nothing to resume) a new session starts, the reason kept in the order's event.
- Panel: a Resume button on an ended session; phone: Resume in the session menu. MCP `sessions restart` says that an ended session resumes.

## 0.26.16

- Phone alerts held for good (6.12: no notifications about waiting sessions at all): WebKit (Safari and the Mac app's panel) fires pointermove events with the mouse standing still whenever a streaming session scrolls under the cursor, so the open panel reported "at the computer" every 10 s and phones with "Quiet while at the computer" (on by default, 30 s) held every alert. A pointermove now counts only when the pointer really moved, and loading the panel is no longer input.
- Phone: the live connection always calls startForeground when it is started again. The 0.26.11 wake-up starts it every few seconds while the link waits, and a second start with an unchanged "Connecting…" skipped the call, which Android punishes by killing the app.
- Phone: opening the app keeps "Longhall connected" on a working link instead of "Connecting…" until the next long-poll ends (up to 50 s); after a lost connection the retries wait at most 30 s (was 60 s).

## 0.26.15

- Routines: "Use what's left before the reset" (6.12). A routine can start one extra run in each window of a plan limit when the limit resets within a set number of hours (1-72) and its use is still below a set % (1-99), so unused tokens go to work before they expire. The cached reading decides, a fresh reading confirms before the run (at most every 5 minutes per routine); never in the last 10 minutes before the reset; the window is marked even when the run policies skip it. The schedule may now be empty for a routine that runs only before the reset. Runs show the trigger "before reset" and the reason ("before the reset: weekly limit at 30% (below 60%), resets in 5 h 50 min"). Hub: `resetUse {limitId, hours, belowPct}` on create and update, `resetUse` / `resetUseLast` in the view; panel: the switch and its three fields in Schedule & session; MCP `routines`: the `resetUse` argument.

## 0.26.14

- Phone: waiting questions stay compact (6.12) - a long question shows two lines and each option's note one, until "Show all"; a one-tap question has its header in the eyebrow, no title line and Decline as a link, with Send answer only once an answer of your own is typed, so the options are in view without scrolling.
- Phone app icon: the Longhall hall mark, dark on gold (launcher, Android 13 themed icon, notification icon, splash and the web app icons) instead of the letter L (6.12).
- Phone: Pinned and Recent fold like Ended; the choice stays on the phone.
- Panel: choosing the active Jarl is one click - Change… lists the Jarl sessions, a click asks for the confirmation and the picker closes by itself, chosen or cancelled (no Make active step, no Cancel to press).
- Phone: a message sent while the hub or the machine is away for a moment (an agent restart, Wi-Fi, Tailscale waking up) waits in the conversation as "Waiting for the machine…" and goes when it can (up to 45 s); a send refused for good stays in the conversation as "Not sent" with Retry and Edit instead of jumping back into the box. Tapping Send keeps the keyboard up.

## 0.26.13

- Phone: plan limits moved out of Settings to their own Usage screen, opened from a Usage row in Settings (6.12): a card per provider with its plan, each account under its name, every limit as "5-hour", "Weekly · all models" or "Weekly · Opus" with a large %, a bar coloured by use (green, amber from 50%, red from 80%) and "Resets in 2 h 14 min" with the date; refresh in the header, Android Back returns to Settings. The session menu's limits use the same rows.

## 0.26.12

- Phone: Settings has Plan limits - every provider's limits (5-hour, weekly, per model) with the % used, the reset time and the reading's age, each account under its own name, as the hub last read them (the phone never starts a probe).
- Phone: the session menu shows what the panel's session panel shows - the usage tiles (tokens, output, cache read, USD, this session's week and 5 hours, LU), the plan limits of the session's account and the whole Info section (tmux, process, managed, state source, Remote Control, Codex sandbox and approvals, full session id) - and adds Close (6.12), confirmed like Restart and Clear. The hub allows a device /kill with the respond scope and confirmation, the session only (never its order), and the usage and limits reads (no refresh).
- Phone: a newer app on the hub shows a clear banner ("Longhall X is available - You have Y", Update) over the session list, Needs you and every session; the app asks the hub again when it comes back to the front and every 15 minutes, so a release deployed while it runs is offered without a restart.
- Phone: one question with one choice is answered by the tap on the option, like Claude Code itself; every answered card collapses at once to one line with the answer until the hub drops the request.

## 0.26.11

- Phone: a session menu - "..." next to the state chip opens a sheet with what the panel shows (tool, model, effort, mode, context, role, folder, machine, account, activity) and two actions, Restart (same conversation, no changes) and Clear (/clear, when idle), each confirmed in the sheet. The hub allows them to devices that may respond, never with changes; closing a session stays in the panel.
- Phone: "Reconnecting…" no longer stays on a live link: every successful background poll posts the connected notice again, and a hub answer to the app wakes a background link that is waiting out a retry.
- Tests: an Android 36 emulator (AVD longhall-test) is back; the app starts with the keyboard-image WebView and the text fields offer image types to the keyboard.

## 0.26.10

- Phone: pending bubbles of messages the session already took no longer stay after a long turn: when the session is idle and its transcript has an entry newer than the message, the bubble goes (before, only a timer that saw the session go idle while its view was open removed it).
- Phone: a sent image shows as a thumbnail in the conversation (before: nothing, or the words "Attached image:"). The hub gives a phone the images uploaded to that session only, as JSON for the app's bridge; the panel and the phone hide the "Attached image:" line under the thumbnail.

## 0.26.9

- Phone: answering a card hides it at once and the answer goes in the background; a refused answer brings the card back with the error. A sent message leaves the box at once and waits in the conversation as pending, without blocking the screen. The "Response sent" and "Message sent" toasts are gone.
- Phone: an image sent without text no longer fails ("Send a plain message"): a bare image path starts with "/" and the hub took it for a slash command; the message now says "Attached image:" first (also in the panel).
- Phone: images from the keyboard's clipboard (a screenshot, a copied photo) paste straight into the message box; the keyboard had said it cannot insert images there.
- Phone: the message box has one rounded frame (the text field drew its own square focus ring inside it), and text fields stay visible without focus.
- Phone: messages sent during a long turn no longer stay as pending bubbles for good: the phone kept only the newest 120 transcript lines and replaced them on every poll, so in a busy turn the message left that window (and the conversation) before the pending bubble could find it. The phone now keeps what it read and closes gaps after a pause.
- Phone: the "Reconnecting…" notification clears as soon as the hub answers again, instead of up to a minute later (the first poll after a lost connection returns at once).
- Tests: the phone session-view test expects the folding header of an answered question.

## 0.26.8

- Codex: answering an approval no longer fails with "no pending request" when the app-server reports the request resolved while the answer is on its way (the answer had gone through; seen on slower machines).
- CI: tests independent of the date and of the machine (the Codex limits test read today's 30-day window and the profiles of the machine running it; a git status check relied on the developer's global ignore of `.claude/settings.local.json`). The server suite runs on Linux only, where the hub runs; the agent still runs on Linux and macOS.
- CONTRIBUTING.md: the release policy (weekly on Monday, security and serious fixes at once; tag, GitHub Release and the build on longhall.ai).

## 0.26.7

Fixes from the security review before the repository goes public (4.12.2026).

- **Hub: writes with the panel cookie must come from the hub's own pages.** SameSite=Strict does not tell ports apart, so a page on another local port (a dev server of a cloned repository, for example) could send writes with the panel cookie: create a session in auto mode, add an MCP server, start a routine. A cookie write now needs an Origin (or Sec-Fetch-Site) naming an address of this hub, and the JSON check compares the media type itself (`text/plain; x=application/json` passed before). Bearer tokens are unchanged.
- **Session start: no control characters in what is typed into the shell.** The start command of a session is typed into a shell in tmux, where control characters act as keys (Ctrl+U clears the line, CR runs it). The agent refuses them in every command argument, cleans them out of names (an order title becomes a session name) and checks the model id; the hub refuses them in session starts and restarts too, so agents older than 0.26.7 are covered, and order titles cannot contain them.
- **Codex full access only with the switch, also on restart.** A service token restarting a Codex thread could set `sandbox: danger-full-access` or `approvalPolicy: never` in the restart changes with "Codex full access" off; the restart is now held to the same rules as a start and `sessions.set`.
- **Messages from services:** a message a service token (Jarl, the dispatcher, a worker) sends into a session may not start with `!` (Claude Code would run it as a shell command without asking), and ESC and other control characters are removed (also before a message is queued).
- **Page preview without the internet by default.** An `.html` page in the file preview reads the files next to it; a hostile page could have sent them out. A page now runs without access to the internet and without popups; "Allow web resources" under the preview turns on fonts, libraries and images from the web for that page. In WebKit the page's `'self'` matched other https origins in the sandbox, so the hub's address is named instead.
- Dependencies: zod 4.6 in the panel and the MCP server, diff 8 in the panel (`npm audit`: no findings).
- SECURITY.md: private reporting through GitHub (Security → Report a vulnerability) or e-mail. Private project, service and profile names replaced with neutral ones in tests and in this changelog.

## 0.26.6

- Android app: the "Longhall X is available" notice opens Settings scrolled to the Install button (it flashes once); the banner over the session list does the same. Before, the notice opened the app on the session list.
- Android app: Back in a session returns to the session list, and from Needs you or Settings to Sessions; only from the session list does Back leave the app.
- Phone: sessions open without waiting. A conversation seen before is kept in memory (the last 20) and shows at once while the phone reads what is new, and the sessions most likely opened next (waiting for you, working, then the most recently active, up to 6) are fetched in the background when their activity changes. The copy is cleared when the app locks or the device loses access.
- Phone: coming back to the app (Android) reads the sessions and the open conversation at once instead of at the next 5-second poll.

## 0.26.5

- File preview: an `.html` file renders as a web page in the panel, with its scripts, styles, fonts from the web, scrolling and clicks, and a Source button for the text. Files next to the page load by their relative paths (scripts, styles, data fetched with `fetch`, images), from the page's folder and its subfolders. The page runs isolated from the panel: the hub serves it under a capability address (`/preview/<token>/<path>`, valid two hours, one session and folder) with a CSP sandbox without `allow-same-origin`, so its scripts cannot read the panel, its cookie or its API; localStorage and sessionStorage get an in-memory stand-in there. "open in a tab" opens the page alone. The agent reads files for a page whole and of any type, with the same refusals as the preview (agent feature `page-assets`); an older agent shows pages whose files are text up to 2 MB.

## 0.26.4

- Phone: "Quiet while at the computer", on by default (30 s). While the web panel had mouse, keyboard or scroll input in the last 30 seconds, the phone does not ring: a decision waits and alerts only if it is still open when you leave the computer, so a form answered at the desk no longer buzzes the phone; hub notices arrive without sound. The time is chosen in the phone's Settings (Off, 15 s, 30 s, 1 min, 5 min). The panel reports input to the hub at most every 10 seconds while its tab is visible (`POST /api/desk/active`, panel only), and the phone asks with `quiet=N` on its live link. Needs the new Android app.

## 0.26.3

- Phone: Settings no longer lists "Recent notices": the hub's notices are in "Needs you" (Updates) since 0.26.2, and a second list in Settings only cluttered the page.

## 0.26.2

- Phone and watch: answer buttons for more forms. A form with several questions where each has one "(Recommended)" option gets one button, "Accept recommended", and the notification names every answer it gives ("Accept the recommended answers? Commit: Commit and push · Release: Hand over to release"), so it can be approved from a watch. A question with more than three options gets its recommended option as a button. Forms with a question without a recommendation or with multiple choice still open the app.
- Phone: "Needs you" also lists the hub's notices of the last 48 hours under the waiting cards (finished, ready for review, failures, usage limits, proposals). New ones are marked, a dot on the tab shows notices that arrived since the tab was last open, and a notice with a session opens it. Before, they were only in Settings, so a tapped alert opened a list without the thing it announced.

## 0.26.1

- Phone: a message sent while the session works shows at once and stays in the conversation ("Queued in the session") until the agent takes it. Claude Code keeps such a message in its own queue and writes it to the transcript only then, so on the phone it disappeared until that moment (the panel already showed it).
- Phone: a new form opens the "needs you" dock again. A dock folded by hand stayed folded for the next request (in a release session the second confirmation right after the first), so the form looked missing until the session was opened again.
- No "finished, waiting for your next message" notice when a session only asks something: an open permission request, question form or terminal dialog keeps the turn going (each confirmation of a release session sent that notice before its form).
- Answered and denied forms in the conversation fold to one line, what was asked and what was answered ("Answered · Release: Tomorrow 6:00"), in the panel (Claude, Antigravity and Codex questions) and on the phone; a tap opens the whole form as it was sent.
- Images in a form's free-text answer ("Other answer"), in the panel and on the phone: paste one, or use the small image button in the field's corner (it does not narrow the field). The image is uploaded to the session's machine; the field shows the text and a thumbnail, the answer names the file after the text (`Attached image: "<path>" (open it to see it)`).
- Phone: the message box uses the whole width for the text; the image and send buttons sit in a slim row under it, inside the box.
- `install/publish.mjs` uploads only `releases/` (the archive, its checksum, then `latest.json`): `/install.sh` and `/install.ps1` are deployed with the website from its own copies, so a site deploy would overwrite them anyway.

## 0.26.0

- Settings > Hub: where the hub runs (computer, address, system, version, a hub moved here from another computer) and moving it to an always-on server from the panel. The hub runs the installer's check (`longhall hub move <user@server> --check --json`, nothing changed): a server this hub never connected to shows its SSH key fingerprint to compare ("It matches, trust it" adds it to known_hosts only when the fingerprint matches), a server without key login shows the one command that adds the hub's own key there, a passing check shows the plan (the new server's name in the panel, the version it gets, the other computers that need one command, notes, and work by hand that must be confirmed). "Move now" starts the installer's `hub move --yes` outside the hub's own service (a transient systemd unit on Linux, a new session on macOS), since the move stops this hub; the page waits, reconnects by itself and says where the hub runs then (with the rehome command for the other computers), or shows the move's log when it stopped early and the hub runs here again. A hub not set up by the installer (no LONGHALL_PREFIX with install.json, or `--service none`) shows why the panel cannot move it. Web panel only (`/api/hub/placement`, `/api/hub/move/check`, `/api/hub/move/start`; check and start are audited); a start needs a passing check of the same server from the last 15 minutes.
- The setup guide's "Moving the hub" note links to Settings > Hub.
- `longhall hub move` no longer depends on the release published at longhall.ai (which was older than current hubs, so moves were refused): when the hub was installed from a prebuilt release, it sends that same release to the new server (a private archive with its SHA-256, installed by this installation's own `install.sh` with the new `LONGHALL_BUNDLE` / `LONGHALL_BUNDLE_SHA256`, removed on both sides afterwards). New options: `--check [--json]` (the checks and the plan, never a prompt; reports an unknown host key with its fingerprints, or missing key login with the hub's own public key, creating `config/ssh/hub_ed25519` if needed), `--trust-host SHA256:...` (adds the server's host keys to `~/.ssh/known_hosts` only when one matches that fingerprint; host key checking is never turned off), and the hub's own key is used when the default login fails. A non-interactive move never prompts; a Linux server without lingering is refused before the hub stops. The move's log is kept in `state/hub-move.log`.
- `install/publish.mjs`: publishes a release at longhall.ai (bundle, `install.sh`, `install.ps1`, then `latest.json` last, CloudFront invalidation); prints the plan without `--yes`; bucket and distribution come from a private env file, never the repository.

## 0.25.8

- Phone: messages go in at any time, as in the panel. A message sent while the session works or waits for a decision is no longer blocked: the hub picks the mode from the session, never from the phone - Claude Code reads it during the turn, a Longhall Antigravity session gets it after the current step (agents with agy-steer) or when the turn ends, Codex adds it to the running turn, and with a decision open it waits in the session inbox and goes once the session is free, in order. The composer empties at once so the next message can be typed (a refused send puts the text back), its placeholder says when the session gets the message, and messages waiting in the inbox show under the transcript with Withdraw for the ones this phone sent. New device routes: GET the session inbox (read) and cancel an own waiting message (message scope); the hub refuses a phone's cancel of someone else's message.
- Phone: no more short "Offline" flashes at home. A single failed poll of the hub (Wi-Fi or Tailscale waking up, a connection dropped while the phone slept) is retried after 2 seconds with the last data kept on screen; the app shows Offline and "Hub unreachable" only when the hub stays unreachable for 12 seconds. The Android app also tries a failed read (GET) once more on a fresh connection (never a write, and never after a timeout) and runs reads side by side, so one long transcript no longer holds up the next poll.
- Phone session view: the composer shrinks back to one line after a message is sent (it kept the height of the longest text typed), and a "Claude is working…" row (Codex, Antigravity likewise) under the transcript shows that the session is in a turn, as in the panel; right after a send it reads "… is starting…" until the hub reports the turn. The composer hint while a session works is shorter ("Send when the turn ends") so it fits narrow screens.

## 0.25.7

- Antigravity: a permission dialog whose "always allow for commands that start with ..." options quote a multi-line command (continuation lines at the left edge of the screen) was not recognised, so the session showed no decision in the panel or on the phone and looked stuck. The continuation lines now belong to their option and the card offers Allow once / Allow in chat / Deny as usual.
- Plan limits per account profile in the summaries: the Overview's Plan limits card and the hover card of a tool tab (Claude, Codex, Antigravity, All) list the limits of each account under its name (the machine's own login, then each account profile) when there are several. Before, the limits of all accounts were mixed without a name, so a model used up on one profile looked used up everywhere. The Usage page's Plan limits section already split them (0.24.0).

## 0.25.6

- Phone alerts ring once. A waiting decision that vanishes from the hub's list for a moment (its machine reconnecting, the hub restarting) no longer disappears from the phone and rings again when it comes back: the notification stays for 20 seconds after an item leaves the list, and an item that already rang is shown again silently (the phone remembers the last 500 alerted items, also across restarts of the app).
- Phone: an Unread filter above the session list (with the green dot): the sessions that finished a turn and were not opened since.

## 0.25.5

- Phone and watch notifications for decisions: the title is the session's name and the text is the decision as one clear question ("Allow Bash: npm test?", the question Claude asks, "Approve the plan: ...?", the Antigravity or terminal dialog with its command), without the old "Permission request / session: ..." wrapping. Up to three answer buttons right in the notification, mirrored to a paired watch: Allow / Deny, the options of a single-choice question (up to three), Approve / Keep planning, Antigravity Allow once / Allow in chat / Deny, terminal options. The hub offers the answers (`text` and `actions` on attention items, only for devices that may respond); the phone sends them with the paired credential, only to paths its policy allows, and shows "Not sent" with the reason when the hub refuses. With an app lock on, a button needs the phone unlocked.
- "Finished" alerts on the phone are off by default (Settings > Finished turns); when on they read just the session name and "Finished".
- Panel: a decision form folded by hand stays folded when you scroll the conversation to the bottom; only a tap or a new request opens it (folded by scrolling up, it still opens at the bottom).
- Peer links follow /clear: when a session is cleared (a new conversation id in the same process, `cleared.from`), its links to other sessions move to the new id, on either side, through chains, like pins and worker tokens already did. Before, the link stayed on the old id and a linked session was refused with 403 "not a peer" until the coordinator linked them again.

## 0.25.4

- Phone: answers on cards (Allow once, Deny, Send answer, Approve, Antigravity decisions, forms) go at once, without the second confirmation sheet; the sheet stays for disconnecting and forgetting the hub and for a message to a session started outside Longhall. A second tap while an answer is on its way is ignored. The hub still requires `confirm: true`, which the app sends.
- Phone: screenshots in messages, as in the panel: paste an image into the message box or pick one with the image button (up to six); they are uploaded to the session's machine and sent with the message (Claude and Antigravity read the path, Codex gets them natively). Devices with the message scope may `POST .../sessions/:sid/upload`, and the device send accepts `images`.

## 0.25.3

- Android app lock is a setting (Settings > App lock): Never (the new default: the app opens without its own unlock, the phone's screen lock protects it), After 5 min in the background, or Every time (the behaviour until now). Every answer and approval from the phone is still confirmed in the app.
- Android app: screenshots are allowed (they were always blocked); Settings > Block screenshots turns the block on again.
- Phone session list like the panel: the coordinator (Jarl) on top, then pinned sessions (the panel's pin list), then the rest by activity with working sessions first; filters at the top: All, Working, Needs you. A session whose turn ended but whose background tasks still run (tests, agents) shows as working, as the panel's spinner does. The panel's green "finished, not opened yet" dot shows on the phone too, and opening the session in the app clears it (`POST /api/seen` is allowed for paired devices; `GET /api/pins` too).
- Phone: on every waiting card the confirming button (Allow once, Send answer, Approve) is on the right, like Confirm in the confirmation sheet; Deny and Decline on the left.
- Phone: the confirmation sheet before an answer is readable: the session in a small line, each question by its short header with the chosen answer in bold, long text clamped instead of a raw monospace dump.

## 0.25.2

- Phone setup is one checklist in the order you do it: connect the hub to Tailscale, turn on the phone address, put the phone in the same tailnet, install the app, pair. The hub ticks off what it can detect (hub signed in, HTTPS address on, a phone online in the tailnet, a paired device) and highlights the next step. After Tailscale's one-time "enable HTTPS" page the panel retries by itself instead of waiting for a second click. `GET /api/phone/access` lists the phones in the tailnet (`tailscale.phones`).
- Phone: Antigravity permission dialogs can be answered from the app (allow once, allow in this conversation, deny), each after the confirmation sheet. Before, the card had no buttons and the answer had to be given on the computer. `POST /api/machines/:m/sessions/:sid/agy-decision` is allowed for paired devices with the `respond` scope (always with `confirm: true`); service tokens stay refused.
- Phone session view modelled closer to the Claude Code app: consecutive tool calls fold into one line ("Ran 5 commands, read 3 files"), tap to see each step; the running step shows on the folded line. Antigravity tools read like the others (file path for read, write and edit; MCP server and tool for MCP calls; its step list as a checklist like Claude's todos), no raw JSON in a row.

## 0.25.1

- Account profiles can have their own MCP servers: `~/.config/longhall/profiles/<id>/mcp.json` (`{"mcpServers": {...}}`, the same format as `~/.claude.json`) is added on top of the shared list at every start of the profile's Claude Code sessions and wins on a name clash. Before, the profile's `.claude.json` got the shared list copied over it at every start, so a server added only to the profile disappeared. Only that profile's sessions start these servers (no extra processes in the other sessions). A server can name an `envFile` (e.g. `~/.config/longhall/profiles-secrets/chrome-prywatny.env`): it then starts through `sh`, which loads that file, so a token stays in the file and never lands in `.claude.json`; a missing file leaves the server out and shows under the profile in Settings > Accounts ("own MCP ... is missing"). Use: Playwright MCP with the browser extension token, so sessions of another person's profile can work in the owner's Chrome profiles.

## 0.25.0

- Android app as the main phone client. Phone in the panel walks through three steps: reach the hub from the phone over Tailscale (the panel checks Tailscale on the hub, opens its login, turns on `tailscale serve` and shows the phone's HTTPS address; the hub stays closed to the internet), install the app from the hub (QR code to `/downloads/longhall.apk`) and pair it by QR. The phone address is kept in the hub database and used at once for pairing links, the APK link and the Host check; `publicUrl` does not change.
- The APK is built and signed with every Longhall release (`npm --prefix mobile run build:release`, one fixed signing key outside the repository) and shipped with the hub (`server/deploy.sh`, the prebuilt bundle and the installation wizard put it into `server/downloads`). `/api/mobile/install` gives its version, versionCode (0.25.0 = 25000), SHA-256 and size. The app checks the hub for a newer version, announces it once and installs it after a tap (download only from the paired hub, size, SHA-256, package name and version checked, then Android's own confirmation).
- Instant alerts without Firebase or an extra app: with Live alerts on, the app keeps one long-poll to the new `GET /api/devices/attention` (device read scope) in a foreground service. The hub answers as soon as a session needs the user (permission request, question, plan approval, terminal dialog, form) or a new notice exists. One loud notification per waiting item after a chosen delay (at once, 30 s, 2 min), removed when answered anywhere; finished turns, reviews, failures and limits in a quieter channel; generic lock-screen text; tapping opens the session. Restarts after boot and app updates; asks once for the battery exemption. Replaces the 15-minute background check.
- New notice kind `done`: a Claude Code or Antigravity session that worked at least 30 s finished its turn and waits for the next message. Codex turn ends use it too (before: `review`, "waiting for you"). ntfy gets `done` only when listed in `notify.ntfy.kinds`.
- New phone UI, modelled on the Claude Code mobile app and the same for Claude, Codex and Antigravity: tabs Sessions / Needs you / Settings, one row per session (tool mark, name, project, machine, role, account, state, time) in sections Needs you, Working, Recent, Ended; the session view shows the conversation with user bubbles, readable answers and one-line tool calls that expand, waiting cards pinned above the composer, every answer confirmed in a bottom sheet. Fits 360 px wide phones without horizontal scrolling. In-app QR scanner for pairing.
- Fix: the test of profile session usage (0.24.4) failed after 19:00 UTC on 2 Dec 2026 because it read the real clock.

## 0.24.5

- The dispatcher MCP (Jarl) works with account profiles: `sessions` action `profiles` lists a machine's profiles (id, name) and the active one, `set_profile` switches the active profile (audited), so new sessions and orders without their own profile start on its accounts. A session or order can still name its profile (`profile` in create). The coordinator and routines keep their accounts; profile logins stay visible in the panel only.
- A message to a linked session (or one of the same order) whose session has ended is refused with "its session has ended, nothing was sent" (HTTP 409 ENDED) instead of the misleading "is not a peer of this session" (403). Before, a release session answering an order session that had just been closed from the panel looked as if the link had not worked.

## 0.24.4

- The machine owner's weekly limit no longer takes an account profile's reset time. The /usage probe of a profile ran Claude Code with the user's own statusline, which logged the probe's limits without the profile, so the owner's week showed the profile's 0% and its reset (e.g. 8 Dec instead of 5 Dec) on the Usage page and for routine limit policies. The probe now runs with a statusline that logs nothing; its own /usage reading is kept under the profile as before.
- The "this session · week" and "this session · 5 h" tiles of a session of an account profile count from that account's own weekly reset and 5-hour window (before: the machine owner's reset times), and show limit units instead of a % of the owner's calibrated Max week.

## 0.24.3

- Messages from the panel reach a new Claude Code session again. Claude Code 2.1.334 draws its cursor on the first letter of the empty input's hint ("Try ..."), so Longhall took the hint for typed text, could not clear it and did not send the message ("Could not clear the draft in the input box"). The same broke the /usage probe of plan limits ("Claude Code input box is not empty").
- A session of an account profile shows that profile's limits in its Usage section (before: the machine owner's account, e.g. 97% of the week for a new session of another person), and the profile badge in the session list and head shows again (the panel server dropped the session's profile).
- Plan limits no longer mix the machine's own account with an account profile's. The owner's readings joined the only profile's account when that was the only named one, so after the first turn of a new profile the owner's weekly limit showed the profile's 0% and a later reset, and routine limit policies read that 0% as the owner's. Limit stops and their automatic resume now use only the readings of the account the session runs on (a fresh reading of another account no longer frees a stopped session).

## 0.24.2

- File preview of presentations, documents and spreadsheets (pptx, ppt, key, odp, docx, doc, odt, rtf, xlsx, xls, ods): the session's machine converts them to PDF with LibreOffice in the background (no window, no permission prompt), once per version of the file, and the panel shows all pages. A presentation's speaker notes open under the slides, slide by slide (the button with the note; the choice is remembered). Without LibreOffice on the machine the preview says so and offers opening the file on the Mac.

## 0.24.1

- File preview: a PDF fills the panel's height (it showed in a strip about 150 px high), and text files keep the panel's layout. The panel's own class clashed with the class of the PDF frame and of the text view.
- File preview: "Open on the Mac" and "Show in Finder" work (the hub refused them as an unknown method).

## 0.24.0

- Account profiles: several people with their own Claude, Codex and Antigravity accounts on one computer and one user account. Settings > Accounts lists the profiles of each machine with the sign-in of every tool, adds, renames and removes profiles, and opens a sign-in (a Terminal window on the Mac with the tool's own login). Skills, rules, settings, MCP servers, plugins, projects and conversation history stay shared; only the logins are per profile.
- The active profile (Settings, or the Account switch under the sidebar's head) decides whose accounts a new session uses - Claude Code, Codex and Antigravity, also sessions started by the dispatcher (MCP `sessions create`, orders). New session has an Account field to pick another one. A running session stays on the account it started on, also after a restart; the session list and the session's head show a profile other than the machine's own.
- Routines have an Account field (session routines; order routines through the MCP); existing routines and the coordinator (Jarl) stay on the machine's own logins.
- Plan limits per account: the usage page shows each profile's Claude, Codex and Antigravity limits under its name; the probes run on the profile's machine. Routine limit policies keep using the machine's own account.
- How: Claude Code gets its own CLAUDE_CONFIG_DIR per profile (its own Keychain item and .claude.json; the shared entries are links into ~/.claude), Codex its own CODEX_HOME and app-server per profile (threads and their database shared), Antigravity its own data dir with file token storage. The machine's own profile sets nothing - it works exactly as before.

## 0.23.44

- File preview: a file is checked both where it is asked for and where it really is. A link in ~/.config pointing into a working folder (private configuration kept in a repository) was shown in 0.23.43; it is refused now. Also refused: every `*.env` file, token files (`mcp-token`, `*.token`), OAuth client secrets and service account keys, `secrets` folders.

## 0.23.43

- File preview on the right: a file path a session names in the conversation (in `code` or as a link, absolute, `~/` or relative to the session folder) and the file of Read, Write and Edit open in a panel next to the conversation. Images in full size (fit or actual size), Markdown formatted with its images, PDF, text, JSON and CSV tables; the other files of the same message flip with ← →. The panel shares the right side with the session panel as a second tab, has a normal and a wide width (and a draggable edge, remembered), lies over the conversation in narrow windows and fills the screen on a phone. On a Mac: open the file in its app or show it in Finder.
- Read-only and only from working folders (the session folder, ~/dev, ~/Downloads, scratchpads, uploads): keys, credentials, environment files, git internals and links out of these folders are refused. Panel users only, not service tokens or paired devices. Nothing from a file runs in the panel (sandboxed, text as plain text).
- Longhall.app: links open in the default browser also for local addresses (a dev server on localhost:8000, a local stack); before, they replaced the panel in the app's window. Only the panel itself stays in the window. Needs the rebuilt app.

## 0.23.42

- Antigravity: agy's feedback survey ("How's the CLI experience so far?") no longer blocks messages. It takes the place of the input box, so every message was refused with "No agy input box". A message now closes it with Skip and is sent; the session shows as idle meanwhile (before: unknown).

## 0.23.41

- Antigravity: "Antigravity is working..." only during a turn. Background tasks that run on after it (a dev server, translation jobs) show as "Running in the background: 1 task" of an idle session, with their commands in the tooltip, as in Claude Code; messages are delivered to it at once. A restart or takeover still waits for them, so it does not kill them.

## 0.23.40

- The input box after a send (Claude Code, Codex, Antigravity): a sent message no longer comes back into the box when you go to another session in the same moment. A refused message comes back also when its session was closed or opened again meanwhile (before: lost), before anything typed meanwhile. Text typed right before leaving a session is kept.

## 0.23.39

- Antigravity: a long message is sent. agy folds a paste of about 1000 characters or many lines to "[Pasted text #1 2951 chars]"; the agent did not recognize it, left it in the terminal and gave the text back to the panel. A slow screen is read several times before a paste counts as missing.
- Messages delivered to several sessions at the same moment no longer share a tmux buffer (one got lost with "outcome unknown", or reached another session).

## 0.23.38

- Tables in the conversation: a column of short labels next to a long text keeps whole words (before: it could shrink to two letters per line). Long paths in code and links still wrap. Cells align to the top.

## 0.23.37

- An open conversation no longer stands still after its live stream was lost (for example after the display slept): the panel compares it with the session's last activity, fetches what is missing and renews the subscription, without switching to another session and back.
- The entries missed during a lost connection are asked for until they arrive (before: one try; a failed or never answered request left a gap). They are also fetched when a machine comes back online.
- A drawing frame the browser drops no longer blocks later updates of the conversation.
- The hub repeats a failed subscription to a session after a machine reconnects.

## 0.23.36

- Notes about finished background tasks show the command with & < > as typed, not "&amp;" and "&gt;".
- The hint under the input box of a working Claude session says that a message you send now joins the turn (before: "a message is queued for this turn", also when nothing was queued).

## 0.23.35

- A Claude Code session whose turn ended while a shell, monitor, workflow or task still runs in the background now shows it: the mark and the pulsing ring in the tree, "Running in the background: 1 shell" in the conversation and the spinner in the input box (before: only background agents). The green "finished" dot comes when that work ends.
- The Claude Code registry status "shell" (turn ended, a shell runs) is read as idle, not as an unknown state.

## 0.23.34

- Answered question forms in the conversation (Claude Code, Codex, Antigravity) no longer react to the mouse: no highlight, no hand cursor, no "Enter sends the answer" tooltip. Links in them still open.

## 0.23.33

- Clicking the session that is already open in the sidebar no longer asks for a new name (a double click always did). Rename is in the row's right-click menu and next to the title in the session view.

## 0.23.32

- The dots in the session lists (sidebar, Overview) say one thing: filled green = the session finished and you have not opened it since. Otherwise the dot is an empty ring, pulsing while the session works. Opening the session in a focused window empties it in every browser (the hub keeps the marks); new work empties it too. Background agents count as work; a permission prompt does not finish a turn and keeps its own "!" mark.

## 0.23.31

- Antigravity: a session whose background tasks still run after the turn ("6 task(s) · /tasks" in agy's status line) shows as working, like one with running subagents. agy waits for them and goes on by itself, so the session looked stuck while it worked. A command agy leaves running in the background (a dev server) keeps the session shown as working until it stops.

## 0.23.30

- Antigravity: in auto mode agy still asks before every MCP tool call. The decision card now also offers "Allow in this conversation" (agy's own grant for the rest of the conversation), so the same tool stops asking again; grants saved to settings.json stay in the agy terminal.
- Antigravity: a session whose subagents are still running after the turn ("6 subagent(s)" in agy's status line) shows as working instead of idle.
- Projects: local projects. Add project can take a local folder on one machine instead of a git remote: choose an existing folder with a folder picker, or create a new one (inside the home directory, optionally with `git init`). It shows as a row on the Projects map and groups its sessions in the sidebar. Its workbench has Rename, Remove from Longhall (the folder stays) and Add git remote (the agent runs `git init` if needed and `git remote add origin <url>`, without pushing), after which the folder is a regular project's checkout on that machine. Folders without git and repositories without a remote can be made local projects in one click. The new agent methods `projects.dirs`, `projects.mkdir` and `projects.addRemote` are panel-only and audited.
- Audit log: a password in a remote URL is masked.
- Antigravity: changing the mode, model or effort while agy waits for a permission decision no longer kills it. The restart waits for the end of the turn, decisions included; the decision card keeps working meanwhile and says a restart is waiting. A restart that times out stops nothing.
- Antigravity: a decision card for a dialog that is gone, or that agy keeps after the answer, no longer stays with dead buttons. It disappears, or says to answer in the agy terminal.
- Antigravity: Longhall no longer passes `--effort` with a model id that already carries one (`gemini-3.8-flash-low`). agy refused such a pair and silently ran its last-used model. The new session dialog takes the effort from the model, an effort picked in the session header switches to the model id with that effort, and the model chip is marked when agy runs a different model than the session's recipe.

## 0.23.29

- New Antigravity sessions start in auto mode by default; the new session dialog remembers the mode picked last. Antigravity sessions the dispatcher starts without a mode start in auto too, when "Antigravity auto mode" is on in Settings > Dispatcher.
- No second confirmation of a decision already made: Allow once / Deny on an Antigravity decision card is sent at once, and a model, effort, mode (auto included) or Remote Control picked in a Longhall session's header restarts it without another dialog (a working session still restarts after its turn). Codex full access picked in the header applies without a dialog too. The Restart button and sessions Longhall did not start still ask.
- A message with a pasted image sent to a busy Claude Code session shows the image thumbnail while it is sending and waiting in Claude Code's queue, instead of the text "[1 image]".

## 0.23.28

- The new session dialog keeps the model you picked. When the machine went offline for a moment (an agent restart) while the dialog was open, the tool fell back to Claude Code and a fresh model list could put Antigravity back on Gemini 3.8 Flash (Low), so a session started on a model nobody chose. The tool now changes only when an online machine lacks it, a picked Antigravity or Codex model and effort survive any list refresh, the list on screen stays while it reloads, and the selected model is always one of the options.
- The dialog starts Antigravity on the model picked last time instead of always Gemini 3.8 Flash (Low).

## 0.23.27

- Price Gemini 4 Neon ($3 input, $15 output, $0.15 cached per 1M tokens) and Gemini 4 Hydrogen ($1.50, $7.50, $0.075) in the API-equivalent cost of Antigravity sessions. Sessions on these models used to show their usage as unpriced. The `xhigh` effort suffix (`gemini-4-neon-xhigh`, `gemini-4-hydrogen-xhigh`) is now recognised too.
- Limit headers spell Carbon, Neon and Hydrogen with a capital letter, like Argon.

## 0.23.26

- Deliver `fyi` messages from other sessions once the recipient's turn has ended. Since 0.23.15 an fyi went only together with another message, so one sent to an idle session waited forever while the panel said it would be delivered. An fyi now waits up to 2 minutes to be collected with other messages, then goes on its own; it still joins an active Codex turn and is never typed into a running Claude turn. An fyi for a session that has ended is marked failed instead of waiting.
- Answered question forms with several picked options show the right selection when a label contains a comma. Claude Code records such a label with a space after each comma, so those options used to land in "Other".

## 0.23.25

- Hide Codex subagent threads that were first seen before their rollout header was written. The agent cached the failed read for good, so such a thread showed as an untitled session in an unknown directory; it now reads the header again once the file grows.

## 0.23.24

- Show pasted Codex images as expandable thumbnails in conversation history. Retire the temporary send confirmation when the message appears in the transcript.
- Default new Codex sessions in the web panel to Full access and Never ask.

## 0.23.23

- Keep a pinned session in its original position after Clear in Claude Code, Codex and Antigravity. Reconnecting panels pick up the successor from the hub.
- Resolve library skill IDs from shared project instructions for all three tools. Session details record the selected copies, content hashes, delivery method and conflicts at start and resume. Matching tool results identify observed reads and invocations.

## 0.23.22

- Show Codex restarts in the session list, overview and conversation as soon as Restart is confirmed. While the thread reloads, the panel pauses the form and disables conflicting session actions.

## 0.23.21

- Fix Take over for Codex Desktop and CLI threads. The hub now forwards a confirmed takeover to the agent after the user closes the thread in its original client.

- Click a session title to rename it across Claude, Codex and Antigravity. Read-only sessions can have a saved panel name while the original client retains ownership.
- Use a shared decision card, waiting indicator and usage layout. Outstanding forms and terminal decisions can trigger waiting notifications. Desktop answers close their corresponding Codex questions when the panel reads the thread.

## 0.23.20

- Workers present the final outcome, relevant links and outstanding gaps in their own chat. Jarl can receive a short summary of a task the coordinator delegated.

## 0.23.19

- Coordinator reporting follows the delegated task. Sessions may send its final result once and keep direct user conversations and independently assigned work in the chat. Existing Codex threads receive this clarification on their next new turn.

## 0.23.18

- Restart waits for Codex to release the thread before resuming the same conversation. The session panel shows progress and the time of the last completed restart.
- Opening a Codex session shows its outstanding questions even when they were asked before the visible history page.

## 0.23.17

- Panel replies stay separate from informational session messages. Previously batched Codex form answers clear the form and waiting mark on reload. Queued forms track delivery and can be answered again after a confirmed cancellation or failure.

## 0.23.16

- Unanswered asynchronous Codex forms show a waiting mark beside their session and a link in Waiting for you, including before the conversation is opened and after reconnecting.

## 0.23.15

- Asynchronous Codex forms have Deny with an optional reason. The new-session dialog and settings accept full access with never ask, matching the agent and the dispatcher switch.
- Coordinator reports are limited to completed tasks and genuine blockers/questions; the watchdog no longer asks Codex for reports after intermediate turns.

- Codex threads get concise coordination instructions, including existing threads on their next turn. Typed service reports and worker messages are capped at 800 characters; informational messages never wake an idle session.

- Codex follow-ups from the panel and other sessions join the active turn. Due coordinator batches no longer wait for the Codex turn to end; approval and input requests still require a separate answer.
- Finished Codex turns produce a notification. Native Codex questions and MCP form/URL requests stay visible in the panel instead of being rejected as unsupported.
- Restart refreshes role instructions in the model-visible developer history, including edits to an unchanged role name. Failed thread unloads are reported instead of silently claiming success; the panel recognizes a successful Codex restart.
- Codex file-citation directives render as readable file paths. Code examples stay literal.
- New Codex sessions default to GPT-6.2 Astra with high reasoning; the model picker includes it even when a persistent provider has an older catalog.


## 0.23.14

Requested by the user. A coordinator session has its tools and a directory of its own.

- **A Claude Code coordinator has the Longhall MCP server in every directory.** The `sessions` and `orders` tools of a coordinator (role `jarl`) came only from Claude Code's own configuration, so a coordinator started in a directory without a `longhall` entry could not start or reach sessions. The agent now gives the server to every Claude Code session with that role, in the session's MCP config next to the team server, with the machine's dispatcher token file. It is left out when Claude Code already has a server of that name for the directory, added when a coordinator started earlier is restarted, and removed when the session's role changes. The bundled role allows the `sessions` tool.
- **The coordinator's home directory.** `~/longhall` (or `coordinatorDir` in `agent.json`), made by the agent on first use with a short README; nothing else is ever written there. A coordinator created without a directory starts in it (Claude Code, Codex, Antigravity; `cwd` may be left out in `sessions create` for role `jarl`). In the new session dialog, picking the coordinator role moves the directory there; another one can still be chosen. Its trust question is answered by the agent. A running coordinator stays where it is: a conversation is resumed only in the directory it was started in.
- `longhall create` takes `--tool codex` (with `--sandbox`, `--approval`) and `--tool antigravity`; `--role jarl` without `--cwd` starts in the coordinator's home.
- Agents report the feature `coordinator-home` and `coordinatorDir` in their machine facts.
- Agent, hub, panel and MCP report 0.23.14. Collector stays 0.13.0.

## 0.23.13

Reported by the user. The Deploy page no longer asks for a click on changes the automatic deploy takes by itself.

- With the automatic deploy on, a changed skill or role is deployed two to four minutes after the last edit (the first check after it stood unchanged for one interval). In that time the Deploy page listed it in the amber "not deployed" box with the Deploy button, the Deploy tab and the Armory icon counted it, and nothing said it needed no click. Now such a change is shown as "on the way, no click needed" in a neutral line with the time window; the preview opens on demand. A machine that also has changes needing a click (rules, MCP servers, settings) keeps the amber box for those and names the automatic ones in a second line.
- Counts that call for action (Deploy tab, Armory icon in the sidebar, "N to deploy" on Overview, the "Deploy N skill copies" button on Skills) leave out the changes the automatic deploy takes. A change it tried and could not write is counted and shown as waiting for a click again.
- `GET /api/armory/pending` marks such items with `auto: true` and adds `auto` per machine, `autoTotal` and `autoDeploy {enabled, intervalSec}`; `count` and `total` still count every change. The panel reads the list every minute instead of every two.
- The text of the switch says "2 to 4 minutes" instead of "about two minutes".
- Agent, hub, panel and MCP report 0.23.13. Collector stays 0.13.0.

## 0.23.12

Reported by the user. Two fixes around menus of the terminal (/mcp, /model, /config).

- **A slash command sent from the panel no longer walks into the menu it opens.** After sending a message the agent presses Enter again when the text still stands in the input box. On a loaded machine the screen showed `/mcp` in the box for over a second after the Enter had been taken, so the second and third Enter landed in the menu that had opened meanwhile and picked its first row. A slash command now gets one more Enter at most, and only after the text stood unchanged for 3 s.
- **A terminal menu shown in the panel takes the keyboard.** Arrow keys, Enter and Esc go to the terminal like the buttons below the menu, and the banner holds the focus (after the command that opened the menu and after each key), so a key press is no longer lost or answered by the system beep in the desktop app. Only for menus and settings screens: a dialog with numbered options (a permission request, a question) is never answered from the keyboard.
- Agent, hub, panel and MCP report 0.23.12. Collector stays 0.13.0.

## 0.23.11

Requested and reported by the user. Skills and roles no longer wait for a Deploy click; a question with previews can be answered with the terminal keys.

- **Automatic deploy of skill and role changes** (Armory > Deploy, a switch, off by default). When it is on, the hub checks the armories every two minutes. A change of a skill, of a role or of a library skill placed in a project folder is deployed to the machines it is bound to once it has stayed the same for one interval, so an edit in progress is not deployed half way. Rules files, MCP servers, settings, guards and team project settings always wait for Deploy.
  - A skill changed on the machine itself is never overwritten: it is skipped and stays in Drift, as with a manual deploy without "overwrite".
  - Nothing is deployed for a machine that is offline or while an armory cannot be read (a missing armory would look like removed skills).
  - A deploy that failed is not repeated until the content changes again.
  - Every automatic deploy writes the usual backups, a history row by `auto:armory` and an audit row; the Deploy page shows the last one. The switch (`POST /api/armory/auto-deploy`) is for the panel and the admin token only, never a service token.
- **A question with previews can be answered with the terminal keys.** When Claude Code does not take an answer given in the panel, the panel shows the terminal dialog with its option keys. Claude Code draws a question whose options have previews side by side, and there the option number only moves the cursor; Enter selects. The panel sent the number alone, so the question stayed open and the user could not answer it from the panel. Now, when the same question still stands 1.5 s after the number with the cursor on the picked option, the agent sends Enter (the screen is read right before it). Reported by the user.
- The explanatory notes above a deploy preview are folded into one line ("N notes"); errors stay visible.
- The hub emits an `armory` event after an automatic deploy, so the "Deploy" badge and the preview refresh.
- Agent, hub, panel and MCP report 0.23.11. Collector stays 0.13.0.

## 0.23.10

Reported by the user. One change in question forms.

- A text that several options carry in their preview is shown once. A form that asks to accept one text (a reply, a mail) often puts it in the preview of every option that sends it, because the terminal shows only the focused option's preview; the panel shows all options at once, so the same text appeared two or three times. Now the first option shows it and a later option with the same preview says "Same content as option N". Different previews are shown as before. In the live form, the answered form in the conversation, a Codex question and the expired form.
- Agent, hub, panel and MCP report 0.23.10. Collector stays 0.13.0.

## 0.23.9

Requested by the user. The decision relay no longer dies with a restart of the coordinator, and an answered question form stays in the conversation.

- **The active coordinator relays with its own session token.** The `team` tool of the `longhall-team` MCP has a new action `relay` (same fields as before: target machine and full session id, quote, subject, decidedAt, requestId), served by `POST /api/worker/relay`. The hub accepts it only from the session that is explicitly chosen as the active coordinator in the panel, and still checks live that it is a managed, non-adopted, running session with role `jarl`. No separate credential has to be created or rotated: after a restart the selection follows the coordinator (0.23.1) and the new session relays with its own token; the previous session no longer can. Targets are unchanged: Claude Code and Codex sessions Longhall started, which verify the record with `relay_get`.
- **A Claude Code coordinator gets the team MCP.** The hub mints the session token for coordinator sessions too (before, only for other sessions), on create and on the next restart of a coordinator that has none. An Antigravity coordinator keeps the dispatcher MCP.
- **Dedicated relay tokens follow the coordinator.** When the selection moves (the user's choice in the panel, or the hub following a restarted coordinator), every active relay token bound to the previous coordinator is bound to the new one; the audit records `service-token.rebind` with the token names. Before, such a token stayed bound to the ended session and every relay failed with 403 until an administrator created a new one. A token bound to a session that was never the selected coordinator is not moved.
- **An answered question form stays in the conversation as the form.** In Claude Code and Antigravity sessions an answered question is now shown as the locked form card: the picked options marked, option previews and links kept, the typed answer in its field, and "Answer recorded in the conversation"; a denied one says so with the reason. Before, it turned into a short list. A Codex question already stayed this way. A question that still waits for its answer keeps the short block, since the live form is shown below.
- Tests remove the temporary directories they create (`testing/tmpclean.mjs`, loaded by every `npm test` and offline browser script; `LONGHALL_KEEP_TMP=1` keeps them), and server tests with real agents no longer start an external CLI.
- Docs: `docs/decision-relay.md` ("Who can relay"), `docs/architecture.md`, the built-in coordinator role.
- Agent, hub, panel and MCP report 0.23.9. Collector stays 0.13.0.

## 0.23.8

Reported by the user. One fix in the question form.

- A long "Other answer" (and a long Deny reason) keeps its end in view while it is typed or dictated. The field grew past the visible part of a docked form and the form did not follow it, so the line being written went out of view under the buttons; measuring the field also made the form lose its scroll position. Now the form's position is kept, and when the field gets taller with the caret at its end, the end of the field is scrolled into view. A position chosen by hand stays while nothing is typed.
- Agent, hub, panel and MCP report 0.23.8. Collector stays 0.13.0.

## 0.23.7

Requested by the user. One correction in Armory > Library.

- The bar "N changes waiting for deploy" with "Review and deploy" is at the top of the library, above the three columns, and the review opens under it. It was at the bottom, below the fold on a long list.
- Agent, hub, panel and MCP report 0.23.7. Collector stays 0.13.0.

## 0.23.6

Requested by the user. One correction in Armory > Library.

- A role's "SKILLS IN THIS ROLE" is one table: the skill, one column per machine and the remove button in its own column. Each cell says where a session with the role gets the skill on that machine: "global" (every session there already has it, the role adds nothing), "role" (only sessions with this role get it there), "differs", "not available" or "missing". It was a list of boxed rows with sentence chips that wrapped differently in every row.
- Agent, hub, panel and MCP report 0.23.6. Collector stays 0.13.0.

## 0.23.5

Requested by the user. One correction in the session view.

- The text Claude wrote before a pending question is read from the terminal screen (it is not in the transcript until the question is answered), where a markdown table is drawn with box characters. In the panel those lines wrapped and the table fell apart. A drawn table is now turned back into a markdown table (wrapped cells joined, the first row as the header); a frame that is not a table keeps its drawing in a code block. Bold and italics are still missing in that text until the answer, because the screen is read as plain text.
- Agent, hub, panel and MCP report 0.23.5. Collector stays 0.13.0.

## 0.23.4

Requested by the user after working in Armory > Library and in the session view with real data.

- **Large windows for reading and editing.** A skill's files ("View files"), the skill editor, a role's prompt and the differences between a project copy and the library open in a large modal (side by side or unified, long lines wrap). The differences were squeezed into the narrow detail column and cut off; the editor was 640 px wide.
- **Remove a skill from a project.** Every copy in a project folder has "Remove from this project", also on a remote machine. The folder is copied to the backup location first. For a folder tracked in git the removal shows in `git status` of that checkout, with an option to commit it there locally (never pushed). A folder that Longhall delivered is removed by unticking the project instead.
- **Built-in roles in the library.** A new group "Built-in" lists the roles that ship with Longhall with their prompt, settings and skills, per machine. They are replaced by every update, so they are customised through a role of the same name in the Private section that extends the built-in one ("Customize"): add to the prompt or, with "Replace the base prompt", use only your own text while the built-in skills, agents and hooks still apply; copy a built-in skill into the layer to edit it. A machine's local addition (`<role>.local.md`) can be read and edited there too.
- Any library role: edit the prompt and the role's own skill files, title, description, model and effort in the panel.
- **Session view.** The status line (machine, directory, model, effort, mode) stays visible while a question form or a permission prompt is shown. For a question form of a Claude Code session the model can be changed before answering: "Answer on <model>" interrupts the turn, switches the model for this session and sends the answers as a message, so the new model reads the question and the answers. A failed interrupt leaves the form open; if the model cannot be switched the answers are sent on the current model and the panel says so. Other setting changes during a pending form still apply when the turn ends, and the panel says that too.
- Agents announce `answer-on-model`, `project-skills-remove-plan`, `roles-read`, `role-overlay-rw` and `role-replace-prompt`. Agent, hub, panel and MCP report 0.23.4. Collector stays 0.13.0.

## 0.23.3

Requested by the user after the first use of Armory > Library with real data.

- **Speed.** The Library screen took about 5 seconds to load and close to 10 seconds per click, because nothing was cached. The hub now keeps the armory trees (re-read only when a file's stat data changed), the computed delivery, the per-machine previews (20 s) and the per-project facts (repository status, skill folders: 30 s), serves an older value while a new one is read and says how old the view is. Calls to machines run in parallel and the pending list shares the previews with the library view. Refresh reads everything fresh; a deploy always reads fresh. Changes made by hand on a machine show after up to 30 seconds, or at once with Refresh.
- Panel: the screen shows at once with a skeleton, the pending list loads on its own, grid cells, tool switches and role rows flip immediately and roll back if the hub refuses, and a write no longer re-reads the library.
- **Roles in the table.** In a skill's "WHERE IT GOES" grid, roles are rows: global roles under "All projects", project roles under their project, each with one "in role" tick. A role gets its project in the role's details (stored as `project` in the role's `longhall.json`; grouping only, delivery is unchanged). The separate "IN ROLES" list is gone.
- **Actions on copies in project folders.** A folder in a project that Longhall did not write had only a "differs from library" label. It now has "Show differences" (per file, with a line diff), "Take this version into the library" and "Replace with the library version" (the folder is moved to the backup location, never deleted, and the skill is bound to the project as a local link; refused for a folder tracked in git, with the reason).
- Agents announce `library-copy-replace`. Agent, hub, panel and MCP report 0.23.3. Collector stays 0.13.0.

## 0.23.2

Requested by the user. One correction in the panel.

- Armory > Library: once `bindings.json` is the source, the comparison with the old node mappings is shown as plain, collapsed information ("Differs from the old node mappings in N places. Expected after changes made in the library"). It was shown as an amber warning with a list of differences, although those differences are exactly what was changed in the library, for example after moving skills to a team section.
- Agent, hub, panel and MCP report 0.23.2. Collector stays 0.13.0.

## 0.23.1

Requested by the user. Three corrections found while moving real data into the library.

- **Team plugin with bindings in use.** A skill or role of a team armory that has no binding for a machine is no longer handed out there by the team plugin. Moving skills into a team section made the plugin start delivering them on a machine where they were deliberately not bound. The plugin still carries what a stored `directories` record lists (whatever it delivered before the switch to `bindings.json`), and rules and guards as before. The deploy preview says how many team items are not bound to the machine. Without `bindings.json` nothing changes.
- **The active Jarl follows a restarted session.** The selection was tied to one session id: after the coordinator session ended and was started again, the panel showed it as unavailable, other sessions saw no coordinator and their reports queued for a session that would never read them, until the user chose again by hand. The hub now moves the selection by itself when the selected session has ended and exactly one eligible session with the Jarl role and the same name exists on the same machine. Reports collected in the meantime are delivered to it in order. A different name, two candidates or an offline machine never trigger it, so assigning the role alone cannot take over the function. The audit log marks the change as `auto:restart`.
- **Proposals.** A proposal that changes `bindings.json` is checked together with its own files, so one proposal can add a skill and its binding, or remove both.
- A sweep of the report queue that fired while the hub was shutting down no longer raises an unhandled error.
- Agent, hub, panel and MCP report 0.23.1. Collector stays 0.13.0.

## 0.23.0

Requested by the user. The armory becomes one library with sections: what goes where is stored as bindings, skills can be bound to single projects, roles point at library skills, and the Library screen edits all of it. Nothing changes on any machine until `bindings.json` is switched on and bindings are edited.

- **Bindings as the source.** A file `bindings.json` in the personal armory records which skill or role goes to which machines and tools. "Use bindings.json" in Armory > Library writes it from the current node mappings after checking that the result is the same. The `skills` and `roles` lists in `nodes/<node>.json` are then kept as a generated copy, so an older hub still delivers the same set. Without the file everything works as before.
- Roles of a team armory that have a binding are delivered as session roles, like personal roles. A team skill with a binding is not delivered a second time through the team plugin.
- **Roles point at skills.** A role can list library skills (`"skills": ["<section>/<name>", "repo:<project>/<name>"]`) instead of carrying copies. At session start a role skill the session already sees with the same content is not added again; one with the same name and different content is left out with a note.
- **Skills for one project, local link.** A binding can target a single project: Claude Code gets a link in `.claude/skills`, Codex and Antigravity share one real copy in `.agents/skills`, in the checkout and in every worktree of it. Nothing appears in `git status` (a managed block in `.git/info/exclude`). Longhall never writes where a path is tracked in git, belongs to someone else or sits behind a linked skills folder; such a place is shown as a conflict with its reason. Changed entries are drift and are not overwritten. A project gets no second copy of a skill the machine already delivers to every project.
- **Skills for one project, copy in the repository.** For projects that must work without Longhall the skill lives as committed files with a marker `.claude/skills/.library.json`. When the library is newer, "Prepare branch" makes a new branch in a new worktree with one commit; Longhall never pushes, merges or touches the main checkout. A skill edited in the repository shows as "changed in repo" and can be accepted into the library.
- **Library screen.** New layout with sections, skills and roles; a grid "WHERE IT GOES" (all projects and single projects by machine), tool switches, roles of a skill and skills of a role, an editor for `SKILL.md`, the state of every project place, and a bar with everything waiting for deploy and "Deploy to all linked places".
- **Import with origin.** A skill can be imported from a project folder, from a machine or from a git repository into a section; where it came from is recorded. A git import reads one folder from a shallow clone, runs nothing from it and has size limits. "Connect to library" takes a skill that exists only in a repository into the library.
- **Visibility.** Armory > Library can record which skills a session sees on every machine, tool and project and compare a later state with it, to confirm that a change of bindings or a move between sections altered nothing unintended.
- With `bindings.json` in use the node skill and role lists can no longer be edited directly (the older Skills screen points to the Library), a bound skill or role cannot be removed, and adopting a skill from a machine creates its binding. A skill that a role lists cannot be removed either, and a role with a broken skill reference is kept on the machines instead of being removed.
- A team skill that has a binding for a machine is delivered by that binding only and is left out of the team plugin there; team skills without a binding stay in the plugin.
- Projects: the first `POST /api/projects/add` on a fresh hub no longer answers `NOT_READY`.
- MCP: the `armory` tool has a read-only action `library`. Sessions still change the armory only through proposals.
- Agents announce `armory-bindings`, `role-skill-refs`, `library-projects`, `library-repo-copy` and `library-import`; with an older agent the matching part is skipped and the panel says so. After a hub rollback to 0.22.0 a role that already uses a `skills` list is not delivered until the list is removed.
- Verified on an isolated hub with a real agent, real git repositories and the panel in a headless browser. Not included: import from a plain URL. Reading of the project links and copies by the coding tools themselves was checked against their documentation, not observed in a live session of each tool. Known limit: the git exclude entries are shared by all worktrees of a repository, so a hand-made skill folder of the same name in another worktree is hidden from `git status` (Longhall leaves it alone and reports a conflict).
- Agent, hub, panel and MCP report 0.23.0. Collector stays 0.13.0.

## 0.22.0

Requested by the user. Routines can depend on plan usage in more ways: several limits per routine, a stop when a limit is reached during a run, and a retry of a run skipped at a limit.

- **Several usage limits per routine.** A routine had one threshold on one limit. It now has a list of rules, each with its own limit (for example the 5-hour limit and the weekly limit of one model), a "skip at" value and a "stop at" value. A run starts only when every rule allows it. Existing routines keep their single threshold as one rule and behave as before.
- **Stop at a limit.** When a limit reaches a rule's "stop at" value during a run, the hub interrupts the current turn and records the run as `stopped (limit)` with the reading in the reason. The session is left open so the work can be continued by hand, also when the routine ends its sessions after a run. A notification is sent. The post step runs only when it is set to run always. Order routines are interrupted the same way and wait with the reason. A limit that is already at its stop value also skips the start. Without a reading nothing is stopped.
- **Retry after a limit skip.** New optional setting "Retry a skipped run within N h" (off by default). A scheduled run skipped at a limit then runs once when the limits allow it again: checked after the limit's reset time or every 5 minutes, until the window ends, the next scheduled run is due or the routine is edited or disabled. "Run now" is never retried. The pending retry is shown on the routine page and survives a hub restart.
- Panel: the routine editors have a "Usage limits" block (limit, skip at, stop at per row, up to 6) in place of the two threshold fields; the run log shows `stopped (limit)` and the readings of every rule in the run's tooltip; the list shows a short summary of the rules.
- API and MCP: routine input takes `limitRules` (`[{limitId, skipAtPct, stopAtPct}]`) and `limitRetryHours`; the view adds `limitRules`, `limitRetryHours` and `limitRetry`. `limitThresholdPct` and `limitId` still work and mirror the first rule. Runs store the readings of all rules in `data.limits`.
- Hub only: no agent change is needed, the stop uses the existing interrupt. New columns `routines.limit_rules`, `limit_retry_hours`, `limit_retry` (additive).
- Verified against a fake agent and fake readings in tests, and through the real API and panel on a test hub; the stop of a real coding session at a real limit has not been observed yet.
- Changelog: 0.19.0 and 0.19.1 were marked "unreleased" although both are part of every release since; the marks are removed.
- Agent, hub, panel and MCP report 0.22.0. Collector stays 0.13.0.

## 0.21.1

Requested by the user. The Windows (WSL2) bootstrap was run on a real Windows machine for the first time (Windows Server 2025, without anyone at the keyboard) and the problems it showed are fixed.

- Windows bootstrap: a second Windows user of the same computer can add the keep-alive task. Task names are shared by all users, so that user gets `Longhall WSL keep-alive (USERNAME)`; another user's task is never replaced.
- Windows bootstrap: a keep-alive task that could not be created is reported instead of being announced as "created and started", and "started" is printed only when the task is running. Without an interactive sign-in it says the task starts at the next sign-in.
- Windows bootstrap: the closing summary shows the panel port passed with `--port` (it always showed 8740).
- Windows bootstrap: the Ubuntu step names the command that really runs and says that Windows Server asks for administrator permission again.
- Documentation: results of the Windows run and what is still unverified (Windows 10 and 11 desktops, the UAC window, Ubuntu's first start, arrow keys, the browser) in `docs/windows-validation.md`; the installation guide says "partly verified".
- No changes to the agent, hub, panel or MCP besides the version: they report 0.21.1. Collector stays 0.13.0.

## 0.21.0

Requested by the user. Second step of the installation for new users: the hub can move, and Windows gets a bootstrap.

- **`longhall hub move user@server`** moves a hub to another computer, for example from a laptop to an always-on server. Orders, routines, history, settings, sign-ins and pairings move with it. The old hub computer becomes a joined computer with the same name and the same panel address (`http://localhost:<port>`), so its browser sign-in and tool registrations keep working.
- The hub's data is never served by two hubs at once. An interrupted move continues when the command is run again; until the new hub has started with the data, a failure brings the old hub back by itself.
- **`longhall hub move --undo`** stops the new hub and restores the old one from a copy that is kept in the installation and never deleted automatically.
- **`longhall rehome user@server`** points another joined computer at the moved hub. `hub move` prints this command for every joined computer.
- A move is refused with an explanation when an armory repository lives on the hub's own disk or when machines were added over SSH from the hub (`--accept-manual-work` overrides), and when the published release is older than the hub.
- Setup page: a note under "Another computer" about moving the hub later.
- **Windows (WSL2) bootstrap** `install/get.ps1`: checks Windows and WSL2, installs Ubuntu when missing, turns on systemd, offers a keep-alive task at sign-in and runs the Linux installer inside Ubuntu. It is not yet verified on a real Windows machine and not published; `docs/windows-validation.md` has the validation plan.
- Agent, hub, panel and MCP report 0.21.0. Collector stays 0.13.0.

## 0.20.1

Requested by the user. Cleanup before the release archive is offered publicly.

- Panel: plan limit reset times are shown in the viewer's own time zone (they were always shown in one fixed zone).
- The Builder role no longer carries personal writing-style rules (dashes, blockquotes).
- The release archive no longer includes `roles/README.md`, test files of the roles, `install/bundle.mjs` or source maps.
- Examples in the panel and in validation messages are neutral (`mcp__tracker__*`, `Europe/Berlin`).
- Source comments no longer mention internal order numbers or session names. No behaviour changes besides the time zone.
- Agent, hub, panel and MCP report 0.20.1. Collector stays 0.13.0.

## 0.20.0

Requested by the user. First step of an installation for new users: one command, one question, the rest in the panel.

- **One-command installation.** `curl -fsSL https://longhall.ai/install.sh | bash` checks the platform (macOS, Linux, Ubuntu under WSL2), installs Node.js 24 and tmux when they are missing, downloads a prebuilt release, verifies its SHA-256 and starts the wizard. Nothing is compiled on the user's machine. The URLs go live when a release is published.
- **One question: where the hub lives.** This computer, a hub you already have, or a server you own (the hub is installed there over SSH, then this computer joins it). The machine name, services and the rest get defaults; a summary and one confirmation follow.
- **SSH set up the way a person expects.** An unknown host shows OpenSSH's own fingerprint question; when key login does not work, the wizard offers to create a dedicated key and authorise it with one password entry. Host key checking is never turned off.
- **Setup page in the panel** (`#/welcome`). A new hub opens it after the first sign-in: coding tools, project folders, phone, another computer, first session. It stays reachable from Settings. Existing hubs are not sent there.
- **Coding tools show their real state**: not installed, sign-in needed or ready, for Claude Code, Codex and Antigravity on every machine, with the commands to install or sign in and "Check again". An answer Longhall does not recognise is shown as "could not check", never as signed out.
- **Another computer** gets a ready command to copy from the setup page.
- `longhall update` without `--source` downloads and verifies the latest release. `node install/bundle.mjs --out DIR` builds the release archive, its checksum and `latest.json`.
- New: agent RPC `engines.status` (feature `engines`), `GET /api/machines/:m/engines`, `GET` and `POST /api/onboarding`, `POST /api/onboarding/start` (admin token only), optional `installUrl` in `server.json`.
- Not in this release: moving a hub to another machine, and the PowerShell bootstrap for Windows (WSL2 works by running the command inside Ubuntu).
- Agent, hub, panel and MCP report 0.20.0. Collector stays 0.13.0.

## 0.19.2

- Panel: a message typed while Claude Code is working no longer disappears from the conversation after a minute. It stays visible until the transcript shows it, or until a minute after the session stops working.

## 0.19.1

Requested by the user. Second step of turning Armory into a library.

- **Codex no longer lists a skill twice.** Where `~/.agents/skills` is a link to `~/.claude/skills`, Codex already reads every Claude Code skill there, so Longhall keeps no second copy in `~/.codex/skills`. The next deploy removes the managed copies, with a backup.
- Codex keeps its own copy when there is no such link, when the node is not enrolled for Claude Code, or when the Claude Code copy is different or skipped.
- The inventory shows skills Codex reads through the link as delivered. A skill excluded from Codex gets a note in the preview, because the link still shows it.
- Agent, hub, panel and MCP report 0.19.1. Collector stays 0.13.0.

## 0.19.0

Requested by the user. First step of turning Armory into a library. This release only reads: deploys, files and machines work as before.

- **Armory > Library** shows the armories as one library of sections with skills and roles. The private section stands apart from shared ones.
- Each skill and role shows where it goes (scope, machines, tools), the roles that carry it and its copies in project folders, marked as the same as the library or different. Skills that live only in a project are listed under that project.
- Longhall derives a binding record for every item from today's node mappings and checks it against what the deploy computes. The page shows the number of places and any difference.
- `GET /api/armory/library` returns the sections, bindings and check.
- Agent, hub, panel and MCP report 0.19.0. Collector stays 0.13.0.

## 0.18.35 - unreleased

Requested by the user.

- **A session stopped on its plan limit or credits resumes by itself after the reset** (Claude Code, Codex and Antigravity; the 5-hour window and the weekly one). When a reading taken after the reset shows the limit is free, Longhall sends the session one message to continue the interrupted work; without such a reading it gets one try 10 minutes after the reset.
- It never types into an open dialog or form, a draft, a running turn, a routine run or a session Longhall did not start. At most 3 resumes per session in 24 hours, 30 minutes apart, one session at a time. The banner says the session will resume and has a "Don't resume" switch for the current stop. A resume leaves one notification.
- A stop with a 5-hour window that ended while the weekly window is full now waits for the weekly reset.
- Agent, hub, panel and MCP report 0.18.35. Collector stays 0.13.0.

## 0.18.34 - unreleased

Reported by the user (an Antigravity session ran out of Claude credits and the panel showed nothing).

- **A session stopped on its plan limit or credits says so, for every tool.** Claude Code's "You've hit your limit" and "out of credits", Codex's usage limit errors and Antigravity's "credits balance is too low" (which agy shows only on its terminal screen) become one state: a banner in the conversation with the message and the reset time, a red mark on the session list and one notification a day per session.
- **The usage meters refresh at once.** A stop asks for a fresh reading of that provider instead of waiting for the next probe (up to 15 minutes). The stop goes away when the session continues or a newer reading shows the limit is free again.
- Agent, hub, panel and MCP report 0.18.34. Collector stays 0.13.0.

## 0.18.33 - unreleased

Reported by the user (a long Antigravity turn looked hung and messages got no reaction).

- **A message to a working Antigravity session joins the running turn** after agy's current step, as in Claude Code, and stands in the conversation at once ("added to the running turn") until the transcript has it. Before, the panel kept it in the hub's queue until the whole turn ended, which took minutes. Messages from Jarl and other sessions still wait for the end of the turn.
- A queued message in agy's own input ("Press up to edit queued messages" in the footer) no longer hides that the session is working.
- Agent, hub, panel and MCP report 0.18.33. Collector stays 0.13.0.

## 0.18.32 - unreleased

Reported by the user (every option of an Antigravity decision was greyed out).

- **Antigravity decisions can be answered in the panel.** The card offered Allow once and Deny only for one exact layout of a command dialog. A command with the "Reason:" line Auto mode adds, a new file ("Yes, allow creation") or an MCP tool ("Yes, allow tool call") showed every option as "in terminal". Now any permission dialog that names what it asks about gets its one-time Allow and Deny. The "always" answers stay in the terminal.
- The mode of an Antigravity session stays known while a dialog is open (the status line was read only with an input box on the screen, so the field went blank).
- Agent, hub, panel and MCP report 0.18.32. Collector stays 0.13.0.

## 0.18.31 - unreleased

Reported by Jarl (a session started with mode default showed `auto`) and the user.

- **Antigravity's Default mode now really is Default.** The `auto` in the panel was correct (it is read from agy's status line); the mode Longhall asked for was not applied. agy without a saved mode starts in Auto, which approves file edits and safe commands without asking, and Longhall passed no flag for Default because agy has none. A session started or restarted as Default now gets `agentMode: ""` in its own `--settings` file (never saved to the user's settings), and its mode is checked on the status line after the start; a mismatch is switched or reported in the start notes. New Default sessions therefore ask before writing files. `toolPermission=request-review` in agy's log is not the session's mode: it is there in Auto too.
- No Shift+Tab is sent before agy shows its status line.
- **An Antigravity session with background tasks shows that it works.** agy lists running tasks between the input box and a second rule, and the screen parser then found no input box: the state fell to `unknown` (no "working" row) and the mode and model read from the status line were lost.
- agy's messages to its model (`<SYSTEM_MESSAGE>`: reminders, finished background tasks, a role's text) no longer appear as conversation text; "show technical" shows them without the wrapper.
- Agent, hub, panel and MCP report 0.18.31. Collector stays 0.13.0.

## 0.18.30 - unreleased

Found by the live check of 0.18.29.

- A form no longer stays in the panel after its session is closed. Closing or restarting an Antigravity session ends its open forms, and a hook that dies while it waits (any tool) takes its request off the panel at once: the agent's half-open socket hid the end of the hook until the request timed out, up to 24 h later.
- Agent, hub, panel and MCP report 0.18.30. Collector stays 0.13.0.

## 0.18.29 - unreleased

Reported by the user.

- **Antigravity sessions take a Longhall role**, in the new session dialog and in the session settings (a restart with the same conversation). The role text goes in as a system message, again after a restart or a compaction. A role's PreToolUse hooks run on agy's tools, so the Builder guard refuses `git push` and external sending as in Claude Code. A role with other hook events or with permission rules is refused with a clear error. A Builder on Antigravity does not get its own git worktree yet.
- **Antigravity sessions are connected to Longhall**: a session Longhall starts or restarts gets the team MCP (Jarl and its peers), and a Jarl on Antigravity gets the coordinator's MCP and can be chosen as the active Jarl.
- **Antigravity questions are panel forms**: `ask_question` shows the same card as Claude's, and the answer goes back to the model. Without a decision agy shows its own question in the terminal. In the conversation the question appears with its answer.
- These come from one Longhall plugin in `~/.gemini/config/plugins/longhall`, installed when the agent first starts or restarts an Antigravity session. Without a Longhall session's environment its hooks exit at once and its MCP server has no tools. A running session gets all this after a restart.
- **Closing the open session (any tool) goes to the active Jarl**, or to the board when there is none or Jarl itself was closed. Closing another session from the list stays where you are.
- Offline browser test `e2e/offline/agyparity.mjs` (Chromium and WebKit, no hub).
- Agent, hub, panel and MCP report 0.18.29. Collector stays 0.13.0.

## 0.18.28 - unreleased

Reported by the user.

- A "!" command in the conversation (typed or started with Run) and its output are one block within the conversation column. Before, a long command was a one-line chip that ran past the column under the side panel, and its output was a separate box.
- The line sent with Run no longer stays below the result as a "sent" chat bubble for a minute: the panel now recognises it in the transcript, where Claude Code records it as a shell command. Until then it shows as the same block.
- Long slash commands wrap instead of leaving the column.
- Offline browser test `e2e/offline/shellrun.mjs` (Chromium and WebKit, no hub).
- Agent, hub, panel and MCP report 0.18.28. Collector stays 0.13.0.

## 0.18.27 - unreleased

Reported by the user.

- Decision forms have clickable links: http(s) addresses and Markdown links in the question, the option descriptions and the previews open in a new tab (`rel="noopener noreferrer"`). A click or Enter on a link neither picks an option nor sends the form. Other schemes (`javascript:`, `data:`, `file:` and so on) stay plain text, as do addresses with `user@` in the host; a Markdown label written as an address of another host shows the real address.
- Covers Claude's question card, the expired form, Codex questions (the same component), the answered question in the conversation and the phone view. Text read from a terminal screen (including Antigravity dialogs) is not linked, because the screen cuts long addresses.
- An option with links is a box with a transparent button over it, because a link inside a `<button>` is invalid HTML. Options without links are unchanged.
- In Longhall.app local addresses stay text: the app would load them in its only window, in place of the panel.
- Offline browser test `e2e/offline/formlinks.mjs` (Chromium and WebKit, no hub).
- Agent, hub, panel and MCP report 0.18.27. Collector stays 0.13.0.

## 0.18.26 - unreleased

Reported by the user.

- The weekly Claude limit showed 100% while Claude Code showed 85%. The week had a reset in its middle (100% on Wednesday, 0% on Thursday morning, `resets_at` unchanged). The agents mark the readings after such a reset with `since`, but the hub took the mark into account only for a drop of 20 points or more below the part before it; once usage grew back to 81% or more, the hub joined the new readings to the old part and showed its 100%. A reading marked `since` now ends the part before that moment at any level (`windowSegment`). The fix is in the hub's reconciliation; the agents need no update.
- Agent, hub, panel and MCP report 0.18.26. Collector stays 0.13.0.

## 0.18.25 - unreleased

Reported by the user.

- A click on an image in the conversation (pasted, from a tool result or sent with SendUserFile) opens it over the panel instead of a new-tab link. Escape, the X in the top right corner or a click beside the image closes it. In Longhall.app the link replaced the panel in its only window, with no way back but the context menu. Outside the app Cmd/Ctrl/middle click and the button next to the X still open the image in a new tab; the app has no such button.
- Offline browser test `e2e/offline/lightbox.mjs` (Chromium and WebKit, no hub).
- Agent, hub, panel and MCP report 0.18.25. Collector stays 0.13.0.

## 0.18.24 - unreleased

Reported by the user.

- Files Claude sends to the user with SendUserFile now show in the conversation: the caption as a message and the images themselves (up to 560 px wide, click opens the full size), other files as a path and size. Before, the call sat in a collapsed tool group ("SendUserFile") and the panel showed at most the terminal's "[image] path" lines, so the screenshots could not be seen without opening the files by hand.
- The agent serves such an image with `sessions.image {line, file: k}` (hub: `/image?line=&file=k`): only file k of that transcript line's SendUserFile result, only an absolute path, at most 25 MB, and only when the bytes are a PNG, JPEG, GIF or WebP image. Older agents answer "no image" and the panel shows the file as unavailable.
- Agent, hub, panel and MCP report 0.18.24. Collector stays 0.13.0.

## 0.18.23 - unreleased

Reported by the user.

- A message sent from the panel to an idle Claude session could stay in the terminal input box while the panel showed it as sent: right after the Enter the box looked empty on two readings, the send counted as done, then Claude Code put the text back (a long session with a screenshot path). For an idle session with Longhall hooks the proof is now the UserPromptSubmit hook: an empty box alone is not enough, the agent waits up to 12 s and presses Enter again when the text comes back. With no hook but an empty box the send still counts (a lost hook must not cause a double send) and the box is watched for 30 s more: the same text back in an idle session gets one more Enter. Slash commands (`/clear`, `/rename`) and sessions without hook events keep the old check.
- Agent, hub, panel and MCP report 0.18.23. Collector stays 0.13.0.

## 0.18.22 - unreleased

Order #202, reported by Jarl.

- Restart of a session created as a fork (`create -- --resume X --fork-session`, or restored that way) ended it instead of resuming it: the recipe kept `--resume X --fork-session` in extraArgs and the restart added its own `--resume <id>`. When resuming, the flags that pick the conversation (`--resume`, `-r`, `--continue`, `-c`, `--fork-session`, `--session-id`) are left out of extraArgs; a create still passes them (that is the fork).
- Restart of a session waiting for the user (a question, a permission or a plan, or any dialog on its screen) is refused at once with DIALOG_OPEN and says why; it used to wait for the answer until the caller's HTTP client gave up (UND_ERR_HEADERS_TIMEOUT after minutes). A working session is waited for up to 240 s by default (was 300 s, longer than a Node client waits for the answer), then a clear "nothing was restarted, try after its turn".
- Agent, hub, panel and MCP report 0.18.22. Collector stays 0.13.0.

## 0.18.21 - unreleased

- The message box of a Claude Code session empties as soon as Enter is pressed. The message already stood in the conversation as pending, but the box kept the text until the hub answered (the agent pastes it and waits for Claude Code to take it: 0.7-2 s), so it sat in both places. A refused send puts the text back unless something new was typed meanwhile.
- Prompts (prompt cleanup): the Jarl role (ROLE.md, agents/jarl.md) is shorter and no longer says that every user task gets a new session or that workers commission sessions through Jarl. Ordinary work is done in the session or with subagents; a new session or order, or handing work to another session, only when the user asks for it or approves it in a question dialog; a worker's request for one needs the same approval. The dispatcher MCP instructions say the same, the team MCP adds that sessions do their own work, and the order brief tells the session not to ask for more sessions unless the brief says so. Version numbers left the MCP tool descriptions; the Builder skills point to the role's rules instead of repeating them.
- Agent, hub, panel and MCP report 0.18.21. Collector stays 0.13.0.

## 0.18.20 - unreleased

- Session limit: Jarl and other sessions (service tokens: the dispatcher MCP, an order started through it) cannot start a new session while 8 sessions started that way worked in the last 60 minutes. The hub answers 409 SESSION_LIMIT with the counted sessions and nothing is started. Sessions the user starts in the panel and routine runs are not limited and never count; neither do coordinator sessions and the names in the exempt list (LONGHALL by default). Settings > Dispatcher > Session limit changes the number, the window and the exempt names (web panel only, audited) and shows what counts now.
- Agent, hub, panel and MCP report 0.18.20. Collector stays 0.13.0.

## 0.18.19 - unreleased

- Question and permission forms keep their scroll position. When the dock built a card again (its request missing from one snapshot and back) or showed it again after folding, the browser put the scrolled form back at the top: a form scrolled to its bottom jumped up and the last "Other answer" field went out of view under the buttons (seen in Longhall.app). The position is kept per request and restored (Claude question and permission cards, Codex questions). Offline browser tests cover a long form at the bottom: idle, live snapshots, the wheel, picking, typing, a rebuilt card, fold and open.
- Agent, hub, panel and MCP report 0.18.19. Collector stays 0.13.0.

## 0.18.18 - unreleased

- Report watch (0.18.17, L5): a Claude Code session counts as at rest also in "waiting" (the idle prompt Claude Code shows about a minute after a turn), unless a dialog is open. Before, the check after the grace minute usually found "waiting" and said nothing. For Codex "waiting" stays a question inside a running turn.
- Agent, hub, panel and MCP report 0.18.18. Collector stays 0.13.0.

## 0.18.17 - unreleased

Order #202 (C11 and C12), on top of 0.18.16.

- The hub tells the coordinator when an order session ends a turn without reporting (L5): no team send to the coordinator and no new result on its order during the turn. After a minute of idle, one collected notice goes to Jarl (delivered with other reports, after its turn). Once per session, until the session reports again; waiting for the user (a question or permission) does not count as the end of a turn. Jarl no longer needs to poll histories or orders to notice a silent session.
- Roles can set `autoCompactWindow` in `longhall.json` (whole tokens, 100000 to 1000000, inherited along `extends`); the agent writes it into the session's Claude Code settings, so the session compacts at that size instead of near the full window (L7). The shipped Jarl compacts at 250000. It applies from the next start or restart of a Jarl session.
- The panel shows a warning next to the context ring of a Jarl session above 250k tokens ("... - compact"), with what it costs and what to do.
- The team MCP tells sessions to report to the coordinator only with `team send`, never with Claude Code's own SendMessage, and not to copy it on messages between sessions (L9).
- Agent, hub, panel and MCP report 0.18.17. Collector stays 0.13.0.

## 0.18.16 - unreleased

Order #202 (C9 and part of C11), on top of 0.18.15.

- Messages for the coordinator (Jarl) are collected on the hub instead of being typed into its running turn. `team send` to the coordinator, and `sessions send` without `force` from a service token, wait until its turn ends and arrive as one message that lists all of them (blockers and questions first). A `result` waits up to 2 minutes for more reports; a `blocker` or `question` goes as soon as the turn ends; an `fyi` never starts a turn on its own and rides along with the next delivery (after 4 hours it is delivered anyway). A batch that waits more than 15 minutes behind a turn that does not end is typed into it, so a stuck state loses nothing. Held messages cost no agent call. Messages between other sessions are unchanged.
- `team send` and MCP `sessions send` take `kind`: `result` (default), `blocker`, `question` or `fyi`. The kind shows in the message header and in the panel's queue bar.
- The same text from the same sender to the coordinator is not queued twice: while the first one waits, or for 10 minutes after it was delivered, the send answers "not sent again".
- Plain messages no longer wait behind collected ones held for the coordinator. When the coordinator session ends or is replaced (restart, `/clear`, another Jarl), its collected reports move to the current coordinator instead of failing.
- Agent, hub, panel and MCP report 0.18.16. Collector stays 0.13.0.

## 0.18.15 - unreleased

Order #202 (collective fixes of 19.11), on top of 0.18.14.

- Permission and question cards: a decision that Claude Code does not take is no longer lost silently. After `permissions.respond`, the agent rereads the terminal for about 8 s. If the same dialog is still open and no new request explains it, the request is kept as `unapplied` with the decision, the Deny reason and the answers. The panel then shows the terminal dialog at once with a warning, the text that was sent, a Copy button and, for Deny, "Reject in the terminal and send the reason" (Esc, then the reason as a message; if the send fails, the reason goes into the input box).
- Dictation into card fields (Wispr Flow, macOS dictation) counts while it is still a composition, so the placeholder no longer shows under the text and "Send answer" turns on. Text dictated into "Other answer" survives Deny moving the focus. The field also stopped doubling composed text in Chromium: React no longer rewrites `defaultValue` of an untouched field.
- "Other answer" and the Deny reason wrap and grow, up to 40% of the window height. The reason is now multi-line (Shift+Enter adds a line). With a reason typed, Deny is the highlighted default button and Enter sends it.
- Picks, "Other answer" text and the Deny reason are kept in the browser per request until the hub confirms the answer (48 h at most). They survive a reload and the card being shown again. A refused answer keeps the card and the text, and the panel does not reload itself during a composition.
- Pinned and Recent leave out closed sessions: ended sessions, and Claude Code sessions with neither a process nor a tmux pane. A pin is kept, so a reopened session appears again.
- The dispatcher (MCP `sessions send`) and the CLI token no longer get 409 "not injecting mid-turn" for a session that is working: without `force` the message is queued on the hub and delivered once when the turn ends (Claude Code, Codex and Antigravity alike), in order behind earlier queued messages. The result says "queued, do not send it again". `force` still types into the running turn. The panel is unchanged (it never queues mid-turn).
- Leaner MCP answers: `orders create/start/restart/move/cancel/close` return the order id, status, session and link only (like `update`); `orders get` leaves out the brief and keeps the last 5 events unless `full=true`; `sessions list` shows active sessions managed by Longhall by default (`all=true` adds ended and the user's own sessions), an open dialog only as its kind (`dialogs=true` for the question and options), and `fields=[...]` narrows the rows. Pending permission requests of hidden sessions still count in the summary.
- The panel shows the Longhall mark (the hall from longhall.ai and Longhall.app) next to the name instead of the round dot, also as the favicon and in the mobile views.
- No unread counter any more: the tab and window title is just "Longhall" and the bell has no number. The notifications page keeps the log and marks the new ones.
- Agent, hub, panel and MCP report 0.18.15 (MCP was at 0.18.8). Collector stays 0.13.0.

## 0.18.14 - unreleased

- Codex threads can outlive the agent. With `codex.appServer: "persistent"` in agent.json, a detached Longhall runtime owns the Codex app-server. An agent or Longhall.app restart only disconnects it: running turns continue, and open Codex questions keep their cards and stay answerable. The agent reattaches by itself; it never resends a message or answers a question. A socket left by a runtime that died (crash, reboot) is replaced automatically, a live runtime never is. The default stays `dedicated`; switching is a planned step (see agent/README.md, "Independent Codex runtime").
- Longhall.app: no session blocks **Restart agent…** any more. The restart needs the agent's identity, not its session list. An unresponsive supervised agent can be restarted. With the dedicated Codex runtime, the confirmation lists the Codex threads the restart interrupts. Claude permission dialogs survive a restart as before.
- Agent, hub, panel and Longhall.app report 0.18.14. MCP stays 0.18.8 and collector 0.13.0 (unchanged).

## 0.18.13 - unreleased

- Plan limits: an early weekly reset in Claude Code keeps `resets_at` and only the percentage drops, but the hub kept the highest reading of the window, so the week stayed at 100% after the reset and every routine with a threshold was skipped until the original reset. A drop of 20 points or more now starts a new part of the window when it is confirmed (two low readings in a row, a session's own drop, a probe or Codex reading, or the agent's mark from its full log); a single low statusline reading, typically from a stale session, is not enough. Stale high readings of old sessions right after the reset do not bring 100% back. The panel, `GET /api/limits`, the MCP usage limits and routine decisions use the new value; the reconciled limit carries `midReset`.
- Agent, hub and panel report 0.18.13. MCP stays 0.18.8 and collector 0.13.0 (unchanged).

## 0.18.12 - unreleased

- Release of deployed 0.18.11 together with the never-deployed 0.18.9/0.18.10 changes: Codex screenshot paste/drop, shared Codex/Antigravity question forms like Claude's, the USD tile for Codex and Antigravity, and no explanation under Active Jarl.
- A Codex message with images keeps the 0.18.11 delivery rules: it shows as pending at once, the box clears and text typed during the send is kept; the images stay in the draft until the agent acknowledges the send. A thread that cannot be resumed reports "message not sent, images not sent" and never falls back to non-interactive exec (0.18.10 still did for text-only messages).
- Agent, hub and panel report 0.18.12 (0.18.10 shipped with version constants still at 0.18.9). MCP stays 0.18.8 and collector 0.13.0 (unchanged).
## 0.18.11 - 2026-11-18

- Retiring a Codex app-server immediately invalidates its loaded-thread cache and pending RPCs. Late events or exits from that process cannot affect a replacement, so existing threads resume before receiving new input.
- A failed Codex thread resume no longer falls back to non-interactive exec or reports an unconfirmed send as successful. Delivery errors retain the draft and never replay the message automatically.
- Codex messages appear immediately as pending when Enter is pressed. The panel distinguishes a confirmed follow-up from a new turn, preserves text typed during a send and treats legacy exec-only acknowledgements as uncertain.
- This incident package is based on deployed 0.18.8 plus agent 0.18.7. It does not include the separately staged 0.18.9/0.18.10 image and panel changes, or promise that active Codex turns survive an agent restart.

## 0.18.10 - not deployed, released in 0.18.12

- Codex questions use the same numbered options, free-text fields, answer button and foldable/pinnable dock as Claude. Pending cards no longer leave a model/time footer outside their frame. Antigravity decisions keep the same card layout and their one-time permission safeguards.
- Codex and Antigravity show a USD tile in the same position as Claude. Standard API-equivalent estimates account for model changes, cached input, long prompts and Codex subagents; repeated cumulative usage events are counted once. Missing rates and Antigravity's current-model estimate are disclosed in the tooltip.
- Screenshot paste and drop use the same preview and removal controls across tools. Claude and Antigravity retain image drafts until acknowledgement too. Antigravity receives explicit image-file references so its terminal does not silently transform a bare path before guarded submission.
- Includes the previously staged 0.18.9 image and wording fixes below.

## 0.18.9 - staged, superseded by 0.18.10 (released in 0.18.12)

- Codex accepts pasted or dropped images, with or without text, in new and running turns. Draft images survive navigation, reloads and failed sends; queued messages retain their attachments without answering approval dialogs. Native image input requires an updated agent and uploads belonging to the target thread. Uncertain sends are never replayed automatically.
- Removed the automatic-selection explanation beneath Active Jarl; coordinator selection and routing are unchanged.

## 0.18.8 - 2026-11-18

- The user can choose the active Jarl in session settings or above pinned sessions. Selection persists on the hub and moves coordinator routing without closing, restarting or demoting another session. Unavailable selections fail explicitly instead of silently choosing a replacement; token scopes remain unchanged.

## 0.18.7 - 2026-11-18

- Longhall.app recovers child exits and restarts inside nested AppKit event loops instead of leaving a zombie PID. Its agent menu distinguishes start, checked restart and recovery of a verified manually started agent. The installer respects app supervision and stages updates without restarting; `--no-restart` also stages explicitly.
- Codex memory references are shown in a folded readable section instead of raw metadata tags. Jarl/team instructions avoid acknowledgement loops and repeated unchanged status; order update acknowledgements omit the brief/report already supplied by the caller. Full records and decision-relay verification remain available unchanged.
- Native Codex async questions are shown as interactive cards instead of being discarded as duplicate assistant messages. Users can choose an option or write their own answer, explicitly send it to the thread, and see accepted, queued or uncertain delivery. Tool acknowledgement (`accepted: true`) never counts as a human answer. Read-only threads cannot submit answers.
- The panel accepts Codex follow-ups while a turn runs without a "send anyway" checkbox. It reports whether the message joined that turn, started a new one, or is waiting in the hub inbox. Approval and input dialogs remain separate. A rejected or uncertain steer keeps the draft and is never automatically replayed; an active thread without a known turn id refuses a new turn.
- Managed Antigravity sessions accept follow-ups into the hub inbox while working. They wait for idle and closed dialogs, preserve FIFO order, and use the existing once-only delivery and uncertain-outcome handling. The panel reports queued messages without presenting them as already delivered.
- Session settings offer the existing Longhall roles, including Jarl: Codex uses the role support from 0.18.6; Claude requires an explicitly confirmed restart with the same conversation. The confirmation explains coordinator routing, conflicts between multiple Jarls, and when instructions take effect. Read-only and adopted sessions cannot change role, and Antigravity is marked unsupported. No other coordinator is closed automatically.

## 0.18.6 - 2026-11-18

### Codex

- **Codex threads with a Longhall role** (18.11: a Codex Jarl to stand in for the Claude Code one). A Codex create with `role` used to drop the role without a word: the MCP did not pass it and the agent built the thread's record without it, so the `jarl` alias, decision relay and team peers never saw a Codex coordinator, and the role text never reached Codex. Now the role is kept, and its text - the role's `ROLE.md`, the local overlay `~/.config/longhall/roles/<role>.local.md` and its skills as procedures - goes to Codex as the thread's developer instructions, on start and on every resume (Codex puts them back after a context compaction). A thread that is already running gets a role with `sessions set role` (or `restart` with `role`) without losing its conversation: the role counts at once, its text goes with the next message, and a restart (same conversation) makes it the thread's instructions. A role Codex cannot honour (role hooks or permission rules, e.g. Builder), an unknown role, and an agent older than 0.18.6 give an explicit error instead. The `jarl` alias now looks at Codex threads too; with a Claude Code Jarl and a Codex Jarl both active it answers 409 `AMBIGUOUS` until one of them is closed.

## 0.18.5 - 2026-11-18

### Connection

- **The panel says what is wrong and since when** (18.11; after the outages of 17.11). The bare "No live connection to the server - reconnecting…" is gone: the banner (and the "Connecting" screen of a fresh load) names the cause - no network on this computer, the tunnel to the hub down with its reason (e.g. the hub refused the login from this network, the hub does not answer from this network, the connection stalled), the hub server not answering behind a working tunnel (restart, deploy), the hub silent - with the time it started and how long ago, the tunnel's last ssh error, the next try and a Retry now button. When the live connection is back, a toast says after how long; the tree comes fresh with the reconnect and the open conversation fetches what it missed. Reconnect tries at most 5 s apart (was up to 15 s), a handshake through a stalled tunnel gives up after 8 s, and the browser going offline shows the banner at once.
- **Faster tunnel Mac → hub**. The tunnel script loops by itself instead of relying on launchd's restart: a dead link is noticed in about 10 s (ServerAlive 5 s x 2, was up to 45 s), a connection attempt gives up after 8 s (was 15 s), and a network change (another default route, interface or address, checked every 2 s) cuts the old connection and connects again at once. Without a network it waits instead of failing every 10 s. A refused login (outside the home addresses the hub asks for a second factor the tunnel cannot give) is tried every 150 s, so the hub's fail2ban (5 failures in 10 min = a 1 h ban, as on LTE on 17.11) no longer bans the address. Measured on an isolated test tunnel to the hub: ssh killed - the panel is live again in about 3 s; a network change - about 2.5 s; a stalled link - about 19 s.
- **Panel proxy**: the panel port 8740 on the Mac is served by a small local proxy (`longhall-panel-proxy.mjs`, started by the tunnel script; ssh -L moves to 18740). While the tunnel is down it answers by itself instead of "connection refused": the tunnel state for the panel (503 + `X-Longhall-Tunnel: down`), the hub's port refusing behind a working tunnel (502 + `X-Longhall-Tunnel: up`), and a reload shows a page with the reason that reloads itself until the hub answers.
- **Hub: a reconnected tunnel is picked up at once**. A machine on a local socket has its socket directory watched: when the tunnel comes back with a new socket, the hub drops the old (stalled) connection and connects to the new one at once (before: two missed pings, 25-40 s, or up to 15 s of backoff).
- **For a supervisor (Longhall.app)**: the tunnel state in `~/.local/state/longhall/tunnel.state.json` (contract v1), `--once` with exit codes by cause, `SIGUSR1` retry now, `SIGUSR2` the network changed (cut and reconnect even when up), `LONGHALL_TUNNEL_NETWATCH=0`, and `~/.config/longhall/mac-app.managed` makes the tunnel installer leave launchd alone. The install wizard's ssh uses the same keepalive (5 s x 2) and connect timeout (8 s).

### Settings

- **How many sessions Recent shows** (18.11). Settings > Display > Session tree: 3 to 30 sessions in the Recent section above the tree, 10 by default (until now a fixed 10). One setting on the hub (`recent` in `/api/settings/display`), the same on every device, changed only from the web panel and audited; other tabs follow at once.

## 0.18.4 - 2026-11-17

### Session tree

- **A cut name unfolds in place, nothing else** (17.11). The 0.18.3 tip fired after 150 ms on every row and led with the state, which the row already shows. Now only a row whose name is cut (ellipsis, or shortened for display) has a tip; it appears after the mouse rests on the row for 600 ms, laid over the row from where the name starts and running to the right past the sidebar edge, in the row's own type, with the full name and nothing else. Rows whose name fits show no tip. Without a fine pointer (phone) the native title with name and state stays.

## 0.18.3 - 2026-11-17

### Session tree

- **The full name on hover** (17.11). The tree cuts long session names with an ellipsis and the browser's own tooltip takes a second. With a mouse, a row now shows its own tip under the row after 150 ms: the full name (when it is cut on screen or shortened) and the state (working, permission request, TUI dialog, folder). Without a fine pointer (phone) the native title stays; the full text is also the row's aria-label.

## 0.18.2 - 2026-11-16

### Armory: project skills per tool

- **Claude Code, Codex and Antigravity columns on every machine** (16.11). A project skill shows per machine whether each tool has it: Claude Code reads `<project>/.claude/skills`, Codex and Antigravity read `<project>/.agents/skills` (Antigravity also every folder listed in `.agents/skills.json`). A cell is in sync, linked to the Claude copy, read through skills.json, an own Codex/Antigravity version, different from the other machines, or a gap (hatched). Each project card counts its skills, gaps and differences.
- **Fill the gaps**: per skill (Fill N) or for the whole project (Fill all gaps), with the plan listed before it runs. A machine without the Claude copy gets it from the most common version; `.agents/skills/<name>` becomes a relative link to the Claude copy, so Codex and Antigravity read the same skill (one version to edit). Copies that differ are left alone; Sync in the dialog copies the chosen version to them.
- **Own version for Codex and Antigravity**: the dialog shows a linked copy as such (Edit the Claude copy / Own version for Codex & Antigravity); a copy into `.agents/skills` replaces the link with a real folder, Link instead turns it back into a link (the copy goes into the backups). Edit, copy, commit and remove work on either folder.
- **Copy to another project**: any skill to another repository in Projects, on the machines that have it, under the same or a new name, with Codex/Antigravity linked, copied or left out.
- **Move into a library**: a project skill goes into a personal or team armory (written and committed there; a node's explicit skill list gets it), then optionally out of the project on every machine (backups stay). Deploy delivers it as a top-level skill.
- Agent 0.18.2 (`project-skills-tools`): `armory.projectSkills.*` take `dir` (claude | agents), list `.agents/skills` with links and the skills.json folders, `armory.projectSkills.link`; an edit through a link is refused, a removal of a link removes only the link. A checkout whose whole `.agents/skills` is a link to `../.claude/skills` (as in one of the author's projects) shows every skill as linked; writes and removals through that folder link are refused (they would change the Claude copy), and Fill adds no link there. Hub: `POST /api/armory/project-skills/link` and `/promote`, `copy` takes `targets` (machine, folder, project, name).

### Settings

- **Dark mode switch** (16.11): Settings > Display > Appearance - System (default, follows the device), Light or Dark, each with a miniature of the panel. Kept in this browser (the phone and the desk can differ), applied before the first paint, the colours cross-fade when it changes, other tabs follow.
- **Settings redesigned**: a section rail on the left (a row on phones) like the armory, sections with serif headings and setting rows. Dispatcher: Defaults and Elevated permissions apart; a switch that is on is marked on its own row (Elevated, a red rail) instead of the whole box turning red. Audit log in the same section style.

## 0.18.1 - 2026-11-16

### Session panel

- **A message stopped before Claude answered is shown as not sent** (16.11). Stop (Escape) a moment after a message makes Claude Code put that message back into the terminal input box and leave it out of the conversation. The panel still showed it as a sent bubble, and the next message reported it as a "terminal draft (saved)" with Insert, as if it were something typed in the terminal. Now its bubble is crossed out with "interrupted - Claude did not get it" (both shapes Claude Code writes: the next message in its place, or hanging off its attachments with no answer between), the note above the input says "interrupted - Claude did not get it" for a message sent from this panel (Insert puts it back into the input), and after Stop the note shows at once instead of after the 8-second quiet period of a send.

## 0.18.0 - 2026-11-16

### Armory: Skills

- **A skill opens in a dialog on top** (16.11). Clicking a skill (or a cell of the map) opens a dialog over the page instead of the workbench under the map with the caret: `SKILL.md` is the editor itself (Save once it changed, Revert, a question before closing with unsaved changes), next to it the tools it goes to and the machines (on / off, deploy). A cell opens it with that machine and tool picked.
- **Project skills: the skills in `.claude/skills` of every project in Projects, editable and copied across machines** (16.11). Under the armory maps each project with skills gets the same kind of map - a row per skill, a column per machine with a checkout: a check where the machine has the version most machines have, **differs** where it has another one, blank where it is missing, a dot where it is not committed in git. A skill opens in the same kind of dialog: `SKILL.md` of the copy on a chosen machine is editable, **Save on <machine>** writes it there and by default copies the saved skill to the other machines; **Copy from <machine>** writes the whole skill directory into another checkout, **Remove** moves it into that machine's backups, **New skill** creates one in a project. Copies go straight into the working trees without git (git status shows them there); **Commit** on one machine commits only that skill's folder (whatever else is staged stays as it is) when git should carry it - Longhall never pushes or pulls. Every write keeps a backup on the machine (`~/.local/state/longhall/armory/backups/`) and goes to History; a save is refused when the skill changed on the machine since the panel read it. Projects outside the registry (worktrees, other checkouts) and plugin skills stay read-only under "Other skills the sessions see".

### Agent

- `armory.projectSkills.list | read | write | remove | commit` for skills in `<project>/.claude/skills` of a git checkout inside the home directory; feature `project-skills`. Hub routes `GET /api/armory/project-skills`, `GET /api/armory/project-skills/skill`, `POST /api/armory/project-skills/save | copy | remove | commit` (writes from the panel only). Docs: [docs/armory.md](docs/armory.md#project-skills-0180).

## 0.17.4 - 2026-11-16

### Sessions

- **Take over a session Longhall did not start** (16.11): a Codex Desktop thread, agy in your own terminal, or claude in your own tmux. **Take over** in the session panel asks for a confirmation and then makes it a Longhall session with every action (messages, Clear, Close, Restart, rename, settings, decisions in the panel). A Codex thread is resumed in Longhall's app-server with its own model, approvals and sandbox - close it in Codex Desktop first ("The thread is closed in Codex Desktop" must be ticked), since one thread must not be driven by two apps; a running turn and a subagent thread (driven by its parent) are refused. agy is stopped in your terminal (the shell stays) and started again in a longhall-* tmux session with `--conversation <id>`, model, effort and mode; a session without a conversation yet or a working one is refused. A Claude Code session moves into its own longhall-* tmux session with `--resume` (the 0.14.3 takeover, now with a button; an adopted session becomes closable too). The dispatcher token still cannot touch sessions you started yourself.
- **Fix: the compaction summary showed as a long message from you** (16.11). Claude Code 2.1.33x puts notices before the summary (`<artifact-content-authored-by-others/>` …), so the panel did not recognize it and showed the whole summary as a user message. It is folded again under "Conversation compacted" (by the `isCompactSummary` flag, or by its opening sentence after such notices); the notices are dropped.

### Agent

- `sessions.restart` with `takeover` + `confirm` for Codex threads of other clients and unmanaged agy sessions; feature `session-takeover`.
- Transcript entries carry `isCompactSummary` (the compaction summary Claude Code injects as a user entry).

## 0.17.3 - 2026-11-16

### Session panel

- **One panel for Claude, Codex and Antigravity sessions, without the noise** (16.11). Every session's panel now has the same layout: the actions (Clear, Close, more), **Usage** with four tiles and the plan limits of the tool's provider, then Decision relays, Info and Recipe. The usage refresh sits at the right of the Usage header instead of a line of its own; the "tokens, models, calibration" line is gone - the token table is in the tooltip of **LU total** (Codex: **tokens total**), the per-model split in the tooltip of **USD**, and the calibration stays on the Usage page. The plan limit bars show the label, %, the bar and the reset only: where a reading came from ("statusline · mac · session 1a2b3c4d · 1 min ago", "probe · server-1 · 4 min ago") is in the bar's tooltip, an old reading is faded, and a limit without a reading in its window shows "-" without a sentence. Codex threads show their ChatGPT plan limit with the same bars as Claude and Google (before: a separate meter with its own refresh, notes and "checked" time), four tiles (this thread · week, tokens total, output, requests), and the Codex and Antigravity details moved into Info. A session without anything counted yet shows the tiles with "-" (the reason in the tooltip) instead of a line of text.
- **Rename a Codex thread Longhall started** (pencil in the header, Rename… in the tree menu): `thread/name/set` when the app-server has it loaded, otherwise a line in `session_index.jsonl` the way Codex writes it, so Codex Desktop shows the new name too; the recipe name follows (Clear keeps it). Threads of Codex Desktop and other clients stay read-only.

### Agent

- `sessions.rename` for Codex threads Longhall started; feature `codex-rename`.

## 0.17.2 - 2026-11-15

### Routines

- **A cron tick lost in a server restart is caught up once** (15.11). A daily 22:30 routine run never happened: the old server took the tick, a deploy killed it during the limit probe before the run was recorded, and the new server saw the tick as done. Now, a minute after the scheduler starts (agents restarted by the same deploy are back by then), every enabled routine whose latest tick within the last 30 minutes has no run recorded after it runs once, with the reason "catching up the 22:30 run missed while the server restarted". The same covers a tick that fell into a longer downtime. Older ticks are skipped on purpose (a report hours late is worse than the next one on time), and only the latest tick runs, never a backlog.

## 0.17.1 - 2026-11-15

### Routines

- **A routine no longer starts a session on a machine where Claude Code is logged out** (15.11). Right before the session (after a pre step that said "due") the hub asks the machine's agent whether Claude Code is logged in, the way Longhall sessions run it (`claude auth status --json` without `CLAUDE_CODE_OAUTH_TOKEN`, so `~/.claude/.credentials.json` decides). Logged out, or past the login's end, the run ends as **Claude login expired** (`auth_expired`) with the reason ("Claude Code on server-1 is not logged in (…) - log in again on server-1 (claude, then /login)") and a notification like other failed runs, instead of a session that waited for `/login` until the kill or timeout (a daily routine run, 15.11 ~22:30, after the new ~30-day login limit). An unknown answer, a failed check or an older agent never block a run; a post step with "always" still runs, as after any failed start.
- **Warning before the login ends**: the hub checks every machine's login when it comes online and every hour. Within 7 days of the end the machine shows "login ends in N d" (Overview, Machines) and a key mark next to its name in the sidebar, red with "Claude logged out" once it has ended; one notification per login end ("Claude Code login on server-1 ends in 6 days", and "… is logged out").

### Agent

- `claude.auth` (read-only): `claude auth status --json` without `CLAUDE_CODE_OAUTH_TOKEN` - logged in, the login's end, account, plan; cached 10 minutes (15 s when asked fresh, one CLI call for callers together); feature `claude-auth`.

## 0.17.0 - 2026-11-15

### Projects (new)

- **Projects: the git repositories your sessions work in, on every machine** (15.11). A project is its git remote (`git@github.com:acme/app.git` and `https://github.com/acme/app` are one project); each machine has its own checkout of it, or none. Until now a machine's folders were a list typed into the installer, separately on every machine, with nothing saying that two folders are the same project. **Projects** (sidebar, under Board) shows a map, projects × machines: a check with the path and git facts (branch, ↑ not pushed, ↓ behind, changed files, worktrees), **Clone** where it is missing, "Not needed" where you do not want it, a spinner while cloning. The cell opens a workbench with the facts in words and the actions (clone into a folder you can change, not needed / needed here, another checkout, new session here, clone URL, rename, remove from Longhall - files are never deleted). Repositories found on the machines that are not projects yet are offered with **Add**; folders without git stay as session folders.
- **Adding a machine**: its column appears with every project missing and **Clone N missing** in its header; the Add machine dialog points there when the agent connects. The folders a machine is scanned in default to `~/dev` and are edited in its column.
- The machines' folders now follow the registry: the hub writes each agent's `directories` (agent.json) from the projects present on it plus its folders without git. The first time Projects opens, the registry is filled from the machines' current folders (a folder with a remote becomes a project); nothing is removed.
- **Login that works for a new user**: the login page says `longhall login` (any machine with Longhall: it gets a one-hour link from the hub, over ssh when the hub is elsewhere, and opens it), goes on by itself once you are signed in, and tells a wrong address (another program on the port) apart from a missing login. `agent/install.sh` puts `longhall` in `~/.local/bin`.

### Armory

- "Remove from <node>" for an unmanaged skill works (the hub did not let `armory.skill.remove` through: "unknown method").
- A spinner on every Armory screen while it loads (no more "0 skills" and empty tables first). Sidebar footer counts are badges on the icon's corner.

### Agent

- `projects.scan` (repositories under the scanned folders: remote as configured, branch, ahead/behind, changes, worktrees), `projects.clone` / `projects.jobs` (a background, non-interactive `git clone` into a new folder inside the home directory), `projects.setDirectories`. Feature `projects-registry`.
- Docs: [docs/projects.md](docs/projects.md).

## 0.16.31 - 2026-11-15

### Armory

- **Rules as a map with a workbench** (15.11). One mark per cell: a green check (the layer reaches the file whole), a check with n/m (part of it, by `longhall:only` / `except` blocks), a cross (excluded), a folder (a team layer for mapped folders). A change waiting for a deploy is an amber arrow and a hand edit on the node a red pencil, both at the intersection of the layer and the file, not in a summary row. Every mark has a tooltip; help and legend fold away; one "Deploy N files…" button in the toolbar.
- **The workbench under the map follows the picked cell**: the layer editor on the left, the built file on the right with two tabs, "Whole file" (the layer's lines tinted, new lines marked) and "What deploy changes" (the deploy diff scoped to the layer: its new lines green, its old lines red, the rest of the file grey). Lines that only moved are marked as moved, not as removed and added.
- **Skills on the same pattern.** "Tools it goes to" edits `skills/<name>/longhall.json` (the exclusion is visible and editable), "Where it goes" edits `nodes/<node>.json`, a per-skill deploy, SKILL.md editable in place. Team armory skills have their own map (folder mark, Claude Code only, the folders per node and a link to Teams). Project and plugin skills the sessions see can be opened to read their SKILL.md and files.
- **Remove an unmanaged skill from a node from the panel** ("Remove from <node>", with a confirmation). The agent backs the directory up first and refuses Longhall-managed and built-in skills; the hub audits it as `skill.remove`.

### Panel

- **Counts in the sidebar no longer go stale.** The panel's WebSocket had no heartbeat, so a socket dropped silently (sleep, network change) kept the old session counts. Now a ping every 15 s, a reconnect after 40 s without a message, and a check when the tab comes back or the network returns.

### Agent

- `armory.skill.remove` and `armory.nodeFiles` kind `skillAt` (a skill directory under `~/.claude`, `~/.codex`, `~/.gemini` or `~/.agents`, inside the home directory, with a SKILL.md). Hub: `POST /api/armory/skills/remove` (armory scope), `GET /api/armory/nodes/:node/skill`.

## 0.16.30 - 2026-11-15

### Roles

- **Roles have names: a character with the function** (15.11). A role's `longhall.json` takes `persona` (`"Sindri"`) and `title` (`"Builder"`); the panel, the PWA and Android show `Sindri · Builder` and `Jarl · Chief of Staff`. The shipped roles: `jarl` = Jarl · Chief of Staff, `builder` = Sindri · Builder. Role ids, the recipe's `role` and the `jarl` alias do not change; a role without a persona shows as before. The persona is written without diacritics (`Sindri`, not `Sindrí`) and is checked on armory writes like the other role settings; both fields are inherited along `extends`.
- **Settings > Display > Role names**: **Norse** (default) = the character with the function, the character alone where space is short (board cards) with the full name in the tooltip; **English** = the function only (`Builder`, `Chief of Staff`). One setting on the hub (`/api/settings/display`), changed only from the web panel and audited; the PWA and Android read it.
- Where: role pickers and role info in New session, New order and Routine dialogs, the role chips on the board, the order page and routines, the session details, the phone's session list and session header (new there). `longhall roles` has a NAME column; `roles.list` gives `persona`, `title` and `label`.
- Docs: `roles/README.md` (Names), `docs/armory.md`, `docs/architecture.md`, `docs/mobile.md`.

## 0.16.29 - 2026-11-14

### Roles

- **Your own roles from the personal armory** (13.11). Until now Longhall offered only the shipped roles (`builder`, `jarl`) and a private overlay file outside the armory. A personal armory now defines roles in `roles/<name>/`: `ROLE.md` (the role text), `longhall.json` (description, model, effort, permission mode, worktree, permission rules) and `skills/`. An armory deploy delivers them to the node (`~/.local/state/longhall/armory/roles/`, item `dir:roles/<name>` in the preview); `nodes/<node>.json` `roles` picks them per node (all by default). They show up in `roles list` (MCP), in the panel's role pickers ("(armory)") and work with `sessions create role=...` and orders.
- **Inheritance: `"extends": "<role>"`.** A role gets its base's text (first) and its own, the base's skills and its own (a skill of the same name replaces the base's skill), the union of allow and deny rules, and the base's settings unless it sets its own. `extends` with the role's own name extends the shipped role of that name: `roles/jarl/` with `{"extends": "jarl"}` keeps the name, so `sessionId: "jarl"` still finds the Jarl. Extending `builder` keeps its guard hooks. A cycle, a missing base or a chain longer than 5 makes the role unstartable; it is listed with the reason and the panel does not offer it.
- **At launch** the agent composes one plugin per role (`~/.local/state/longhall/role-plugins/<name>-<hash>/`, private, never changed after it is written). Running sessions keep theirs; new sessions and restarts get the current role.
- **A role never raises permissions above the dispatcher.** Permission mode only default, manual, acceptEdits, plan or auto (never dontAsk or bypassPermissions); no allow rule for every command (`Bash`, `Bash(*)`, `*`); an armory role holds no hooks or agents. Checked on every armory write and proposal, in the deploy preview and again by the agent before a launch. Roles change only through the armory: a session proposes, the user accepts in Armory > Proposals (in the history), then deploys.
- The panel's role pickers mark armory roles, disable a role that cannot start (its reason in the tooltip) and name the extends chain and the role's permission rules; an order with such a role is refused with the reason. `roles list` (MCP) gives `source`, `extends`, `chain`, the permission mode and rules and `error`. Agent feature `armory-roles`.
- Docs: [docs/armory.md, Roles](docs/armory.md#roles-01629), `roles/README.md`.

## 0.16.28 - 2026-11-14

### Panel

- **Claude Code's full-screen menus work from the panel** (13.11: `/mcp` in a session looked like a dead session). They are settings screens like `/permissions`: rows reached with ↑/↓ and picked with Enter, never with a digit, tabs switched with ←/→, a search box typed into from the panel, Esc to close:
  - **`/mcp`**: a server's menu has the server's name as its title; **Reconnect**, View tools and Disable are one-click options (the list itself came in 0.16.27).
  - **`/config`**: the Status / Config / Usage / Stats tabs, the settings as rows with their values, the settings search.
  - **`/model`**: Enter makes the highlighted model the **default for every new session**, so the panel asks first; **s** (this session only) is a button of its own.
  - **`/resume`**: one row per conversation with its age, branch and size; Enter loads it into the terminal after a confirmation.
  - **The project MCP servers prompt** ("2 new MCP servers found in this project") was no dialog at all for the panel: now Space toggles a server, Enter confirms, Esc rejects all.
  - `/agents` has no menu in Claude Code 2.1.323+ ("The /agents wizard has been removed").
- **The routine page says why it cannot save.** A greyed-out "Create routine" / "Save routine" now lists what is still needed (name, schedule, directory, prompt text, …). A refused save stays in the save bar ("Not created: …") until the form changes - a 10-second toast was easy to miss.

### Server

- **A refused write from the panel is in the audit log** (on the hub since the 0.16.27 deploy, not listed there). A panel request that failed (a routine create refused by validation, any other write) left no trace - no audit entry, no log line (13.11). Reads stay out of the log.
- The hub reports its real version: `/api/health` said 0.16.26 after the 0.16.27 deploy.

### Agent

- Screen parser: `/config`, `/model`, `/resume` and the project MCP servers prompt are dialog kind `settings` with a `family`; a footer's letter key ("s to use this session only") is read for `/model` only, and the agent sends a letter key only when the screen's footer names it.

## 0.16.27 - 2026-11-13

### Panel

- **Settings in the bottom-left corner.** The gear is now the first item of the sidebar footer, in place of Audit (13.11). Settings has two tabs: **Dispatcher** - the switches that were above the board (default mode, Codex threads with full access, Antigravity auto mode, manage routines) - and **Audit log**. `#/audit` opens the Audit log tab.
- **Recent shows the 10 latest sessions.** It showed at most 8, and only those active in the last 6 hours. Now it lists the 10 live sessions active most recently, however long ago; sessions needing you come first, and quiet Codex threads that Longhall did not start stay out. Pinned sessions no longer take Recent's places: they were removed after the limit, so with 5 pins Recent showed 5 rows.
- **Routines awaiting your approval are counted on "Routines".** Two routines waited for approval of the dispatcher's changes, and nothing in the footer showed it (13.11). The count refreshes on routine changes and notifications.

### Agent

- **`/mcp` works from the panel.** With config warnings above it ("Server X is defined in multiple scopes…"), the `/mcp` list is taller than the window and Claude Code cuts its footer off. The agent then saw no dialog: the session looked idle in the panel and nothing could be pressed (Jarl, 13.11). The title "Manage MCP servers" with a cursor row is now enough. The keys are those of the footer (↑/↓, Enter, Esc), and the warnings are shown as the dialog's text.
- The rows of the `/mcp` list are the servers only. Section headers ("User MCPs", "claude.ai"), the server count, "↓ 8 more" and the help link are no longer rows. The cursor never stops on them, so a click on a server below a header sent too many ↓ and picked another server. A server row's value ("19 tools") no longer shows ←/→ buttons. The server screen (View tools / Reconnect / Disable, Esc to go back) is an ordinary numbered menu.

## 0.16.26 - 2026-11-12

### Routines

- **The dispatcher can create, edit and delete routines through the MCP** (12.11). Until now the MCP `routines` tool could only list, run, enable and disable routines; everything else was done in the panel. It now has `create`, `update`, `delete` and `preview`. These cover session routines and order routines: name, cron and time zone, machine, directory, prompt (a file in the armory, or text that Longhall writes to `routines/<name>.md`), model, effort, mode, allow and deny rules, environment, pre and post steps, step timeout, maximum runtime, the limit threshold, max age, and enabled. `preview` returns the normalized definition, the diff, the next runs and what still needs the user, without saving anything.
- **Off by default.** The new switch on the board, **"Dispatcher: manage routines"**, asks for a confirmation before it turns on. Only the user can change it in the panel, and every change is audited. While it is off, the hub refuses create, update and delete from a service token (403).
- **Rules the hub enforces for the dispatcher:**
  - Skip-permissions is never available to the dispatcher. It cannot change or delete a routine that skips permissions; run, enable and disable still work.
  - Modes are limited to default, acceptEdits, plan and auto. dontAsk and bypassPermissions are refused.
  - A routine the user created changes only with `confirm=true`, after the user has agreed. Every delete needs `confirm=true`.
  - Environment values are write-only. In an update, `[hidden]` keeps a value the dispatcher cannot see, and a routine's steps stay hidden from the dispatcher unless it wrote them itself.
- **Steps, allow rules and environment wait for your approval.** These run outside Claude Code's permission checks. When the dispatcher adds or changes a pre or post step, adds an allow rule, sets or changes a variable, or moves such a routine to another machine or directory, the routine is marked **"awaiting your approval"** and you get a notification. Every run, from cron or "Run now", is skipped (`skipped (awaiting your approval)`) until you approve. The routine's page lists what changed since your last approval: steps, allow rules added and removed, and variables with their old and new values. **Approve** asks for a confirmation and sends the version you looked at; if the dispatcher changed the routine again in the meantime, the approval is refused. Narrowing changes need no approval: removing steps, rules or variables, deny rules, the prompt, the mode, the model and the schedule.
- Every create, update and delete is audited with a diff of the fields that changed (old and new values; for the environment, only the names of variables added, changed or removed).

## 0.16.25 - 2026-11-11

### Panel

- **The "more" menu of an ended session is no longer an empty box.** A Codex thread closed in Longhall has no Clear and no Close, so "…" stood alone at the left edge of the session panel; its menu opened to the left, outside the panel, and only an empty white strip showed (11.11). The menu now opens to the right, inside the panel.
- A closed Codex thread's menu says **Reopen** (the thread is loaded again with its settings, same conversation) instead of Restart, next to Log. An ended Claude Code session and a Codex thread of another client show no action bar and no "…" at all.

## 0.16.24 - 2026-11-11

### Panel

- **The `/permissions` tabs always switch.** With the cursor in the "Recently blocked" list, Claude Code's footer reads "↑/↓ to navigate · Esc to close" - no ←/→ - and the panel took that to mean the tabs could not be switched: clicking "Allow" did nothing, and there was no way to get to Allow and add a rule (11.11). A tab click now first goes up to the tab bar (↑ once per row above the cursor, or once from the search box) and then presses ←/→ - never Enter.
- Enter shows on a settings screen only when the screen offers it: a "Recently blocked" row Claude Code cannot approve ("This row can't be approved here") gets no Enter button.
- Long rows of a settings list wrap instead of squeezing the column on the right.

### Agent

- Screen parser: the frame lines (╌) around a "Recently blocked" row's details are left out of the screen text; the test fixture of that tab now has the real layout (rows without numbers, "✘ …   Auto mode: [rule]").

## 0.16.23 - 2026-11-11

### Panel

- **`/permissions` can be used from the panel.** Claude Code's `/permissions` screen typed in a session's terminal was shown as a "permission dialog" (the word "Permissions" in its header): the rows of its lists were buttons that sent the row's number as a one-key answer, and there were no tabs, no key bar beyond "Esc", and no way to type a rule (11.11). It is now a **settings screen** card:
  - the tabs (Recently blocked, Allow, Ask, Deny, Auto mode, Workspace) are clickable - the panel presses ←/→ as many times as needed;
  - rows are reached with ↑/↓ (a click on a row moves the cursor there) and picked with Enter - never with a digit;
  - a text field types into the screen's own field: a new rule ("Add a new rule…", "Type + submit"), a directory ("Add directory…"), an auto mode rule, or the list's search box ("Filter");
  - Esc closes it.
- **"Recently blocked" asks first.** On that tab Enter marks a command auto mode blocked as approved, and closing the screen with Esc then approves the marked ones (Claude can run them). The panel confirms both before sending, and the tab takes no typed text (its letters are commands). The hub's audit log since 1.11 shows no digit or Enter ever sent to that tab from the panel.

### Agent

- Screen parser: the `/permissions` screen and its sub-screens (add a rule, where to save it, delete a rule, add or remove a directory, add an auto mode rule) are dialog kind `settings` with `tabs`, numbered `rows` (`num`), an `input` (search box or text field) and one `baseId` for the whole screen; the search box with the focus ("Type to filter · Enter/↓ to select · ↑ to tabs · Esc to clear") is read too. Footer keys: "↓ to select" names only Down, "Enter/↓" both.
- `sessions.answerDialog {text, submit?}`: types text (one line, up to 1000 characters) into the field of a `settings` screen, with Enter when `submit`; the search box first gets the focus with "/". Refused for any other dialog, for "Recently blocked" and together with keys. A `settings` screen takes navigation keys only - an option number is refused.

### Server

- `POST …/dialog` passes `text` and `submit` to the agent; a phone can never send text (and never answers a settings screen).

## 0.16.22 - 2026-11-11

### Panel

- **The conversation comes back where you left it.** Switching to another session and back often opened a long conversation at the top, and you had to scroll all the way down again (11.11). The panel remembers the position of the last 15 conversations, but read it after the view had already left the page, where it is always 0: a conversation scrolled up even a little came back at the top (and with older entries loaded on top of that). The position is now read while the view is still there. Switching A -> B -> A brings back the bottom when you were at the bottom and the same place when you were reading higher up; a session the tab has not seen (after a reload, beyond the last 15, on a phone) opens at the bottom.
- **Renaming a session: double-click its name in the session header.** A double-click on a tree row no longer renames - it fired by accident while switching sessions. The right-click menu of a tree row still has Rename.

### Tests

- e2e `scroll.spec.ts`: A -> B -> A at the bottom, higher up and a little above the bottom, then a reload; desktop and phone width (read-only, a made-up history in the browser).

## 0.16.21 - 2026-11-10

### Panel

- **The conversation shows what the terminal shows around a question.** After a question card was answered or denied, its part of the conversation disappeared from view (10.11: everything vanished after the Deny):
  - Claude Code with `thinkingDisplay: "updates"` shows short thinking updates in the terminal as text ("… · summary") - here the recommendation right above the question. The panel folded them into the collapsed tool group; they now stand as text, as in the terminal.
  - A question Claude asked (AskUserQuestion) is no longer hidden in the tool group: it stands in the conversation with its options, the picked ones marked, and the answer - or "Denied" with the reason.
- **No diff panel in the terminal view, ever.** Closing it with `/diff` (0.16.20) cannot happen while a question waits in the session, and a session asking question after question kept it on screen. The terminal view now cuts Claude Code's diff panel off the screen it shows.

### Agent

- History: a thinking update is marked `shown`, and the result of an AskUserQuestion carries its `answers` (from Claude Code's `toolUseResult`).
- `sessions.capture` returns the screen without the diff panel.

## 0.16.20 - 2026-11-10

### Agent

- **A question card always comes with the text Claude wrote before it.** Claude Code writes that text to the transcript only after the answer, so the agent reads it from the terminal screen (0.16.1/0.16.3). Two readers of the same screen raced: the session list enlarged the window and got the whole text, while the hook of the request, a moment later, hit the 15-second "already enlarged" guard and read the bare visible screen, where the text was cut off. The card came with nothing (10.11: a list of 6 offers with links, the panel showed only the question). Now one read per session runs at a time and the others wait for it, a text read for the same dialog is reused, and a card without text is read again for about 35 s instead of 3 s.
- **No diff panel in the terminal view.** Claude Code opens its diff panel ("N files changed … source: Current ▾") by itself in every window at least 144 columns wide while the global setting `diffSidebarOpen` is unset; Longhall's windows are 200 wide, so half of the terminal view showed the repo's uncommitted files. The agent keeps `diffSidebarOpen: false` in `~/.claude.json` (checked every 5 minutes, only that key, skipped while Claude Code holds its lock; `claudePrefs` in agent.json, `{}` = leave the file alone), and in a session that still has the panel open it closes it with `/diff` - only when the session is idle with an empty input box, no dialog and nobody attached to its tmux session.

## 0.16.19 - 2026-11-09

### Panel

- **A Deny on a question card no longer loses the answer.** A form with picked options and a typed note came back to the coordinator as a bare "The user clicked Deny in the Longhall panel (no reason given)" (9.11, a question from Jarl). The audit showed a plain deny sent from the desktop card: Deny opens the reason field with the cursor in it, and Enter there denied at once, without the picks. Now on a question card:
  - Enter in an empty reason field sends nothing; the denial needs a reason or the red button.
  - With answers picked the reason row warns that Deny does not send them, offers Send answer next to it and the red button reads "Deny anyway".
  - A denial carries the picked answers and the "Other answer" text to Claude in its message, so nothing is lost.
  - Answers and denials of question cards tell the audit how they were sent (`ui`: button or Enter, picked answers, typed characters).

## 0.16.18 - 2026-11-09

### Panel

- **A session waiting for you has a "!" in the tree.** A small amber circle with an exclamation mark stands where the working spinner goes, for a permission or question card and for a dialog open in the terminal. The count before it counted only hook requests, so a session with a question in its terminal (e.g. after its request expired) showed nothing.
- **The input box no longer covers what you were reading.** When the conversation was scrolled up a little and the box grew while typing, the lines at the bottom of the view went under it. The view now keeps its bottom edge when it changes height; stuck to the bottom it stays there as before.

## 0.16.17 - 2026-11-09

### Sessions talk to each other: the team MCP

- Every Claude Code session Longhall starts (not the coordinator, routine runs, Codex or Antigravity) gets an MCP server `longhall-team` with one tool, `team`, and its own service token with the single scope `worker`, bound to that session. A session started earlier gets it on its next restart from Longhall.
  - `team action=peers`: who the session may talk to, with their state: the coordinator (Jarl), sessions of the same order and sessions the coordinator linked to it, on any machine.
  - `team action=send`: a message to a peer through the hub inbox (queued behind an open dialog, delivered once and in order, audited), signed `[Longhall message from session "..." (machine/id, order #N)]`.
  - `team action=relay_get`: verifies a decision relay addressed to this session (sessions outside the coordinator's project folder had no Longhall MCP and could not verify one). The relay envelope names it.
  - Nothing else: the token cannot read the tree or histories, start, end, restart or configure sessions, write to unmanaged sessions or relay decisions.
- The coordinator links sessions of different orders with `sessions action=link` (and `unlink`); the Jarl role describes it.
- The hub mints the token for the call and binds it to the session once the agent took it (otherwise it is revoked); a caller can never pass its own MCP config. The agent keeps the token and the config in its state dir (0600) and starts claude with `--mcp-config`; `/clear` moves the binding to the new conversation.
- A machine reaches the hub at `http://localhost:8740` by default (the hub itself or the SSH tunnel); `hubUrl` in the machine definition overrides it.

## 0.16.16 - 2026-11-09

### No more "permission" for a session that works

- A permission request answered in the terminal (or let through by the auto-mode classifier) leaves its Longhall hook waiting: Claude Code does not stop it ("running PermissionRequest hook" in the status line). The waiting request kept the session in "permission" / "Waiting for you" until the end of the turn, sometimes many minutes while it worked, and messages sent to it went to the hub's queue. The agent now drops such a request when the dialog is not on the terminal screen and the session moved on after it (Claude Code's registry left its waiting status or the transcript got a new entry), at least 5 s after the request came.

### A refused decision relay is retried

- A relay the target session refused before anything was sent (an open dialog, a busy session, no input box) was stored as "uncertain", and a retry with the same requestId only returned that record. Such a delivery is now `refused` (not authorization, shown as "Not delivered"), and a retry with the same requestId tries it again: the same record and audit ID, marked pending before the call so concurrent retries cannot deliver twice. A transport error stays "uncertain" and is never retried. The Jarl role and the MCP tool description say so.

### "Waiting for you" lists sessions only

- Orders to review were listed in "Waiting for you" (page, sidebar count and card, overview) next to the board's own columns. They stay on the board; "Waiting for you" shows sessions waiting for a decision: permission requests, questions and dialogs open in a terminal.

## 0.16.15 - 2026-11-09

### Session actions: Clear and Close up front

- The session panel's actions start with two big buttons side by side, **Clear** (filled) and **Close** (red). Restart, Interrupt, Terminal and the Codex log moved to the "more" menu (⋯) next to them; the stop button in the message box still interrupts a running turn. The same layout for Claude Code, Codex and Antigravity sessions.
- The "User decision relays" box no longer stands above the conversation. In a session it is a collapsed section of the session panel ("Decision relays"); the full list stays on the Audit page.

### A pin follows `/clear`

- Pins are kept by session id, and `/clear` starts a conversation with a new id, so a pinned session dropped out of "Pinned" after a clear (the pin stayed on the old conversation, which leaves the tree). The hub now moves the pin to the conversation `/clear` started, in the same place of the order, on every device; a chain of clears ends on the last one. Pins left on old conversations by earlier clears move the same way.

## 0.16.14 - 2026-11-08

### Faster session opening and switching

- **Opening a session took 4-7 s; the agent now answers in about 0.1 s.** Every call about one session (details, history, usage, dialog, subscribe) first built the whole inventory of the machine: every recipe, the tail of every transcript and the screen of every pane. The panel sends 5-6 such calls when a session opens, so the agent built the inventory 6 times in a row with a blocked event loop (0.6-2.5 s each on a machine with 280 sessions, also the agent's constant CPU use). Measured on the Mac: a session open went from 3.6 s to 0.12 s in the agent, a full session list from 0.6-2.5 s to about 80 ms.
  - Calls of the same moment share one session list (1 s); any write call drops it, so a write never sees a stale list, and an id the shared list does not know (a session started or cleared a moment ago) gets a fresh one.
  - The model, effort, title and last activity read from a transcript's tail are kept while the file's size and mtime stay the same (ended sessions never change).
  - A transcript found outside its directory is remembered; a search that found nothing is repeated after 10 s, not for every list.
  - One `ps` serves the calls of the next 0.5 s; a hook from a process started after it gets a fresh one.
  - The terminal screen parser trimmed trailing spaces with a regular expression that is quadratic on padded blank rows (up to 0.3 s per screen); it uses `trimEnd`.
- **The panel renders less.** The hub sends the whole machine whenever any session changes; the panel kept new objects for every session, so every row of the tree and the open session rendered again every few seconds. Parts equal to the previous snapshot now keep their objects.
- The session details are fetched once per open (the header and the side panel each asked for them). A short conversation no longer makes two more history requests that return nothing.
- After starting, restarting, clearing or ending a session the hub reads the session list again after 0.7 s and 1.6 s, so a new session's message box unlocks in about a second instead of waiting for the next poll (3 s).
- The panel's files are sent gzip-compressed (1.3 MB on a cold load before, about a quarter now).

### `/clear` no longer loses the session

- `/clear` typed in the message box was sent as a plain message. Claude Code gave the conversation a new id, the old one left the tree and the view showed "Session not found" until you clicked the new conversation in the tree. Typed `/clear` now goes the Clear button's way: the agent waits for the new id and the view moves to it.
- The view also follows a `/clear` typed in the terminal or sent from the phone: when the open session leaves the tree, the view moves to its new conversation (the session whose `cleared.from` is the old id, or the same process or tmux pane). Back does not return to the gone id.
- A session that has just been opened or followed and is not in the tree yet shows a spinner for up to 8 s instead of "Session not found".

### Decision forms read from the terminal

- A long question wrapped over several lines was cut to its last line ("4.11). Send the draft unchanged?") and its start went into the box above it. The whole question is read now, both next to an option preview and under a question header (☐).
- The terminal's own "No preview available" placeholder is no longer shown as an option's preview.

## 0.16.13 - 2026-11-07

### Antigravity sessions of the dispatcher without constant approvals

- **New switch on the Board: "Dispatcher: Antigravity auto mode"** (off by default, changed only by the user in the panel, audited as `agyAuto` in `settings.dispatcher`). With it on, the dispatcher may start and restart agy sessions in auto mode. In auto mode agy edits workspace files without asking and runs commands in its terminal sandbox. A separate reviewer agent lets safe commands leave the sandbox and asks about risky ones, such as destructive git or file commands or uploading sensitive data, like Claude Code auto mode. Longhall never uses `--dangerously-skip-permissions`. The switch and its confirmation say this. The labels of the panel's own auto option say it too, instead of "no asking".
- **Extra workspace directories (`addDirs`).** `addDirs` in an agy recipe (sessions create and restart, MCP `addDirs`) is a list of absolute directories passed as `--add-dir`, so files there need no "outside workspace" approval. An example is a worktrees directory next to the repo. The recipe keeps the list, so a restart keeps it, and a new list replaces it.
- **Auto mode after start.** agy 1.5.2 ignores `--mode auto` at start. Its log says "auto mode is unavailable, falling back to default", written before it knows the account, although Shift+Tab reaches auto a moment later. After the start or a restart, the agent now checks the mode on agy's status line and presses Shift+Tab, at most 4 times, until it is the requested one. When it does not get there, create says so in `notes`.
- **First-run setup recognized.** A first start of agy on a machine that stops in its setup (theme, onboarding) or at sign-in is recognized. create answers with `needsSetup` and a readable `reason`, "run `agy` once in a terminal on it and finish the setup", instead of "did not start". MCP shows the reason.
- **Status line with a notice.** A notice at the end of agy's status line, such as "AI: Out of credits", no longer hides the mode.

## 0.16.12 - 2026-11-06

### A missed ping no longer cuts off calls in flight

- The hub dropped the connection to an agent after one ping without an answer within 10 s, and every call in flight failed with "disconnected", even when the agent had carried it out. That is how an order was created twice (6.11.2026). Since 2.11 this happened about 15 times, all on the Mac. 8 of them came about 20 s after the Mac went to sleep, the rest while it was awake.
  - **Two missed pings.** The connection now breaks only after two missed pings in a row with nothing else from the agent meanwhile. Any message from the agent counts as a sign of life. A Mac going to sleep shows as offline after 25-40 s instead of 10-25 s.
  - **Results fetched after a reconnect.** Write calls carry an id, and the agent keeps their results for 15 minutes. When the connection breaks during such a call, the hub waits up to 60 s for the reconnect and asks the agent for the result (`rpc.results`, agent feature `call-results`). The answer is then the real outcome. When the outcome cannot be learned, for example after an agent restart, the call fails with `UNCERTAIN` (HTTP 502, "it may have been carried out; check before repeating it") instead of "disconnected". The inbox and orders treat it as an unknown outcome and do not repeat the call. Read calls fail at once as before.
  - **Diagnosis in the agent log.** The agent logs an event loop blocked for more than 2 s, with the calls in flight (a sleeping Mac shows up the same way), and every call slower than 5 s. This is to find the cause of the misses while the Mac is awake.
- e2e tests stay off the user's computer while they work. Tests that only need a real idle session create it on the remote test machine. Tests that need the local machine skip Monday to Friday from 8:00 to 20:00, unless `LONGHALL_E2E_FORCE=1`.

## 0.16.11 - 2026-11-06

### Routine run time

- The pre step and the session of a routine run got `LONGHALL_STARTED_AT` from the scheduler's clock, while the post step read it from the run's stored row. The two could differ by a millisecond. Every step now uses the stored time, so one run has one date.

### An order whose start answer was lost

- `orders create` with `start` returned an error when the start call failed, for example when the agent did not answer the hub's ping in time and was marked offline for a few seconds, although the order existed and the session had in fact started. A retry then made a duplicate order, and the first order stayed "new" without its session (6.11.2026). Now:
  - **Create answers with the order.** When the start fails, the answer is `started: false` with `startError` and a note not to create the order again, instead of an error. The MCP tool says the same.
  - **The hub attaches a late session.** An order still "new" whose session is running (the session's recipe carries the order number) gets the session attached and moves to in progress, with a `started` event marked `adopted`.
  - **A retried start reuses the session.** `orders start` attaches the order's session that is already running instead of starting a second one.
  - **Clearer error.** An OFFLINE or TIMEOUT start error says the start may still have reached the agent.

### Live model change confirmed again

- Claude Code 2.1.319 asks "Switch model? … the full history gets re-read" before it switches the model of a cached conversation. The agent did not answer it, so the change looked failed, the panel offered a restart, and the question stayed open in the session. Now the agent answers yes, because the user picked the model and a restart with it would re-read the history too. The panel then says the next reply reads the whole conversation again.
- The screen confirms a switch only when its last "Set model to …" line names the requested model. A line left from an earlier switch confirmed a change that did not happen. A switch that still fails leaves no question or menu open.

### A second settings pick waits instead of being dropped

- A model, effort or mode picked in the session header while another change is still being applied used to be ignored without a word. Now it waits and runs once the current change is done, with a note "applies when the current change is done". When the same setting is picked twice in that time, the last pick wins.

### Messages from the dispatcher folded

- Messages the dispatcher sends through MCP `sessions send`, also the ones the inbox delivers later, arrive in the session as plain text. Before, they showed as full user bubbles. Now they are folded like messages from other sessions: the sender ("dispatcher") and the start of the text, with the whole text on a tap, also after the history reloads. The hub lists what non-panel senders sent to a session in the last 14 days (`GET /api/machines/:m/sessions/:sid/relayed`, from the audit), and the panel matches the text. Without that list, a leading "Od X:", "From X:" or "Do X od Y:" with a capitalized name marks such a message. The user's own messages stay bubbles.
- The inbox bar ("Messages queued for this session") is as wide as the conversation column and leaves once nothing waits. Delivered and cancelled messages are in the conversation anyway. Failed ones and ones whose outcome is unknown stay for 10 minutes.

### Session tree: Ended where it belongs

- A directory's "Ended" and "Older" groups come after its sub-projects and live sessions, Ended first, and are indented like the directory's sessions. A sub-project's Ended group had the parent's indent and looked like the parent's, in the middle of its sub-projects.
- An ended session no longer makes a live one with the same name a duplicate, so there is no "(2)" after the first one was closed.

### An option preview next to a terminal dialog

- When an AskUserQuestion option has a `preview`, Claude Code draws it in a frame to the right of the options. The screen parser glued the frame's lines to the option labels ("Send ┌────", "Not yet │ From: …") and put the preview's text into the last option's description (6.11.2026). Now the parser finds the frame's column and cuts it off, so the labels are clean. The preview is attached to the highlighted option, the one the terminal shows it for, and the panel shows it apart under the question. The bar the terminal draws before such a question ("│ Which draft…") is no longer part of the question either.
- The dialog's fingerprint does not include the preview, so moving the highlight to another option keeps the same dialog.
- With a request kept from 0.16.10 on, the full form shows every option's preview anyway. The screen's preview matters for dialogs without one: sessions without Longhall hooks, or requests that expired before 0.16.10.

## 0.16.10 - 2026-11-06

### Enter confirms

- Question card ("Question from Claude"): once every question has an answer, Enter sends it, the same as "Send answer". In a multiple-choice question it sends the picked options. Enter works on a picked option and anywhere in the card after a click (Safari does not focus a clicked button). "Other answer" is now a field that grows with the text: Enter sends, Shift+Enter starts a new line. With nothing picked or typed Enter sends nothing, and on an option it then picks that option. Enter in the session's input box or in any field outside the card never answers it. Permission and plan cards keep their buttons: Enter presses the focused button, as before.
- Rename dialogs: Enter saves and Esc cancels, both in the session rename from the tree menu and in the name field of the session view. Esc in the naming prompt after a /clear keeps the name. Typing with an input method (IME) does not confirm halfway.
- Orders can be renamed: a pencil next to the title on the order page opens the same dialog. It changes only the title on the board, and the session keeps its own name.
- Showing and hiding the input box under an open answer form no longer folds the form. The taller conversation view moved the scroll position up, and that was taken for the user scrolling. Being at the bottom of the conversation never folds it either.

### The full question after a request expired

- If a Longhall request expires while its terminal dialog still waits, the dialog view now shows the whole request above the options read from the screen. For a question that is every question with its options' descriptions and previews, and for a plan the whole plan. Before, only the screen's version was there, cut to the terminal's width and without descriptions or previews.
- A single-answer question is answered from that form: an option sends its key from the screen, checked against the dialog's fingerprint as before. With several questions or multiple choice, typing keys into the terminal is fragile, so the form only shows the content. The answer is given with the screen's options, one at a time, or in the terminal.
- The agent keeps the expired requests in `expired-requests.json` in its state directory for 48 hours, so the form survives an agent restart such as a deploy. A request is shown only with the dialog it asked: same kind, a question on the screen that is one of the request's questions, or a permission dialog that shows the request's command or file. A later dialog of the same session never gets an old request's content.

### End-to-end tests stay out of the user's queue

- No e2e test creates a real permission request, question, plan or terminal dialog any more. Before, test sessions asked real questions and they showed in the user's "Waiting for you" on every panel and phone, and the user answered two of them during a run (6.11.2026). The cards and dialogs are made up in the test browser (`e2e/fake.ts`), and the specs check what the panel sends. The board test's dispatcher and Builder work with allow lists, and a request that still appears is denied at once and fails the test. Rule in `e2e/README.md`.

### A dialog in a window left enlarged

- To read Claude's text above a dialog, the agent enlarges a session's tmux window to 800x800 for a moment. An agent restart in that moment (a deploy) left the window enlarged. The dialog was then drawn in the middle with hundreds of blank rows under it, the screen parser did not find it, and the panel showed neither a card nor the dialog, with the input locked (6.11.2026). Two fixes. The agent writes a marker with the window's own size before enlarging it and removes it after, and a new agent restores every window still at the enlarged size when it starts. The screen parser also ignores blank rows at the bottom when it looks for a dialog.

## 0.16.9 - 2026-11-06

### Undeployed armory changes are marked

- Armory now shows changes that are in the armory but not yet on the nodes, also when a layer was edited directly rather than through a proposal. The sidebar shows a count on Armory, the node chip shows "N to deploy", and a "not deployed" box per node lists the changes. Its "Review and deploy" button opens the node's deploy preview with the Deploy button.
- `GET /api/armory/pending` (read access) counts, per enrolled node, what a deploy would write now, only for the tools enrolled on that node. The result is cached for 60 s, any armory change made through Longhall clears the cache, and `?refresh=1` reads everything again.

### Default mode for the dispatcher's orders and sessions

- New setting on the Board: "Dispatcher: default mode" (manual, accept edits, plan, auto). Orders and Claude sessions the dispatcher creates without a mode start in it. Before, they always started in manual mode. An explicit mode in the request wins. Orders the user creates in the panel and routines are not affected.
- Only the user in the web panel can change it, and every change is audited (`settings.dispatcher` with the old and new value). The MCP descriptions of `sessions create` and `orders create` say that no mode means the user's default.

### Answer forms wait 24 hours

- A permission, question or plan request now waits up to 24 hours for an answer in the panel instead of 540 s. Before, after 9 minutes only the terminal dialog read from the screen remained, without the options' descriptions and previews. The Claude Code timeout of the blocking hooks is 24 h + 2 min. Checked on Claude Code 2.1.319: a hook with a 1200 s timeout that answered after 660 s was waited for, and its answer was applied. The terminal dialog stays open alongside, so answering in the terminal still works.
- `permissionWaitSec` in `agent.json` sets the limit, capped just below the hook timeout. The old default 540, which older `agent.json` files name explicitly, is read as the new default. Any other value is kept.

### Answer forms survive an agent restart

- A pending permission, question or plan request now survives an agent restart (every deploy). Before, the hook ended as soon as the agent's connection dropped, and the rich card in the panel fell back to the terminal dialog read from the screen. The hook now connects again for up to 90 s and sends the same request with the same key and the time left. The new agent keeps the request id, so the panel shows the same card. A hook that never reached an agent still ends at once, and non-blocking hooks never retry.

## 0.16.8 - 2026-11-06

### Sidebar footer in one row

- Phone, Usage, Audit, Routines, Armory and log out fit in one row again. The grid had four columns since Phone came, so Armory was cut to "Ar..." and log out fell to a second row. Labels are never cut: "Audit log" is "Audit" in the footer (the full name is in the tooltip), and a sidebar narrower than the default shows icons with tooltips. E2E `sidefoot.spec.ts` checks widths 220 to 420 px.

### The reload wedge: the connection dot's first paint

- The wedge on a reload is the connection dot next to the logo, confirmed on the affected Chrome. In a second screen recording with the "nofx" mark on, the wedge moved right together with the dot. Its left edge is the dot's left edge, it is four times as wide and runs from the top of the page down, and it shows only in the first painted frame, while the dot is amber, with all animations and effects off. Chrome draws that first paint of the dot stretched, and the dot turns green right after. Removing the dot's pulse (0.16.7) did not help.
- The dot is no longer painted until the page has settled (700 ms). Checked on the affected Chrome with a preview: the old behaviour (`?dot=early`) shows the wedge, while the fix and `?dot=none` do not. These diagnostic parameters stay for comparison.
- `reload.spec.ts` also fails when the dot is painted in the first 600 ms.

## 0.16.7 - 2026-11-06

### The reload wedge, found in the screen recording

- The tall wedge on a reload was the amber connection dot next to the logo, not a spinner. In the screen recording of 5.11.2026, frame by frame: the colour is `--amber`, and the shape is an 8 px circle stretched from the top of the window down to about 590 px, exactly at the dot. It shows in the first two frames after the first paint, while the panel is connecting. Chrome drew the first frame of the dot's opacity animation (pulse) stretched. The dot is static now, the "connecting" dots do not pulse, and no CSS animation at all runs in the first 700 ms after the page loads.
- `reload.spec.ts` now fails on any running animation, not only a rotation, while connecting or in the first 600 ms.

### Diagnostic mode for the reload wedge

- `?nofx=1` in the panel's address turns off all CSS animations and transitions, and `?nofx=2` also turns off shadows, filters, backdrop filters, masks and transforms. The mode starts before the first paint and is remembered in the browser until `?nofx=0`. A red "nofx" mark next to the logo shows that it is on. It is meant to find what draws the accent wedge on a reload in one browser, which a headless browser does not reproduce.

### Codex full access for the dispatcher: the user's switch

- New setting on the Board: "Dispatcher: Codex threads with full access", off by default. While it is off, a service token (the Longhall MCP, e.g. a coordinating session) may start and switch Codex threads only with a sandbox (read-only, workspace-write) and an asking approval policy (untrusted, on-request). Sandbox danger-full-access or approval policy never is refused with 403 and an explanation. Since 0.16.1 it had been allowed without any setting.
- Only the user in the web panel can change it: the admin bearer, service and device tokens get 403. Turning it on asks for a confirmation, and every change is in the audit log (`settings.dispatcher`). `GET /api/settings/dispatcher` shows the state to anyone with read access.
- The MCP schema and the server instructions say that danger-full-access and never are available only after the user turned the switch on. The panel itself and the admin token are not limited by it.
- Claude Code's auto mode for the dispatcher (0.16.1) is unchanged: it stays allowed without a setting, as documented in the MCP instructions.

### Messages from other sessions, folded

- A message from another Claude session (a user entry with a `<cross-session-message>` tag, delivered or queued) is shown as a folded card: the sender's session name and the first line of the text, with a subtle "from another session" mark. A tap shows the whole text. The raw tag, the socket path and Claude Code's guidance paragraph for the model are no longer shown. This applies to the live conversation and to the history.

## 0.16.6 - 2026-11-06

### Reload without the accent wedge

- A hard reload no longer draws an accent-coloured wedge. A spinner outside a flex row (the overview cards while connecting) stayed an inline element: its size was ignored, only its border was drawn as a thin tall shape, and the rotation turned it into a wedge. Spinners are inline blocks now.
- The connecting states (the start screen, the tree, the overview cards) show a pulsing dot instead of a spinner. The background-work mark in the tree pulses instead of rotating. No rotation runs in the first 700 ms after the page loads. The 0.16.1 layer hints are removed.
- E2E `reload.spec.ts`: a hard reload with the live connection held back records the frames and checks that nothing rotates while connecting or right after the load.

## 0.16.5 - 2026-11-06

### Install wizard: shared host pairing

- Adding a host in the installer uses the hub's pairing codes (the same store as the phone pairing): `server.mjs host-pairing issue|exchange`, reached only over authenticated SSH. A five-minute host grant is bound to the host name, the installation identity and the MCP opt-in, and is exchanged once for the host's own read-only or dispatcher MCP service token. There is no public exchange route, and device tokens never authorize provisioning.

### Answer form in the dock

- A pending question, permission or plan card, a Codex approval and a dialog that is only on the terminal screen now stand at the bottom of the session view, in place of the input box, instead of at the end of the conversation. The conversation scrolls above the form, so the drafts Claude printed before asking can be read while the answers are picked. Before, scrolling up to them pushed the card off the screen while the input box stayed, and a reply got typed instead of a choice.
- A tall form scrolls inside (about 60% of the screen on a computer, about half on a phone). Several pending requests are shown one at a time with a counter.
- Scrolling the conversation up folds the form to one line: the question and how many answers are picked. A tap, or scrolling back to the bottom, opens it again. Picked answers stay while the form is folded.
- A pin in the form's head keeps it at full height while scrolling. The browser remembers the pin.
- The input box is hidden while the form stands, because a message never answers the dialog. "Write a message instead" shows it.
- The text Claude wrote before a dialog is no longer taken from the previous turn when Claude asked right away, without any text in this turn.

## 0.16.4 - 2026-11-05

### Antigravity in the panel

- Antigravity terminal popup accepts messages and slash commands for managed idle sessions through the guarded send path, without queueing into a dialog.
- The web panel can confirm a recognized one-time Antigravity permission (Allow once / Deny). Bearer tokens, service tokens and generic RPC cannot answer these requests. The agent checks the current dialog and selection before Enter, and rejects stale or duplicate decisions. Persistent permissions, folder trust and unknown dialogs still require the actual terminal.
- Fixes from the Antigravity QA:
  - The first-run setup dialog of agy 1.5 (a theme picker with a preview column and a [Next] button) is recognised as a read-only dialog. Longhall never finishes the setup itself.
  - The GPT-OSS footer ("GPT-OSS 120B (Medium)", effort in parentheses, no separate column) is parsed for model and effort.
  - Starting an Antigravity session that is not ready (e.g. stopped at a setup dialog) is reported as an error ("check the terminal") instead of a success.

### Android client

- A universal Android APK (Capacitor, `mobile/`, Android 11+) next to the PWA. It pairs with a hub by code or QR.
- The device token is stored encrypted with an Android Keystore key, never in the WebView. Every opening is unlocked with biometrics or the device lock.
- Native notifications are optional: the app polls `/api/notifications`, read-only.
- CI builds the debug APK and runs the JVM tests and Android lint. Details: `docs/mobile.md`.
- The hub can serve the APK for installation: `mobileApkPath` in `server.json`, `GET /api/mobile/install`.

## 0.16.3 - 2026-11-05

### Session panel for Antigravity and Codex

- **Clear for Antigravity sessions** (agent feature `agy-clear`). The session panel shows Clear for a running Antigravity session started by Longhall. It sends `/clear` to the agy terminal through the usual send path: no open dialog, idle, and a draft saved and cleared first. agy starts a new conversation in the same process; the CLI log says "Created conversation <id>" and the presence lock moves to it (checked on agy 1.5.1). The recipe moves to a new Longhall sessionId with the new conversation, and the panel follows it, as after a /clear in Claude Code or Clear of a Codex thread. The old recipe keeps the old conversation without a pane, so it stays in the tree as an ended session with its history. `sessions.clear` no longer refuses Antigravity sessions.
- **Event log of Codex threads** (agent feature `codex-log`). A Codex thread has no terminal, so the panel's Log button shows what the app-server reported for a thread Longhall runs instead. It lists turns (status, duration, error), commands with exit codes, file changes, tool calls, approvals asked and answered, errors and app-server stops. It also lists Longhall's own actions: message sent, settings changed, interrupt, restart, close and clear. Only one-line summaries are logged, never command output, diffs or full message texts. The log is one file per thread under `<stateDir>/codex/logs`, capped at 512 KB (the oldest half is dropped), so it survives agent restarts. `sessions.capture` returns it for Longhall's Codex threads (`kind: "codex-log"`); threads of Codex Desktop and other clients stay read-only without a log.

### Claude's text above questions and permission requests

- **The text Claude writes before a question or a permission request now shows in the conversation, above the card, in full and as markdown**, as a regular assistant message marked "from the terminal". Claude Code writes that turn to the transcript only after the answer, so the agent reads it from the terminal screen. Once the transcript has the same text, the screen copy is not shown again. The card no longer repeats it. The Waiting page, which has no conversation, keeps it folded on the card.
- Why it was missing (e.g. a long mail draft before AskUserQuestion): with `"tui": "fullscreen"` Claude Code draws on the alternate screen, which has no tmux scrollback. A text longer than the rows above the dialog was cut at the top of the screen, without its "⏺" line, so `turnLead` found nothing. The agent now checks whether the visible screen shows where the text starts (`turnLeadInfo`). If it does not, or always for a session nobody has attached in tmux, it enlarges the window for a moment (800x800, `captureExpanded` in `tmux.mts`) and reads the redrawn screen. Nothing is typed into the pane. The window then gets its size and its `window-size` option back. This happens at most once per dialog. Checked on Claude Code 2.1.318 with three drafts (6.1k characters) and AskUserQuestion in one turn: the visible screen gave 0 characters, the enlarged one the whole text in about 0.25 s.

### Session inbox

- **Messages to a session with an open dialog are queued instead of refused.** Before, when the target session waited on AskUserQuestion, a permission or a plan approval, `sessions.send` failed with DIALOG_OPEN, and a report from another session could be lost. This happened to the Codex threads App and Wizard, which ended their turn with the report in a file while Jarl waited on a question. Now the hub keeps the message (`session_inbox` table, additive, no schema bump) and the sender gets `queued: true` with `inboxId`, `position` and the reason. The message is delivered automatically once the dialog is closed. Delivery is triggered by the session state change, a resolved permission or a fresh machine snapshot, plus a 3 s sweep.
- **Delivery guarantees:**
  - Order: messages arrive in the order they were sent (FIFO per session), and a new message never overtakes waiting ones.
  - At most once: a message is marked `delivering` before the call. A clear refusal (DIALOG_OPEN, STATE, INPUT, machine offline before the call) puts it back. An unknown outcome (timeout, agent disconnected during the call, hub restart) marks it `uncertain`, and it is never resent automatically.
  - No message is typed into a dialog. A message sent without `force` also waits for the end of the turn.
- **Who queues:**
  - Service tokens (MCP) queue by default; MCP `sessions send` passes `queue: true` and tells the caller not to resend.
  - The panel queues only with `queue: true`, otherwise it still gets DIALOG_OPEN and shows the card.
  - `longhall send` on a machine falls back to the hub queue when its agent reports an open dialog (`--no-queue` turns that off).
  - Queuing checks the target the same way as a send (`Hub.checkWrite`: unmanaged, adopted and skip-permissions sessions are refused for service tokens).
- **Panel:** a strip above the composer lists the waiting messages of the session, plus the last 10 minutes' outcomes. Each row shows the sender, time and text (click to expand). A waiting message can be cancelled (admin only, `POST /api/inbox/:id/cancel`). `GET /api/machines/:m/sessions/:sid/inbox` lists them, and the `inbox` event refreshes the strip.

### Text above a dialog that is only in the terminal

- **The text Claude wrote before a dialog is also shown when the dialog is only in the terminal.** That is the case when its Longhall request expired after about 10 minutes, or when the session has no Longhall hooks. The panel shows such a dialog as a banner, and the text now appears above it, in full and as markdown, like above a live card. The agent reads it once per dialog in the background, from the enlarged screen as for live requests, so the session list never waits for it. It passes it on as `dialogLead` of the session, and the hub forwards it in the tree. An empty read is retried after 10 s.
- **Turn boundary in the fullscreen TUI:** Claude Code 2.1.318 collapses a tool group into one indented summary line between blank lines, without "⏺" or "⎿", e.g. "Read 3 files, called gmail-work, ran 5 shell commands" or "Called gmail-drafts". `turnLead` took such a line for more text, so a whole turn of short status sentences landed above the draft and the read counted as cut. `isToolSummary` recognises these lines (a capitalized verb phrase, later parts verbs or tool names) and ends the text before them. Checked on a live session: before, 3.2k characters with earlier sentences and marked incomplete; now the last text of the turn, 2.6k characters, complete.

## 0.16.2 - 2026-11-05

- Exceptional user decision relay: a dedicated `relay` token bound to an active managed Jarl session, verbatim quote and scope, original and hub timestamps, durable audit, and idempotent delivery. Ordinary dispatcher credentials cannot relay.
- MCP `sessions relay` and read-only `sessions relay_get`; recipients verify the exact target and complete record independently. Pending, uncertain and revoked records never validate; copied message headers alone are not authorization.
- Session view and Activity show complete decision records and user-only revocation, with best-effort notification to the target. Revocation cannot undo completed work.
- Claude Code uses guarded literal terminal input; Codex uses user text input and now also refuses forced messages during pending approval/input requests. Relay does not bypass approval dialogs or higher-priority instructions.
- Public Jarl role 0.3.0 documents exceptional relay use, direct-user provenance, recipient verification and when direct approval is still necessary.

## Unreleased — portable Jarl

- Public Jarl role 0.2.0: English Chief of Staff template and `release-review` skill; personal instructions belong in `~/.config/longhall/roles/jarl.local.md`. The agent loads private overlays after the role prompt in append and agent modes, including restarts, without packaging them in the plugin.
- Hub coordinator alias `sessionId: "jarl"`: the single active managed, non-adopted Jarl on the selected machine; explicit errors for no match or ambiguity, existing authorization guards retained. Local CLI continues to use UUID/name.
- Documented canonical Longhall MCP configuration for the Codex target, using the existing dispatcher token file and panel review/deploy. Auto-review app-server integration is documented only; no reviewer setting is changed.

## 0.16.1

- Dispatcher (service token) may start and switch Claude Code sessions in **auto** mode: `sessions create / set / restart` and `orders create / update` (MCP schema, server guard `SERVICE_MODES`, MCP instructions). dontAsk, bypassPermissions and `--dangerously-skip-permissions` stay forbidden. A session created without a mode still starts explicitly in manual (`default`), so auto has to be asked for.
- Panel: **Pinned** section above Recent. Right-click a session > "Pin to top" / "Unpin". The list is kept on the hub (`GET/POST /api/pins`, the same on every device, live through the `pins` event; changing it is for the user only, not a token). Pinned sessions are not repeated in Recent.
- Renaming feels instant: the name prompt (and the tree menu) closes at once and the new name shows right away as a pending name with ` *` (an optimistic overlay in the store, kept until the real name arrives or 20 s pass). A failure brings a toast and the old name back. Agent: after the Enter the input box is read every 300 ms instead of 700 ms, and the new name every 250 ms instead of 400 ms. Sending `/rename` takes about 0.9 s instead of 1.7 s; the whole rename took about 4 s before.
- Closing a session that works on an active order (tree menu, session panel, "End session instead") asks about the order too: a checkbox "Also close order #N on the board as done", ticked by default. Ticked, it closes the order the same way as the board does (the close ends the session); unticked, only the session ends. This mirrors closing an order on the board, which ends its session.
- Question and permission cards:
  - The text Claude wrote in the turn before asking is shown on the card ("Claude wrote before asking"). While a question or a permission request waits, Claude Code has not yet written that turn to the transcript, so the conversation could not show it. Previously, a mail approval form could appear without the message body. The agent reads the text blocks after the last tool call from the terminal screen (`turnLead` in `screen.mts`, a right sidebar cut off). The hook usually comes before the terminal shows the text, so the agent reads it again for up to 3 s and announces the request again with `lead`.
  - The `preview` of AskUserQuestion options is shown under the option.
  - Line breaks in the question text are kept.
  - A single newline in Claude's text is a line break in the conversation (`.md p { white-space: pre-line }`), as in the terminal. Before, a printed mail (`Od: ...` / `Do: ...`) became one paragraph.
  - Deny without a reason tells Claude "The user clicked Deny in the Longhall panel (no reason given)" instead of "Denied from Longhall".
- **Codex with full access, like Codex Desktop**. Codex threads may be started and switched with sandbox `danger-full-access` and approval policy `never`, also by the dispatcher. Before, that pair was refused for everyone and a service token was limited to `untrusted` / `on-request` and `read-only` / `workspace-write`. The guard went from the hub (`SERVICE_CODEX_*`, `guard`) and the agent (`validateCodexRecipe`, `set`). MCP `sessions` takes `sandbox` and `approvalPolicy` in `create` and now also in `set` (applied from the thread's next turn). Codex 0.166 also has `--approve-for-me` (approvals reviewed automatically in the workspace-write sandbox, the counterpart of Claude's auto mode); it is not wired into Longhall's app-server threads yet.
- Session panel: no jumps while loading. The usage tiles and the plan limit bars are drawn at their final size with placeholders (as many limit bars as last time, remembered per provider). The Antigravity panel also shows the Google plan limits.
- Spinners: on a hard reload Chrome drew the first frames of the "connecting to the server…" spinner's rotation as a tall accent-coloured wedge across the sidebar (on every Cmd+Shift+R). The spinner now has a defined start transform, its own layer from the start and strict containment.
- **Codex threads get the session actions** (feature `codex-control`): a Codex thread started by Longhall has Restart (unloaded from Longhall's app-server and resumed with its settings), Clear (a new thread in the same directory with the same settings and name; the old one is closed, the panel follows the new one), Interrupt and Close session (a running turn interrupted, `thread/unsubscribe`, the thread shown as ended until Restart or a new message; Codex Desktop is not touched, nothing is archived). The close dialog explains the Codex variant; MCP `restart` / `kill` work for these threads too. Usage and limits were already in the panel.
- Codex app-server: a process stopped a moment earlier (idle stop, `stop()`) could exit after a new one started and reject the new process's `initialize` ("app-server exited (SIGTERM)"); its exit is now ignored when a newer process runs.
- MCP: the coordinator alias `sessionId: "jarl"` is described in the `sessionId` field and the server instructions.
- Agent, sending (fix of 0.15.8): no completeness check before the Enter. In long sessions the screen shows a pasted text up to seconds after Claude Code takes it, so correct messages were refused as "incomplete". After the Enter a text left in the box is judged only when it reads the same twice in a row.

## 0.16.0

Sessions propose armory changes, the user decides. Schema v4 (backup before the migration), new token scope `propose`.

- Armory proposals: the dispatcher MCP tool `armory` gets `propose` (the whole new content of one or more armory files - a rule layer, every file of a skill - with title, reason and source session) and `proposals` (list, or one with a diff per file). Nothing is written until the user accepts the proposal in Armory > Proposals. There it shows the reason, a diff against the current file per file, and conflicts (a file changed since the proposal: "Accept and overwrite" only after a confirmation). Accept writes all files at once (one auto-commit when on, `proposal.accept` in the history). Reject keeps a note. Deploying stays a separate step.
- Token scope `propose`: in the `dispatcher` preset. `server.mjs service-token <name> --add-scopes propose` adds it to an existing token without rotating it. Accepting and rejecting are admin only, never a token. A `layer_write` refused with 403 now tells the session to use `propose`.
- Panel: tab Armory > Proposals (open / all, detail at `#/armory/proposals/<id>`), the number of open proposals next to "Armory" in the sidebar (the link opens the proposals) and on the tab; a notification (kind `proposal`) for every new one.

## 0.15.8

- Agent, sending a message: a message is not reported as sent unless it really left the input box. A message containing an image path could appear submitted before the terminal restored a truncated draft. Now: (1) before the Enter the box must hold the whole text (`pasteComplete` in `screen.mts`: compared without whitespace, an image path may show as `[Image #N]`, a collapsed `[Pasted text #N]` counts as complete). The agent waits a moment, pastes once more, and if the text is still incomplete it clears the box and refuses with INPUT; the panel puts the text back in the composer. (2) After the Enter, a send counts as submitted when the UserPromptSubmit hook arrives (idle session) or when the box reads empty twice in a row, never on one empty reading. Text that comes back incomplete is cleared and refused instead of getting another Enter. The comparison works on base characters (NFKD, combining marks and zero-width characters dropped). Text normalization also prevents composed and decomposed Unicode from being mistaken for an incomplete paste: the panel can send decomposed text (dictation) while the TUI shows it composed. A refusal logs the lengths and the end of the box.
- Run: the button shows a spinner and "Running…" right after the confirmation, and the line shows in the conversation at once like a sent message (taken out again if the send fails).
- Run (below): it also works when the session is waiting for you (turn ended). Only a working session or one waiting on a permission decision is refused. Before, every state other than idle was refused.

- Session header: a rename queued while the session works shows at once with ` *` and the tooltip "renames when the current turn ends (now: <old name>)", like the tree. Before, the header kept the old name until the turn ended.
- Naming on demand (the pencil): the field is prefilled with the current name, or the queued one. Before, the first user message found in the last 30 history entries replaced it, often a random sentence from the middle of the conversation. The history still suggests a name after a /clear and for untitled sessions.
- Tree: a session that ends while it is open (closed from the panel or with /exit in the terminal) leaves the tree at once like any other ended session. The view stays on it. Only a session opened when it had already ended (from the Ended group, a link) stays visible while it is open.
- Conversation: a one-line code block `! <command>` in an answer, the line Claude asks you to type in the terminal, gets a **Run** button. After a confirmation that shows the command, Longhall sends the line through the normal send path. Claude Code enters shell mode on the leading `!` and runs it in the session directory, as if typed by hand. Claude Code sessions only, and only when idle.
- Routines list: each card shows how the run session works, in its own cells: model · effort, mode (manual / edits / plan / auto / don't ask) and permissions. Permissions read "N allowed · M denied", with the rules in the tooltip, or in red "skips all checks (dangerously-skip-permissions)". The machine cell keeps only the machine and the directory. Rows: schedule, next, last run, 7 days / machine, model · effort, mode, permissions / prompt.

## 0.15.7

Renaming works while a session is working. Agent feature `rename-queue` (protocol stays 7).

- Agent: `sessions.rename` on a working (or permission-waiting) Claude Code session, or one with a TUI dialog open, no longer fails with "renaming only when idle". The name goes into the same queue as model / effort / mode (`pendingSet.changes.name`, one value, the latest pick wins, the current name cancels it) and returns `{queued: true, applied: 'queued', pendingSet}`. When the turn ends the agent types `/rename <name>` through the send checks (no dialog, no draft in the input box) and confirms it in the session registry or on the screen. The recipe name changes only after that; the post-/clear "name this session" prompt is answered at once. A rename on an idle session replaces a queued one. A session that ends with a queued rename keeps the name in its recipe.
- Hub: `pendingSet` carries `name`.
- Panel: the new name shows in the tree, the header and the overview at once, with ` *` and the tooltip "renames when the current turn ends (now: <old name>)". The name field, the tree menu and double-click are no longer blocked while the session works (agents with `rename-queue`; older agents keep "naming works when the session is idle"). A `session.state` event with a queued change updates the session right away instead of waiting for the next snapshot.
- Conversation: a `/model` or `/effort` result - typed by hand or by Longhall applying a pick from the panel (a queued change shows up at the end of the turn) - is one quiet line, "effort → high (this session only)", "model → Fable 5.1 (this session only)", instead of the command chip plus Claude Code's long description.

## 0.15.6 (panel only)

- Sidebar: "Waiting for you" no longer lists its items inline (they pushed the whole tree down every time one came or went). The items open in a card on hover over the row, clickable; the row keeps the count, the tree rows keep their badges and #/waiting the full list.
- Conversation cache: the last 15 conversations opened in this tab are kept in memory. Switching back shows the history at once, at the same scroll position (or stuck to the bottom), and only fetches the entries written since (`afterLine`) - measured 1.4-2.4 s before vs about 0.1 s now. A reload starts fresh.
- Conversation: permission cards and the TUI dialog banner render only after the conversation has loaded - before, they floated alone in the middle of the empty loading page.

## 0.15.5

Routine runs no longer stall on Claude Code's one-time start dialogs (external CLAUDE.md imports, new MCP servers in .mcp.json). Protocol stays 7.

- Agent: with `trust` (routine and order sessions) the "Allow external CLAUDE.md file imports?" dialog is answered: allowed only when every listed import lies inside a directory configured in agent.json, otherwise declined. The first exampleapp `support/` routine run failed on it ("the session did not start").

- Agent: a routine run in a directory with a project `.mcp.json` gets `enabledMcpjsonServers` / `disabledMcpjsonServers` in its per-session settings. A server is enabled when the routine's allow rules name its tools (`mcp__<name>__...`; every server with skip-permissions) and no deny rule blocks it as a whole; all others are disabled and never start. Before, an interactive routine session in such a directory waited on the dialog until the start timed out ("the session did not start"), unlike the old headless `claude -p` runs, which never ask.

## 0.15.4

The routine editor gets named collapsible sections with the prompt in front, selects get a proper chevron in every dialog, pasted images survive switching sessions, external routines are removed, and a round of panel fixes (rename by double-click, conversation width, working markers). No protocol or feature-flag change (protocol stays 7).

- **Routine editor**: every part of a session routine is a named, collapsible section - Schedule & session, Prompt, Run policies, Permissions, Environment, Steps, Runs - and only the Prompt is open by default. A collapsed section shows its values in one line ("At 08:00 on Tuesday · hub · ~/dev/exampleapp · opus/high", "auto · 12 allowed · 5 denied", "pre · post · 15 min per step", "next 05 Nov 08:00 · last ok 29 Oct · 7 days: 1 run, 182 k LU"), a dot for unsaved changes and "n to fix" for invalid values, so nothing hides in a closed section. The open state is remembered in the browser like the session panel's sections (treeState, keys `routine:<section>`, shared by all routines); a new routine opens Schedule & session and Prompt and does not change the remembered layout. Polish: breadcrumb title with the actions on the right; the cron preview as a box with the next runs as chips; run policies on an even grid with short labels and the unit inside the input (min, h, %, max) - no label wraps and misaligns its input any more; the three behaviour checkboxes and "Run post after every result" are switch rows with a one-line explanation; allowed / denied tools with count badges and a green / red edge; the steps' help as a three-column Pre / Post / Variables card instead of a paragraph; the prompt's armory file as one line (fixed after creation) and Markdown / Preview pane labels; the settings save bar sticks to the bottom of the page while there are unsaved changes. Summaries are pure functions in `web/src/routines.ts` (tests).
- **Routines list**: the page header carries "New routine" / "New order routine"; session routines first, order routines under their own heading; cron as a code chip that never breaks mid-expression; hover state on the cards; an empty state.
- **Selects**: native `<select class="input">` elements drew their arrow flush against the right border in every dialog. They now use `appearance: none` with one chevron (`--chevron`, the muted colour, light and dark), the text inputs' padding on the left and 32 px on the right (24 px for `.input.sm`), a hover border, `not-allowed` when disabled; multi-line selects are left alone. Applies to the new session, order, routine, MCP, permission card, usage and armory dialogs.
- **Composer images survive navigation**: pasted or dropped images belong to the session (key `machine/sessionId`, like the text draft) in a module-level store (`web/src/attachments.ts`) instead of the composer's state, so switching to another session or page and coming back keeps them; their object URLs are revoked only when an image is removed or sent. A copy goes to IndexedDB (`longhall-composer`, best effort, every access guarded; copies older than 7 days are pruned), so a reload keeps them too. Sending takes the images out of the store; a successful send releases them, a failed one puts them back in front of anything added meanwhile - into the same session, even after switching away. Tests: `web/test/attachments.test.ts`.
- **Rename**: double-click a session in the tree to rename it; the name field (tree menu, double-click, header pencil) always gets the cursor with the text selected, so you can type right away. (The confirm button no longer takes the focus from the dialog's input, and the text is selected after the initial value is rendered.)
- **Conversation width**: by default the column grows with the screen (58% of the width, 820-1100px); the ↔ button in the session header sets a fixed width (slider, Narrower/Wider, Auto), remembered in this browser.
- Tree: a working session shows the same small spinner as one with background agents.
- Composer: background agents spin the send button too (as the tree marker does); the session itself still takes messages normally.
- Conversation: no 'Claude is working…' row in the middle of the page while the conversation is still loading.
- Codex subagent threads (e.g. "Dirac /root/task", spawned inside a Codex thread) are no longer listed in the tree or counted in the Codex tab - their work shows in the parent thread; still reachable by id and with `all`.
- **Removed: external routines** - Longhall now manages only its own routines (order routines and session routines); crontab and other schedulers are the system's business. Gone end to end: the agent's crontab reader and scheduler source plugin host (`agent/src/extroutines.mts`, `externalRoutines.plugins`, e.g. `~/.config/longhall/plugins/*.mjs`) and the agent RPCs `ext.routines` / `ext.log`; the hub's `ExternalRoutinesService` and the routes `GET /api/routines/external` and `/api/routines/external/log` (they now fall through to `/api/routines/:id`, 404); `ext.*` in the hub's read methods (a raw RPC is refused with NO_METHOD); the MCP `routines list` option `external`; `docs/plugins.md` and `examples/plugins/`; the related e2e checks and `LONGHALL_E2E_EXPECT_SOURCE`; the "External routines (read-only)" section of the routines page. An `agent.json` that still has an `externalRoutines` key is accepted and ignored with one log line (`config: externalRoutines is no longer supported and is ignored (removed in 0.15.4)`). Older agents still connect and work normally: the hub never calls `ext.*` and does not depend on any ext feature flag. Usage attribution of headless `claude -p` jobs through `routines.json` (collector) is unchanged.

## 0.15.3 (unreleased)

Settings change without a restart while a session works, the session settings move under the input box (Claude Desktop style) next to the cache countdown and a new context ring, and the panel shows that a session or its background agents are still working. Agent feature `set-queue` (protocol stays 7).

- **Queued live changes**: picking a model, effort or mode while a Claude Code session works no longer opens the "Restart session" dialog. `sessions.set` on a working (or permission-waiting) session stores the change as `pendingSet` in the agent's hook state file (`sessions-state.json`, so an agent restart keeps it) and returns `{queued: true, pendingSet}`; one value per field, the latest pick wins, picking the live value again cancels it, `clearPending` drops everything. The agent applies it live (the `/model` menu and `/effort` slider with "this session only", Shift+Tab for the mode - unchanged) 1.5 s after the Stop hook or an idle notification, and a 10 s sweep covers agent restarts and sessions without hooks. It never sends keys into an open TUI dialog, a draft in the terminal input box or shell mode: the change stays queued with the reason (`waiting`) and is tried again; an idle session that shows a dialog queues the change too. A message sent from the panel to an idle session waits for a change being applied and first applies what is queued, so the next prompt runs with the new settings; a message sent mid-turn goes to Claude Code's own queue and is read in the running turn with the old settings. A change that cannot be made live (a model outside the `/model` menu, no "this session only" option) moves to `pendingSet.failed` and is never retried or restarted silently: the panel shows "model not applied" with a Restart link (the usual confirmation) and a dismiss button; an unconfirmed change is retried 3 times before it is reported. A session that ends with a queued change keeps it in its recipe (Longhall sessions; the next restart starts with it). Agents before 0.15.3 keep the old behaviour (the panel offers the restart, as before).
- **Settings under the composer**: the input box holds only the text and its buttons (the hint line inside it is gone, the text gets that line back); below it one quiet row: machine and directory (full path in the tooltip) and the Enter hint (shrinks and hides first) on the left; model, effort and mode as plain text dropdowns (hover highlight, menus open upwards; Codex: model, effort, sandbox, approval; Antigravity: model, effort, mode as before; read-only sessions: plain text that opens the panel), Remote Control, the cache countdown ("41 min", same tooltip) and the context ring on the right. A queued value shows with `*` and the tooltip "applies when the current turn ends". The session header keeps the title, rename, state, tool badge and the panel toggle. The row wraps on a phone instead of scrolling.
- **Context ring**: Claude Code's status line JSON carries `context_window` (`context_window_size`, `current_usage`, `used_percentage`; 2.1.318 reports 1M for Opus 5.5); the Longhall status line now stores it (`statusline.context`) and sessions expose `context {used, size, pct, source}`. Codex threads: the rollout's last `token_count` (`last_token_usage.total_tokens` against `model_context_window`). Without a status line reading the panel uses the cache reading (input + cache read + cache write of the last main-thread request) against a window the status line reported for the same model elsewhere, else 1M for a `[1m]` model or a context over 200k, else 200k - the tooltip says "window assumed". Hidden when unknown.
- **Working indicator**: while a session works the send button carries a spinning ring (only the spinner while there is nothing to send; sending still queues a message, the stop button stays).
- **Background agents**: agents still running after the main turn ended (an Agent call with `run_in_background`) are read from the TUI footer below the input box ("⏺ main", "◯ general-purpose  Reviewing sample tests  0m 5s · ↓ 1.0k tokens") with the screen capture the agent already makes for dialogs and drafts - no extra hook, and it also sees agents of sessions without Longhall hooks. Sessions expose `background [{kind, name, label, elapsed, elapsedSec, tokens}]`; the composer row shows "1 agent working · general-purpose: Reviewing sample tests · 5s" with a spinner (details in the tooltip), the tree row a small spinning mark when the session itself is idle.
- MCP: `sessions set` on a working session reports the queued change; session rows show `pendingSet`, `context` and `background`.

## 0.15.2 (unreleased)

Every session of a directory in the tree, a tool badge on every session, and working header chips for Codex and Antigravity sessions. Agent feature `codex-set` (protocol stays 7).

- **Tool badge on every session**: tree rows, the session header and the overview show a small `claude`, `codex` or `gemini` (Antigravity) tag - Claude Code sessions included (before only Codex / Antigravity were marked); the title still wins the row.
- **All sessions of a directory**: Codex threads and Antigravity index conversations are listed for 7 days by default (`codex.listHours` / `antigravity.listHours` 168, before 24), so a directory shows its Codex Desktop threads from earlier days too (idle ones fold under "Older", foreign ones stay read-only; the eye above the tree shows old sessions). Large rollouts are read from their last 2 MB for the listing (whole-file index only when that tail has no turn context), and the tails stay cached by size and mtime: listing avoids reading entire large rollouts on each refresh. The "Ended" group no longer claims "24 h" (agy conversations are kept for 7 days; ended Longhall sessions still 24 h).
- **Codex header chips**: on a thread Longhall started, model, effort, sandbox and approval policy are dropdowns. `sessions.set` for Codex (`model`, `effort`, `approvalPolicy`, `sandbox`) validates the values and the forbidden pair (never + danger-full-access, also against the stored settings), stores them in the thread's recipe and sends them with the next `turn/start` (`model`, `effort`, `approvalPolicy`, and `sandboxPolicy` as `{type: "readOnly" | "workspaceWrite" | "dangerFullAccess"}` - verified against the codex-cli 0.166.0-alpha.5.1 app-server schema; Codex keeps them for the following turns); a running turn keeps its settings (`turnRunning` in the result, the panel says "from the next turn"). Changed values not yet used are marked with `*` (`codex.pending`). After an app-server restart the thread is resumed with the recipe's model, approval policy and sandbox. Full access asks for a confirmation first. Foreign threads keep plain chips.
- **Antigravity header chips**: on Longhall's own running agy sessions, model (from `agy models`), effort and mode are dropdowns that restart the session with the change (`sessions.restart` with `changes`, same conversation) - right away when idle, after a confirmation when it is working or shows a dialog; auto mode asks first.
- **New session dialog**: opened from a directory node, that directory is preselected for every tool; Codex and Antigravity starts now remember the machine, tool and directory too. Before, a dialog opened from the "New session" button fell back to the last Claude Code directory (or the machine's first configured one, e.g. exampleapp) for Codex.
- Panel: a message starting with "!" (Claude Code shell mode) no longer blocks the session - the agent recognises the "!" input box, sends shell commands, and leaves shell mode before a normal message (before: 'No Claude Code input box' on every send).
- **Hub guards**: a service token (dispatcher MCP) may set a Codex thread's approval policy only to untrusted / on-request and its sandbox only to read-only / workspace-write, and restart an Antigravity session only into the asking modes (default / accept-edits / plan); never + danger-full-access in one `sessions.set` is refused before the agent. The MCP `set` action still passes only model, effort and permission mode.

## 0.15.1 (unreleased)

Routine steps and environment: the deterministic parts of an old cron runner (due check and lock before; PDF render, e-mail, state stamp, commit after) move out of the prompt into shell steps around the session, so delivery never depends on the model. Agent feature `routine-steps` (protocol stays 7).

- **Environment per routine**: `session.env` `{KEY: value}` (names `^[A-Z_][A-Z0-9_]{0,63}$`, up to 30, values one line up to 2000 characters; `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_API_KEY`, `PATH`, `HOME`, `LD_*`, `DYLD_*` refused, `LONGHALL_*` reserved). The session gets it as `env -u CLAUDE_CODE_OAUTH_TOKEN K=V ... claude ...` (each operand shell-quoted, no expansion) plus `LONGHALL_ROUTINE`, `LONGHALL_RUN_ID`, `LONGHALL_DATE`, `LONGHALL_STARTED_AT`; stored in the recipe (`recipe.env`, only with the routine marker), so a restart keeps it.
- **Pre and post steps**: `session.pre` / `session.post` (up to 8000 characters each) run with `bash -lc` on the routine's machine in its directory (`~/.local/bin` first on `PATH`), with the routine's environment and the LONGHALL_* variables, each up to `stepTimeoutMin` (default 15; the whole process group is killed). Pre exit 0 starts the session, exit 3 = result `skipped_pre` ("not due", no notification), other = `pre_failed` (notified). Post runs after `ok` (or after any result once pre passed, with `postAlways`) with `LONGHALL_RESULT`, `LONGHALL_SESSION_ID` and `LONGHALL_SUMMARY_FILE` (the last answer); non-zero = `post_failed` (notified; usage and summary kept). Each run stores exit code, signal, timeout, duration and the last 8 KB of output per step (`routine_runs.steps`, additive). Steps run in the background (the scheduler tick never waits); a post step is recorded before it starts and is never started a second time, also after a server restart (the run becomes `post_failed` instead).
- **`routines.exec`** (new agent RPC): arbitrary command execution, so the agent requires the routine marker and the hub accepts it only from its in-process routine scheduler (the `SCHEDULER` capability, same guard as skip-permissions): raw RPC, the panel's API, service tokens and the dispatcher MCP get 403. Audit entries carry variable names and the clipped command, never values or output. Defining steps and environment stays admin-only (the panel).
- **Skip-permissions survives a restart** of a routine run: the agent keeps `skipPermissions`, `permissions` and `env` for its own recipe with a valid routine marker (0.15.0 dropped skip, and the run hung on the first permission prompt until its timeout); adopted sessions still lose them; restart `changes` still cannot carry them; service tokens still cannot restart, send to or set a skip-permissions session.
- **Panel**: Environment editor (KEY=VALUE per line, validation messages) and a Steps section (Pre and Post editors with the exit code 3 and LONGHALL_* explanation, step timeout, "run post after every result"); the run log shows pre / post exit code and duration with expandable output and the new results.
- **API / MCP**: service tokens see environment names (values `[hidden]`) and whether steps exist, never commands; MCP `routines get` shows `envKeys`, `preStep`, `postStep`, `postAlways`, `stepTimeoutMin` and per-run step results (exit code, duration, end of the output), read-only.
- An agent without `routine-steps` keeps running routines that have no environment and no steps; one with them fails to start with "upgrade the agent to 0.15.1".

## 0.15.0 (unreleased)

Routines v2: recurring Longhall sessions. A routine can now run as a normal Longhall session (instead of an order on the board) that Longhall starts, steers, limits, measures and logs - the replacement for external cron runners calling `claude -p --dangerously-skip-permissions`. Agent protocol 7.

- **Session routines**: name, cron with its own time zone, machine, directory, model, effort, permission mode (default / acceptEdits / plan / auto), allowed and denied tool rules, optional skip-permissions, and a prompt file in an armory (`routines/<name>.md`), plus the existing policies (skip while running, max concurrent, limit threshold on any plan limit, max runtime, end the session) and `maxAgeHours` (alarm when there was no successful run for that long). Order routines keep working unchanged (a routine without `session` creates orders from its template).
- **A run = a Longhall session** named `<routine> · HH:MM` on the routine's machine (in the tree, with the usual conversation view), the prompt as its first message, no order on the board. The run ends when the session is idle after its first turn with no pending permission; then the server stores the session's usage (tokens, LU, % of week, USD, model), the last answer as the summary and the result `ok`, and ends the session (`closeSession`, default on; the transcript stays). Over `maxRuntimeMin`: interrupt, then end, result `timeout`. Other results: `start_failed`, `ended` (session gone before its first turn finished), `skipped_running`, `skipped_limit`, `skipped_offline`. Failures, timeouts and the max-age alarm go through the notifications (panel, ntfy).
- **Prompts in the armory**: read and written through the armory service (through the armory node's agent; auto-commit as configured). Every read and save keeps a snapshot (content, sha256, time) in the routine; when the armory node (e.g. a sleeping laptop) is offline a run uses the snapshot and records which version and source it used. `routines/*.md` is a writable armory path (not part of the canon).
- **Permissions**: the agent writes a per-session settings file (hooks + `permissions.allow` / `permissions.deny`, mode 0600) for recipes with rules; `skipPermissions` starts `--dangerously-skip-permissions` (with the bypass warning suppressed). Guard: the routine marker, rules and skip-permissions are accepted only from the hub's routine scheduler (an in-process capability that no HTTP route, service token, dispatcher MCP or raw RPC call can carry; 403 everywhere else), the agent accepts skip-permissions only with the routine marker and drops it on restart, service tokens cannot write to a skip-permissions session, and turning it on is an admin action in the panel with an explicit confirmation. `bypassPermissions` stays forbidden.
- **Panel**: the Routines page lists session routines (schedule in words and next run, machine, last result, 7-day usage); `#/routines/<id>` and `#/routines/new` edit one: schedule with an English description and the next 5 runs, machine and directory, model / effort, policies; a permissions editor (mode, allowed and denied rules one per line, the red "Dangerously skip permissions" switch); a prompt editor with the markdown source next to its live preview (stacked on narrow screens), saved to the armory file, with an unsaved-changes guard; the run log (time, trigger, result, duration, tokens / LU / % week, prompt version and source, expandable summary, link to the conversation) with an LU-per-run bar chart. Order routines are created with "New order routine".
- **API**: `routines` accept `session`, `tz`, `maxAgeHours`; `GET/POST /api/routines/:id/prompt`; `GET /api/routines/cron?cron&tz`; run records with `machine`, `sessionId`, `startedAt`, `endedAt`, `promptSha`, `promptSource`, `usage`, `summary`. Additive columns only, no schema version change.
- **Agent protocol 7** (feature `routine-sessions`): `recipe.routine`, `recipe.permissions`, `recipe.skipPermissions`. The server sends them only to agents that report the feature; with an older agent the run fails with "upgrade the agent to 0.15.0".
- Dispatcher MCP: `routines` `get` shows session routines read-only (mode, rules, skip-permissions, prompt version, runs with session links, usage and summary); `run_now` returns the session link.

## 0.14.0 (unreleased)

Antigravity CLI sessions, a tree that follows projects, and naming sessions (at creation and after `/clear`). Agent protocol 6.

- **Antigravity sessions** (`agent/src/antigravity/`, verified on agy 1.4.12): New session > Tool "Antigravity (agy)" with model (from `agy models`), effort, mode (default / accept-edits / plan / auto) and Remote Control; Longhall starts `agy` in a `longhall-*` tmux session (`--log-file` under the agent's state, never `--dangerously-skip-permissions`; the folder trust prompt answered only on request and only on "Yes"). Machines with only the Antigravity desktop app show the option disabled with the reason (`tools.antigravity.cli` in `machine.info`). agy sessions in the tree with an "Antigravity" badge and filter tab: live agy processes in tmux (Longhall's own by recipe, others unmanaged), ended Longhall sessions, recent conversations of the agy index (`conversation_summaries.db`, read-only). Conversations from agy's step log (`brain/<id>/.system_generated/logs/transcript_full.jsonl`: user requests, answers, tool calls paired with their output steps) with live tail; state, dialogs, draft and model / effort / mode from the screen. Messages (paste after checking the input box, a draft saved and cleared, the paste verified before Enter), interrupt (Escape), restart with `--conversation <id>` (the conversation id from the presence lock the process holds or the CLI log), ending (own `longhall-*` sessions only). agy dialogs (folder trust, tool permissions) are shown read-only and answered in the terminal. Session panel: conversation id, mode, tokens per conversation. Config `agent.json` `antigravity: {enabled, home, listHours}`.
- **Clear from the expired-cache banner**: Claude Code sessions in tmux always get a "Clear" button there (highlighted when the rewrite is significant); `sessions.clear` types `/clear` through the send path (only when idle, input box checked) and returns the new sessionId, so the panel follows it at once (older agents: `/clear` through `send` and polling, as before).
- **Name the session after /clear**: after a `/clear` from the panel or typed in the terminal (recipe follow or the `SessionStart` hook with source `clear`) the session view asks "What will this session work on now?" with a suggested name (the first message after the clear, else the current name), "Keep name", or "End session instead". Naming types Claude Code's `/rename <name>` (2.1.31x: renames the conversation and updates the session registry and the Remote Control name; only when idle, verified in the registry or on the screen) and updates the recipe (restarts pass `--name`). The pencil next to the session title names any session on demand. `sessions.rename {name?, dismiss?}`.
- **Title when creating a session**: the New session dialog asks what the session will work on, suggests a title from the role and directory, and allows leaving it empty (the session is named after its directory and shows as untitled in the tree). A tmux name already in use gets a suffix (`longhall-<name>-2`) instead of an error.
- **No redundant prefixes in the tree**: one leading directory alias followed by " - ", ": " or a space is stripped from session names for display (aliases: the basename plus `dirAliases` in `agent.json` and `server.json`, e.g. `"exampleapp": ["EA", "ExampleApp"]`; numbered names such as "Assistant 2 - x" keep theirs); full names stay in the tooltip and the session header; a name with nothing left shows as a muted "untitled" with the short id and the naming action. Sessions are never renamed automatically.
- **Sub-projects as nested nodes**: sessions are grouped by the directory they were started in (recipe / registry / process cwd before the transcript cwd); a subdirectory below a configured directory with its own `CLAUDE.md`, `.claude/` or `.mcp.json` becomes a nested node (e.g. exampleapp > support) with its own "+"; a session elsewhere below its node shows its relative directory ("web/") as the secondary label. Agents report `groupCwd`, `project` (cached stats) and directory `markers`.
- **Clear and naming without friction (0.14.3)**: the Clear button on the expired-cache banner sends `/clear` at once (no confirmation dialog; an unmanaged session still asks); the naming suggestion after a `/clear` disappears by itself after 10 s (= "Keep name", countdown on the button, stopped by typing a name or clicking).
- **No second chooser after answering a card**: the session's screen dialog stays in the tree until the next snapshot (1.5 s and more through the tunnel), so the panel showed the already answered question again as a screen banner and locked the composer; a dialog just answered in the panel is now hidden until it is gone, and the composer is locked by a screen dialog only when no card is shown for it.
- **The input box pushes the conversation up** as it grows (it used to grow over the end of the conversation).
- **Fix: the panel crashed (React error #300)** whenever a session showed a TUI dialog or briefly stopped accepting input (e.g. during a restart after a model change): a hook in the composer ran after its early returns.
- **Dictation in every text field**: Wispr Flow restores the clipboard right after its Cmd+V and Chrome then inserted nothing outside the composer; a window paste handler now inserts the paste event's text into any input or textarea (dialog "Other answer", denial reason, routine editor, rename), and those dialog fields also poll the DOM value.
- **Code blocks in the conversation wrap** long lines instead of cutting them off at the right edge.
- **Session panel**: Usage, Info, Recipe (and Codex / Antigravity details) are collapsible sections, remembered in the browser (Usage open by default, the rest collapsed); the terminal screen opens from a "Terminal" button in a large popup (200 lines, refreshed every 2 s, follows the bottom) instead of the cut-off box in the panel.
- **No white window after a deploy**: until the server answers the panel shows "Connecting to Longhall…" (it rendered nothing before) and retries `/api/me` while the server restarts (only a 401 shows the login page); a render error shows the error and a Reload button instead of a blank page; right after the WebSocket reconnects the panel looks for a new bundle and reloads by itself when nothing is typed and no dialog is open (otherwise the banner); a missing `/assets/*` file is a 404 instead of `index.html` cached as immutable.
- **Same names numbered**: rows with the same shown name in one directory get a muted "(1)", "(2)" ... after the name instead of short ids or tmux names (the id stays in the tooltip); untitled rows no longer show the id.
- **Clear keeps you typing**: after Clear the focus stays in the message box (the name suggestion no longer takes it), no "Context cleared" toast, and the conversation's loading state appears only when loading takes over 0.4 s.
- **Takeover**: `sessions.restart {takeover: true, confirm: true}` moves a session (unmanaged or adopted) into its own `longhall-*` tmux session, closes the old pane and makes it a Longhall session (it can be ended from the panel); feature `takeover`.
- **Names exactly as given**: the tree, the overview and the session header show a session's name exactly as typed - the 0.14.0 alias stripping ("EA - x" shown as "x") is gone; only a session without a name is "untitled".
- **Limits on the tool tabs**: hovering Claude / Codex / Antigravity above the tree shows that provider's plan limits (Anthropic / OpenAI / Google: %, bar, reset, age; "All" shows all three) in a small card; read without probes, shared by the tabs and refreshed at most once a minute.
- **Conversation view**: a local command's output written as a `system` entry with subtype `local_command` (Claude Code 2.1.31x) is shown like the older user entries (empty `/clear` output hidden, no raw `<local-command-stdout>` tags); an image pasted in the panel shows as a thumbnail instead of its `.../longhall/uploads/<name>` path line (`sessions.image {upload}` serves only upload file names from the agent's uploads folder; feature `upload-image`).
- **Fixes**: Google plan limits are labelled with their group ("Gemini models · 5 h", "Claude and GPT · week", "Gemini 4 Argon · week") in the usage cards, the overview, the routine limit selector and routine skip reasons; the overview's top limits per provider are the most used (ties: fresher, shorter window); the secondary label of same-named rows never shows generated `longhall-*` tmux names (meaningful tmux names and short ids stay); the web dev proxy rewrites the WebSocket Origin to the server (no more 403 from `npm run dev`).
- **Agent protocol 6**: `sessions.list {tools: [..., "antigravity"]}`, `sessions.create {recipe: {tool: "antigravity"}}`, `antigravity.models`, `sessions.clear`, `sessions.rename`, session fields `groupCwd`, `project`, `cleared`, `agy`; `dirs.list` adds `aliases` and `markers`. The server sends the new calls only to agents with protocol 6 (older ones: 501 `UNSUPPORTED`, never an Antigravity create that an old agent would start as Claude Code). Service tokens may start agy sessions only in modes default / accept-edits / plan.
- Dispatcher MCP: `sessions` `tool: "antigravity"` (list filter, create with `agyMode`), Antigravity session usage.

## 0.13.0 (unreleased)

Generic, multi-provider plan limits with cross-host reconciliation: every limit of every provider, also the ones the Claude Code status line does not report (the weekly Fable limit, Antigravity groups). Contract: `docs/limits.md`.

- **One reading model** (`agent/src/limits/model.mts`, shared by agent and server): provider (`anthropic` / `openai` / `google`, open for more), account, tool, a stable `limitId` derived from the provider's own labels or ids (`anthropic:week:all`, `anthropic:week:fable`, `anthropic:5h`, `openai:codex:primary`, `google:gemini-4-argon:week`, ...; new limits get ids automatically), label, group, models, window (minutes and kind), % used (remaining converted to used), reset, source (`statusline`, `codex-rollout`, `codex-appserver`, `probe`; machine, session) and time.
- **Sources**: the statusline logs every `rate_limits` window with `used_percentage` under `limits` (old fields kept for calibration); Codex: every entry of `rateLimitsByLimitId` (fallback `rateLimits`) from the app-server read and update, each window its own limit, plus the `token_count` rate limits of recent rollouts on every host (no model turn is ever started); **probes** of the Claude Code `/usage` screen (haiku, hidden `lh-probe-claude-*` tmux session in a Longhall-owned directory, folder trust answered for that directory only) and of the Antigravity CLI `/usage` screen (`lh-probe-agy-*`, scrolled pages merged); probes type only `/usage` and `/exit`, each checked on the input line before Enter. Tolerant parsers (generic sections and groups, reset texts with am/pm, minutes, year rollover, relative times) that refuse rather than guess: a failed parse keeps the last good reading, marks it with the error and stores the screen (truncated) for debugging.
- **Agent protocol 5**: `limits.readings` (everything a machine knows, no probe) and `limits.probe {provider}` (Claude Code, agy, or a live Codex account read); never two probes of one provider at once, at least 2 minutes apart, 45 s hard timeout, leftover `lh-probe-*` sessions older than 2 minutes killed (only those); probe sessions are hidden from the session list. `agent.json` `limits.agyPath`.
- **Server**: readings from all machines (`limits.latest` from older agents) reconciled per provider, account and limit: windows grouped by reset with a tolerance, the highest reading of the newest window counts, the newest gives freshness and source, an expired window is unknown, readings without a reset - newest wins, stale after 30 minutes. Probes on one machine per provider (`server.json` `limits.probeMachine` / `probeMachines`, default the hub): every 15 minutes, on demand when the usage page opens and a limit is older than 5 minutes, before routine decisions; backoff after "unavailable". `GET /api/limits/all[?probe=auto]`, `POST /api/limits/probe` (admin), `GET /api/limits?limit=<id>`.
- **Routines**: `limitId` names the limit the threshold applies to (default the Anthropic weekly limit, which now also takes probe readings); the skip reason names the limit (result label "skipped (limit)"). Column `routines.limit_id` (additive, no schema version change).
- **Panel**: Usage > Plan limits - a card per provider (Anthropic, OpenAI, Google), a bar per limit with label, %, reset time (Europe/Warsaw), source and age, faded after 30 minutes, probe warnings with the last good value, a per-provider probe button; routine dialog: limit selector.
- Dispatcher MCP: `usage` action `limits` (read-only).

## 0.12.0 (unreleased)

One canon for all tools: rules, skills and connections (MCP servers) are written once, in Claude Code formats, and every enrolled tool gets them through its adapter.

- **Tool adapters** (agent protocol 4): each tool is one module implementing a common interface (`agent/src/armory/tools/`: rules file, skills directory and built-in exclusions, MCP read / write / translate, inventory, detection) plus its entry in `toolmeta.mts`; Claude Code, Codex and **Antigravity** implement it. The panel tabs (Layers, Skills, MCP, Drift, Inventory) iterate over the tools from the server's tool list. Agents 0.11.x answer the new methods with HTTP 501 `UNSUPPORTED` (the server checks the protocol first) and keep getting the `claudeMd` / `skills` / `codexMd` / `codexSkills` fields of the desired state.
- **Antigravity target**: global rules `~/.gemini/GEMINI.md`, global skills `~/.gemini/config/skills/<name>/`, MCP servers `~/.gemini/config/mcp_config.json` (paths from antigravity.google/docs/rules, /docs/skills, /docs/mcp); built-in skills under `~/.gemini/antigravity/builtin/skills` and OAuth token files are never touched; enrolled separately per node (`armory.enroll {tool: "antigravity"}`).
- **Rules: one canon**: `rules/common.md` and `rules/nodes/<node>.md` go to every enrolled tool. Inline blocks `<!-- longhall:only claude -->...<!-- longhall:end -->` and `<!-- longhall:except codex,antigravity -->...<!-- longhall:end -->` (markers on lines of their own, nesting allowed) keep tool-specific paragraphs in the same files; the markers never reach the generated files, and a left-out block takes one blank line with it. Preview, drift and "accept into canon" understand them: a layer with blocks records its source and a line map, so an edit made in a generated file is written back around the hidden lines and into the right block, and an armory layer changed since the deploy asks for a manual merge. `rules/tools/<tool>.md` and `rules/nodes/<node>/<tool>.md` remain as optional exceptions.
- **Skills: one list**: the `skills` list of `nodes/<node>.json` goes to every enrolled tool's skills directory. Per-skill tool selection lives in armory-side metadata `skills/<name>/longhall.json` (`{"tools": {"only": [...]}}` or `{"tools": {"except": [...]}}`), never in `SKILL.md` and never copied to the nodes. `codex.skills` (0.11) is ignored with a note; `POST /api/armory/armories/:name/migrate` (panel: Skills > Migrate) removes it and turns `codex.layers: false` into `tools.codex.layers: false`. Per-tool switches: `tools.<tool>.{layers,skills,mcp}: false`.
- **MCP servers in the canon**: `mcp/<name>.json` = one Claude `.mcp.json` server object; `${secret:NAME}` (resolved only on the node from the node-local secret store `~/.config/longhall/secrets.env`, mode 0600, refused when readable by others), `${env:NAME}` and a leading `~/`; per-node selection `mcp: [...]` in `nodes/<node>.json` (default none); metadata `mcp/<name>.longhall.json` with tool selection and per-tool `overrides` (e.g. Codex `startup_timeout_sec` or `tools.<tool>.approval_mode`). Targets: Claude Code user scope (`~/.claude.json` `mcpServers`, only owned entries changed, key order and indentation kept, re-read before the write), Codex `~/.codex/config.toml` (`[mcp_servers.<name>]` tables edited by line range - comments, order, other servers and Codex's own approval tables stay byte for byte), Antigravity `mcp_config.json`. Ownership per server and tool in the node manifest, preview with redacted per-server diffs (secrets shown as their placeholders), backups, drift per target (user-owned keys such as Codex approvals and Antigravity tool toggles are not drift), "accept into canon" back into `mcp/<name>.json`. A server that exists by hand with a different definition is a conflict: take it over (`POST /api/armory/mcp/takeover`) or keep it unmanaged.
- **Adoption** (Claude is master): `POST /api/armory/mcp/adopt` (admin; without `confirm` a dry run) turns a server from any tool into canon on the node: credentials (secret-looking env values, every header value, token-like arguments, URL credentials) go into the node's secret store and become `${secret:NAME}`; values never reach the armory, the database, the audit log, previews or reports (names and states only). Paths under the home become `~/`. The same server in the other tools keeps its own keys as overrides when its definition is the same. Servers a tool has that the canon does not show up as "adopt?". Project-scoped configs (`.mcp.json`, Claude local scope, `.codex/config.toml`, `.agents/mcp_config.json`) are inventoried read-only.
- **Panel**: new **MCP** tab (canon, per node and tool state, diff, adopt, take over, deploy); Layers lists the canon layers plus the exceptions of the picked tool and has a tool switch for every tool; Skills shows each skill's tools and its state per enrolled tool, and unmanaged skills of every tool; Inventory shows every tool (rules file, skills, MCP servers with "same in other tools", project MCP configs, the secret store's names); Drift labels for every tool.
- **Inventory**: `tools.<id>` per tool through its adapter, `secrets` (store path, state, names only).
- Dispatcher MCP: `armory` action `mcp` (read-only overview).
- Node manifest version 2 (`tools.<id>` with rules, skills, MCP records); the 0.11 fields are still written for older agents.

## 0.11.0 (unreleased)

Codex adapter: OpenAI Codex as a first-class tool next to Claude Code.

- **Tool abstraction in the agent** (agent protocol 3): sessions carry `tool` (`claude` | `codex`); `sessions.list {tools}` adds Codex threads (older servers keep seeing Claude Code sessions only); session methods route by tool; new methods `codex.status`, `codex.limits`, `codex.models`, `codex.usage`. Agents 0.10.x answer them with HTTP 501 `UNSUPPORTED`, and the server never sends a Codex create to an older agent.
- **Codex inventory**: threads from `~/.codex/sessions` rollouts (names from `session_index.jsonl`, cwd, originator, CLI version, model, effort, approval policy, sandbox, state from app-server notifications or the rollout tail), subagent threads nested under their parent in the tree, tool badge and filter in the panel. The Codex binary is found on PATH, in desktop app bundles (ChatGPT / Codex.app), in `~/.local/bin` (npm `--prefix ~/.local`), Homebrew, or `codex.path` in `agent.json`; a machine without Codex reports "codex not installed".
- **Codex conversations**: rollouts normalized into Longhall's conversation model and live-tailed (messages, reasoning summaries, tool calls with outputs including code mode, shell commands, patches, MCP calls, compaction and interruption markers, subagent links); technical lines behind "show technical".
- **Control through the Codex app-server protocol** (JSON-RPC over stdio, pinned against codex-cli 0.166; `npm run codex-protocol` in `agent/` checks the installed binary): new thread in a directory (model, reasoning effort, sandbox, approval policy), send, steer, interrupt, resume of Longhall's own threads after a restart. The agent runs its own dedicated `codex app-server` (idle stop after 10 min) and never touches Codex Desktop's app-server; `codex.appServer: "proxy"` uses a shared app-server daemon instead; `codex exec` is the fallback when the app-server protocol is not available. Threads not started by Longhall (Codex Desktop, TUI, `codex exec`) are read-only.
- **Codex approvals** (command and patch) become Longhall permission cards: Allow once / Allow for this session / Deny; Longhall never answers on its own. Approval policy `never` with sandbox `danger-full-access` is refused (like `bypassPermissions`); a service token may start Codex threads only with an asking policy (`untrusted`, `on-request`) and a sandbox (`read-only`, `workspace-write`).
- **Codex usage**: per-thread tokens from `token_count` events (thread total, the current Codex limit week, subagent threads), a Codex threads table on the usage page, and a separate **Codex weekly limit** meter (live account read `account/rateLimits/read` as the primary source, the newest rollout reading as a fallback marked stale, always with "as of"), also in the MCP `usage` tool (`codex` action) and a notification at 80%. Codex tokens are never converted into Claude limit units.
- **Armory Codex target**: `~/.codex/AGENTS.md` generated from layers with a header, preview, drift ("accept into canon" maps back to the layer), backups and deploy with `confirm`, enrolled separately per node and tool (`armory.enroll {tool: "codex"}`); Codex skills to `~/.codex/skills/<name>/` only from the explicit `codex.skills` list in `nodes/<node>.json` (built-in Codex skills are never touched); read-only inventory of the Codex home (AGENTS.md, skills, `config.toml` with secrets redacted, rules; `auth.json` is never read).
- **Per-tool layering**: `rules/common.md` (every tool), `rules/nodes/<node>.md` (this node, every tool), `rules/tools/<tool>.md` (one tool), `rules/nodes/<node>/<tool>.md` (this node and tool).
- Database schema version 3 (`armory_tool_enrollments`; automatic backup and migration from v2).

## 0.10.0 (unreleased)

Armory (phase 6b).

- **Inventory** of every node, always on and read-only: user `CLAUDE.md` with resolved `@imports` and the effective text, `~/.codex/AGENTS.md`, skills by scope (global, project, plugin, Longhall role, claude.ai synced skills), MCP servers in user / project / local scope and settings files with secrets redacted, permission rules; differences between nodes. Panel, CLI (`longhall inventory`), MCP (`armory`).
- **Managed user-level CLAUDE.md** from layers (`rules/common.md`, `rules/nodes/<node>.md`, `rules/tools/claude.md`; global team layers first) with a generated header; Codex `AGENTS.md` adapter stubbed.
- **Enrollment** (explicit opt-in per node), **preview** (CLAUDE.md diff plus a semantic check against the effective file, skills, settings diff, team project files) and **deploy** to enrolled nodes with backups and an ownership manifest on each node; history of every change.
- **Drift** detection with "accept into canon" (mapped back to the right layer, skill or fragment) and "overwrite with canon".
- **Global skills** per node from `nodes/<node>.json`; never touches unmanaged skills; "adopt into armory".
- **settings.json fragments** (`statusLine`, `hooks`, `env`, `permissions.allow`, `permissions.deny`): idempotent merge, ownership of only the added keys and entries, key order kept, removal removes only what Longhall added, take-over restores the previous value.
- **Policies**: guards from `policies/guards/`, learned approvals collected across nodes and promoted into an armory fragment.
- **Teams**: team armories delivered only to mapped directories as a Claude Code plugin marketplace (directory source) enabled in project-local settings; members and invitations with a manual access provider (nothing sent, no permissions changed); "build marketplace" for members without Longhall.
- **Hidden git layer**: per-armory auto-commit (off by default, never pushes). Armories live at `{node, path}` and are read and written through that node's agent, or on the server's disk.
- Agent protocol 2 (`machine.info.protocol`); 0.9.x agents keep working, armory features show as unavailable until upgraded.
- Database schema version 2 (armories, enrollments, armory history, team invitations; automatic backup and migration from v1).
- Service token scope `armory` (preset `armory`); `POST /api/machines/attach` attaches an agent that already runs on a local socket.

## 0.9.0 (unreleased)

First public release candidate.

- Agent daemon and `longhall` CLI per machine: session inventory, history and live tail, safe sending, live model / effort / mode changes, restarts from recipes, permission requests and TUI dialogs through hooks.
- Hub server (`longhall-server`) with the web panel: session tree, conversation view with permission cards, order board with git worktrees, routines, notifications (browser and ntfy), usage in limit units with calibration, audit log, adding machines over ssh.
- Dispatcher MCP (`longhall`) with service tokens (`lhs_...`, stored as sha256 hashes).
- Roles as Claude Code plugins, shipped with Builder.
- Usage collector and report.
- Database schema version 1 (`server.db`, automatic migration with a backup from schema version 0).
- All user configuration in `~/.config/longhall/` (agent, server, tunnel, deploy, e2e, routines, weights, plugins); state in `~/.local/state/longhall/`, install in `~/.local/share/longhall/`.
