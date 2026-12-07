# Installation wizard validation — 2026-11-05

This records the initial pre-merge validation of `feature/install-wizard`, based
on `9c2ee3a`. The later authorized rebase/merge, hosted CI and isolated launchd
validation are recorded in [follow-up validation](installation-followup.md).
No deployment to an existing user hub was performed.

[Sanitized execution log](validation/install-wizard.txt) records the checks below.
Full build and diagnostic logs were retained separately from the public source;
they contain installation paths and are not needed to reproduce the tests.

## Results

| Package/check | Result |
| --- | --- |
| collector | 46 passed |
| agent | 210 passed |
| server | 106 passed |
| web | 72 passed |
| mcp | 42 passed |
| Builder guard | 10 passed |
| wizard unit tests | 8 passed on macOS; the same 8 passed on Ubuntu |
| isolated browser E2E | 1 passed |
| launchd configuration | `plutil -lint` passed |

The existing live-provider E2E suite was **not run**: it needs authenticated coding
CLIs, active sessions and machine-specific fixtures. The new browser suite uses a
separate Playwright config, explicit disposable-hub inputs and no provider account.
No real Claude/Codex/Antigravity coding turn was run. Tool configuration directories
on the disposable peer were fixtures; actual MCP initialization and a tool call
used the installed MCP bundle, SDK, SSH tunnel and service token.

## Clean Linux host

One temporary Hetzner `cpx02` (1 vCPU, 1 GB RAM), Ubuntu 24.04, was used. A temporary
2 GB swap file allowed source builds on this smallest instance. The hub ran as a
system service. The peer ran under a separate unprivileged OS account with its own
home, private key, configuration and systemd user services with lingering. This
validates the remote SSH protocol and account isolation on one kernel; it is not
a two-kernel/network-fault test.

Executed lifecycle:

1. Install dependencies and the hub from a source checkout with
   `./install.sh hub --yes --install-deps --name test-hub --access ssh`.
2. Join from the separate account using verified SSH and a generated test key,
   `--name test-peer --port 8741 --mcp detected --enroll detected`.
3. Verify both agents online, all bundled roles, three MCP registrations,
   three armory enrollments, private file modes and both doctors.
4. Repeat installation, then update both installations using their installed
   `longhall update --source ...` commands. Both service-token hashes stayed equal.
5. Check HTTP 401 for an invalid token and HTTP 403 when a dispatcher tries to
   enroll a machine. Refuse a different installation identity claiming an existing
   host name without printing credentials. Run a real MCP `sessions/list` call.
6. Use Chromium for login, replay rejection, both machines online, roles and
   enrollment checks. Test configuration never falls back to a user hub.
7. Reboot the actual server. Hub, peer and tunnel returned without manual start;
   both doctors passed. The peer uses a noninteractive test key, not a transient
   workstation SSH agent.
8. Uninstall the peer while retaining data. Its old token returned 401, the hub
   registration disappeared and unrelated settings/MCP entries remained intact.
9. Restore from retained configuration. The installation identity stayed the same
   and a new token replaced the revoked one; doctor passed.
10. Purge the peer, then the hub. Their roots and system/user service files were
    removed; no Longhall system units remained.
11. Copy logs off the instance, delete it through `hcloud`, and inspect both the
    full server list and the test-label-filtered list. **No temporary test server
    remains.** No extra cloud volume, snapshot, floating IP or second server was
    created.

The tests caught and fixed systemd WorkingDirectory quoting, a tunnel-readiness
race, custom forwarding-port Host allowlisting, and missing npm PATH in installed
`update`. Failed attempts did not report success; subsequent retries completed.
The custom-port setup adds only exact loopback hosts and briefly restarts the
managed hub when its allowlist changes.

## macOS scope

A separate directory was used with `--service none`. Source installation and purge
passed, the generated launchd plist passed Apple's parser, and unit tests covered
argument escaping and MCP ownership/preservation. No system service, global MCP
registration, armory enrollment or provider configuration was installed on the
workstation. **Live launchd startup and reboot remain to be validated on a
disposable Mac or an explicitly approved account.**

## Reproduction

Build the packages in the README dependency order, then run their tests and:

```sh
node --test roles/builder/hooks/guard.test.mjs
node --test install/test/*.test.mjs
```

On disposable fixtures named `test-hub` and `test-peer`, the read/authorization
integration harness accepts explicit roots and a checkout with MCP dependencies:

```sh
node install/test/live-check.mjs --disposable \
  /path/to/hub /path/to/peer /path/to/checkout/mcp
```

For the browser suite, first create a fresh one-time login link on that test hub
and store it in a private temporary file. Forward the same allowed panel port:

```sh
cd e2e
npm ci
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium
LONGHALL_WIZARD_URL=http://127.0.0.1:8741 \
LONGHALL_WIZARD_LOGIN_FILE=/path/to/private/login-link \
  npm test -- --config=wizard.config.ts
```

The login-link file is a secret and must not be committed or printed in logs.
The wizard unit tests are also included in the existing agent CI jobs on Linux
and macOS. CI was not claimed as passed remotely; this branch was not pushed.

## Remaining integration and release decisions

- Merge/push/release approval remains with the repository owner/coordinator.
- Reuse the mobile application's shared `devices.mts` exchange after merging it;
  the wizard currently uses an isolated SSH pairing adapter and does not add a
  competing one-time-code store or change server login/service-token behavior.
- Public HTTPS, Cloudflare Tunnel and managed Tailscale setup remain outside this
  version, pending the authentication/access work in the external-access plan.
- Decide on published release bundles versus source builds, and schedule live
  macOS service testing plus provider-authenticated E2E before claiming those paths.
