# Security policy

## Report a vulnerability privately

Do not include credentials, private transcripts or exploit details in public issues or pull requests. Report a vulnerability privately through GitHub: **Security → Report a vulnerability** in this repository (private vulnerability reporting). If you cannot use GitHub, write to marcin@longhall.ai with "Longhall security" in the subject.

Include the affected version or commit, operating system, tool version, a minimal reproduction using synthetic data, the expected impact and any mitigation you have identified. Share credentials only if they are disposable test credentials. No response-time guarantee is currently offered.

Only the current development version is maintained. There is no separate long-term security maintenance branch. Review the changelog and back up state before upgrading.

## Deployment boundary

Longhall is a control plane for coding agents running as your operating-system user. It can read conversations and project configuration, start processes, edit managed armory files, run routine shell steps and send instructions to agents. It is intended for trusted operators, not as a multi-tenant boundary between mutually untrusted users.

- Keep the hub on `127.0.0.1` and use SSH tunnels for remote access. Direct public internet exposure is not a supported default deployment.
- Protect the agent's Unix socket, SSH access, configuration directory and state directory with your normal user-account controls.
- Treat login links, session cookies, API tokens and dispatcher service tokens as credentials. A one-time link can create a long-lived browser session. Do not include links or cookies in logs, screenshots or bug reports.
- Protect backups too: the database and transcripts can contain prompts, file paths, account details and audit parameters.
- Use dedicated test directories and accounts for live tests. Do not give untrusted contributors access to a hub controlling your normal working sessions.

## Permissions and automation

Longhall's guards reduce accidental operations; they do not sandbox the underlying tools. Existing sessions may require explicit confirmation or be read-only. Armory deployment requires enrollment and backs up overwritten files, but a backup does not prevent an agent from performing an authorized action.

Dispatcher service tokens cannot answer permission requests or TUI dialogs, write to unmanaged sessions, or enroll armory nodes. They can nevertheless start privileged work: Claude Code `auto` mode is allowed, and Codex threads may use `danger-full-access` with approval policy `never`. Routines may also run shell steps with the machine user's permissions. Grant tokens and configure these modes only for dispatchers you trust.

Review provider permissions and sandbox settings before starting work. Longhall's audit log helps investigate actions; it does not make them reversible. TUI parsing depends on upstream CLI behavior and is not a substitute for an operating-system security boundary.

## Before public distribution

The private route above (GitHub private vulnerability reporting and the e-mail address) is turned on together with making the repository public. Keep release artifacts free of local configuration, databases, dependency folders, private roles and development screenshots. A publication data audit is separate from a full application security review.
