# Shared host pairing and live launchd validation

## Merged wizard

The original wizard was rebased onto the mobile/PWA merge `4b9149e` and merged
by fast-forward into `main` as `f21ee437b5544c4545200eac9cc03676983eed0b`.
Hosted CI run `42109496698` completed successfully: collector, agent, server, MCP and web on Linux, plus
agent and server on macOS. The agent jobs include wizard unit tests.

Local checks on that combined revision passed: collector 46, agent 214, server
111, web 74, MCP 42, Builder guard 10, wizard 8, and both isolated mobile browser
E2E tests. No existing user hub or agent was deployed, restarted or updated.
The main checkout was left alone; the remote update was a fast-forward from the
wizard's separate worktree.

## Host-code integration

The follow-up branch `feature/install-host-pairing` adds a CLI-only adapter to
`PairingCodes` from the mobile module. New host provisioning now issues a
five-minute `host` grant, then exchanges it for its own read-only or dispatcher
MCP service token. There is no second code store, public host-exchange endpoint,
SSH key distribution or device-token privilege escalation.

The issuer binds the grant to the host name, installation identity and explicit
MCP opt-in. Exchange is transactional: code consumption, credential issuance and
auditing succeed together or roll back. Scope fields passed during exchange are
ignored. Existing paired hosts retain their token across updates. Codes/tokens
are never printed in the installation log, passed through argv or stored in
plaintext in SQLite/audit. The installer's existing private per-host token files
remain the credential-recovery mechanism.

Server tests cover cross-purpose rejection in both directions, expiry/replay,
identity mismatch, ignored scope escalation, transactional rollback after a token
storage failure, secret-free storage/audit and revocation. The wizard test fixture
refuses direct service-token creation so a regression cannot bypass the code path.
The real installed bundle was also exercised during the launchd test below.

## Live macOS QA

The opt-in harness is `install/test/mac-launchd.mjs`:

```sh
node --disable-warning=ExperimentalWarning install/test/mac-launchd.mjs \
  --disposable /absolute/short/empty/test-prefix
```

It stages the real source installation with `--service none`, configures empty
tool homes and a separate tmux server, disables coding-tool adapters, then
registers two uniquely named test services using the product launchd renderer and
manager. Temporary plists use the normal per-user LaunchAgents location and are
removed at the end. No existing agent, tool configuration, global MCP registration
or enrollment is changed.

Observed results:

- launchd bootstrap, both generated plists, agent RPC, online registration and
  `longhall doctor` passed;
- the installed server issued/consumed a shared host grant once; its audit record
  existed and the service token could read the isolated hub;
- revocation made that token return HTTP 401;
- `launchctl kickstart -k` restarted each test service with a new PID; doctor
  passed again;
- uninstall booted out both test services and removed both plists and the prefix;
- the PID/status lines of every pre-existing Longhall service matched before,
  during and after the test.

[Execution evidence](validation/install-host-pairing.txt) contains the test output.
This is live launchd validation in the existing user's GUI domain, with an
isolated Longhall instance. It does not claim a reboot/login test, a new macOS
account, or authenticated Claude/Codex/Antigravity session creation. The workstation
was not rebooted. No new cloud server was needed; the earlier Linux test server
remains deleted.
