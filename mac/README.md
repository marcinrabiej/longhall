# Longhall.app (macOS)

A menu bar app for a Mac that reaches the hub through the tunnel (`server/tunnel/`). It shows whether the hub can be
reached, opens the panel in its own window and, once it has taken over from launchd, runs the tunnel and the agent itself.
Swift + AppKit, macOS 14 or later, no dependencies. Built separately from the npm packages.

## What it does

- **Menu bar icon**: the Longhall hall mark (as on longhall.ai). All well = the plain mark; otherwise it is dimmed with
  a red dot (no network on this Mac, tunnel down) or an orange one (the hub's server or the agent down, or the hub
  answering slowly). The menu shows each part with
  since when: the overall state with the reason, the tunnel (state from the tunnel script, who runs it), the agent, the
  network and the panel port.
- **Menu**: Open Longhall, Retry tunnel now (while it is down), Restart tunnel, Restart agent, Sign in to the panel,
  Start at login, Run tunnel and agent in Longhall… / Hand back to launchd…, Show logs, About Longhall (with the
  address https://longhall.ai), Quit.
- **Panel window**: a WKWebView on `http://localhost:<LONGHALL_LOCAL_PORT>` (8740), size and place remembered, Cmd+R
  reloads, Cmd+-/+ zooms. Links to other sites and new windows open in the default browser. When the hub is out of reach
  for more than 3 s the app lays its own notice over the page (what failed, since when, the tunnel's reason and last
  error, what it does now - next try in N s) with Retry now / Restart tunnel / Show logs, and reloads the panel when the
  hub answers again. A blip shorter than 3 s is left to the panel's own banner. A slow link is not a broken one: while
  the tunnel script says "up", a look at the hub that gets no answer within 4 s is repeated with a 15 s limit, a late
  answer shows "The hub answers slowly" in the menu (orange dot) and the panel stays open; the notice comes only after
  three looks in a row without any answer, or at once when the tunnel itself reports that it is down. The window has its own cookies: when the
  panel asks to log in, the app runs `longhall login --no-open` and opens the one-time link in the window (also in the
  menu: Sign in to the panel).
- **Notifications** (macOS): connection lost (after 8 s; the reason in the text), connection back (with how long it was
  down), agent down (after 15 s) and back. A click opens the panel.
- **Network changes**: NWPathMonitor (and waking from sleep) cuts the tunnel's connection and connects again at once
  (`SIGUSR2` to the tunnel script, which then runs with `LONGHALL_TUNNEL_NETWATCH=0`). Kicks are at least 5 s apart, and
  60 s apart while the hub refuses the login (`auth`: LTE outside the home addresses asks for a second factor; 5 refused
  logins in 10 min = a 1 h fail2ban ban on the hub).

## Who runs the tunnel and the agent

| Mode | When | Tunnel and agent | Restart |
| --- | --- | --- | --- |
| launchd | default after installing the app | launchd jobs (`server/tunnel/install.sh`, `agent/install.sh`); the app only watches | `launchctl kickstart -k` |
| app | after "Run tunnel and agent in Longhall…" | child processes of the app | the app |

**Takeover** (menu, offered once on the first start from `/Applications`, or `Longhall --takeover` with the app not
running): finds the Longhall jobs in `~/Library/LaunchAgents` (a plist whose program is `longhall-tunnel.sh`, and the
default agent `agent.mjs serve` - not an isolated `LONGHALL_PREFIX` instance), copies the plists to
`~/.config/longhall/launchd-backup/<time>/`, writes `~/.config/longhall/mac-app.managed` (JSON: the jobs, their places
and copies), stops them (`launchctl bootout`) and removes them from LaunchAgents so they do not come back at the next
login. It turns on Start at login. The app then runs exactly what launchd ran: ProgramArguments, EnvironmentVariables,
WorkingDirectory, the log file and ThrottleInterval from the saved plists - configuration stays in
`~/.config/longhall/tunnel.env` and `agent.json`, nothing new. Like KeepAlive: a child that exits is started again, no
sooner than ThrottleInterval after its last start; each child is a process group (the ssh and the panel proxy of the
tunnel script go with it); `~/.local/state/longhall/app-tunnel.pid` and `app-agent.pid` name them, so a new app instance
cleans up a leftover tunnel. An existing agent socket is preserved for explicit recovery, so opening the app does not kill its running Codex turns. Quitting the app (menu, SIGTERM, logout) stops its own children.

**Hand back** (menu, `Longhall --handback`, or `mac/scripts/uninstall.sh`): stops the children, puts the saved plists
back, bootstraps them and removes the marker.

**Agent updates with the marker**: `agent/install.sh` copies files and records `agent-update.pending`, without writing a launchd job or signalling a PID. Apply the update explicitly from the app menu when Codex is idle. `agent/install.sh uninstall` refuses while the app owns the agent. This avoids a second supervisor and never trusts a stale `app-agent.pid` as proof of a running process.

### Start, restart and recover the agent

- Open Longhall.app. **Start agent** starts a stopped agent. **Restart agent…** checks the local agent's identity and asks for confirmation. No session blocks it. With `codex.appServer: "persistent"`, Codex turns and pending questions keep running in the independent runtime. With the older dedicated runtime, the confirmation lists the Codex threads the restart interrupts. Claude permission dialogs survive (their hooks reconnect with the same card). If the session list does not answer, the restart is still offered; if the supervised agent does not answer at all, the app offers to restart its own child process (never an unverified external PID).
- If an agent was started manually, **Recover agent supervision…** checks its actual PID through the local socket, installation paths and process command. After confirmation and another identity check, it stops only that verified process and starts the installed agent under the app. A failed identity check or shutdown leaves an explicit error, never an assumed success.
- Copy an update with `agent/install.sh local --no-restart`, then use **Restart agent…** in the menu. The marker-controlled installer always stages this way. The tunnel is left running. The app clears the pending-update notice only after the new supervised agent answers.

Plan a quiet period when first switching a dedicated Codex runtime to persistent mode or updating the runtime itself. The independent mode protects ordinary agent/app restarts, not provider/runtime termination. The restart never approves tool dialogs. If the agent cannot answer identity/session checks, recovery refuses rather than killing a guessed PID. See [independent runtime limits](../agent/README.md#independent-codex-runtime).

Child exits, restart delays and termination escalation use common-mode run-loop timers in addition to process notifications. This lets supervision recover while AppKit runs a nested event loop: the dead child is reaped, its PID file is cleared and the replacement starts. The regression test reproduces the old zombie failure with a disposable `sleep` process; it never starts the real app or its services.

## Build

```bash
cd mac
swift test                       # unit tests of LonghallCore (config, launchd takeover, child processes, state, notifications)
scripts/build-app.sh [--clean]   # dist/Longhall.app and dist/Longhall-<version>.dmg (version from agent/package.json)
```

Needs Xcode (or the Command Line Tools with XCTest). `--clean` removes `mac/.build` afterwards. The binary is universal
(`LONGHALL_APP_ARCHS="arm64"` for a faster local build). Without an Apple Developer ID the app is signed ad-hoc: on another
Mac the first start needs right-click > Open. With one:

```bash
LONGHALL_SIGN_IDENTITY="Developer ID Application: Name (TEAMID)" \
LONGHALL_NOTARY_PROFILE=longhall-notary \
scripts/build-app.sh
```

signs the app and the dmg with the hardened runtime and, with the notary profile (`xcrun notarytool store-credentials`),
notarizes and staples them. Updates (Sparkle) are not built in yet.

## Install and remove

Open the dmg, drag Longhall to Applications, start it. It asks once whether to take over the tunnel and the agent from
launchd; "Not now" keeps launchd and the app only watches (the menu offers the takeover later). To remove:
`mac/scripts/uninstall.sh` (quits the app, hands back to launchd, deletes `/Applications/Longhall.app`; `--keep-app`
keeps it). Logs: `~/.local/state/longhall/tunnel.log`, `agent.log` (the app's own lines are marked `longhall-app:`) and
`app.log` (state changes, network changes, menu actions).

## Trying it without touching launchd

```bash
dist/Longhall.app/Contents/MacOS/Longhall --test [--tunnel-script PATH] [--port 18763]
```

runs a second, isolated tunnel and agent next to the real ones: everything under
`~/.local/state/longhall/app-test/prefix` (an agent with `LONGHALL_PREFIX`, machine `<name>-apptest`), the panel on port
18763 (its ssh forward on 28763 - not 18740, where the real tunnel's forward is), the socket `<name>-apptest.sock` on the
hub (no `server.json` names it, so the hub does not use it). launchd and the real files are never touched. In a test run
`kill -USR2 <app pid>` acts as a network change. The hub accepts the panel only on its own port (`localhost:8740`,
`hostAllowed`), so the test window reaches `/api/health` but shows "bad Host header" for the panel itself.

Other switches: `--status` prints the state as JSON (exit 0 when all is well, 3 otherwise; with `--test` the test run's);
`--snapshot DIR` renders the panel and the outage notices to PNG files in an offscreen window and exits (with `--test`
on the test services; without, read-only on the real port: nothing is started or changed).

## Layout

| Path | What |
| --- | --- |
| `Sources/LonghallCore/Config.swift` | paths (same defaults and variables as the agent), `tunnel.env` reader, settings |
| `Sources/LonghallCore/Launchd.swift` | launchd plists, takeover and handback, the marker |
| `Sources/LonghallCore/ChildProcess.swift` | a child kept alive like a launchd job (posix_spawn, process group, throttle, log) |
| `Sources/LonghallCore/Services.swift` | who runs the services (the app, launchd), the `--test` setup |
| `Sources/LonghallCore/Health.swift` | `tunnel.state.json` v1, what the state means, notifications, network kick spacing |
| `Sources/LonghallCore/Probes.swift` | `/api/health` on the panel port, agent ping on its socket, NWPathMonitor |
| `Sources/Longhall/` | the app: menu bar item and menu, the hall mark, About, panel window and notice, notifications, login item, `--snapshot` |
| `scripts/` | `build-app.sh` (the icon comes from `Longhall --render-icon`, `HallMark.swift`), `uninstall.sh` |
