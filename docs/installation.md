# Installation

## One command

On macOS (Apple silicon or Intel) or Linux (x64 or arm64, including Ubuntu under WSL2):

```sh
curl -fsSL https://longhall.ai/install.sh | bash
```

> The download URLs (`https://longhall.ai/install.sh` and `https://longhall.ai/releases/`)
> go live when a release is published. Until then, use a checkout (`./install.sh`, below)
> or a bundle you built yourself (`node install/bundle.mjs --out DIR`).

The installer asks one question, **"Where should your hub live?"**:

| Choice | What happens |
| --- | --- |
| **This computer** (default) | The hub and an agent are installed here. The panel opens at `http://localhost:8740`. |
| **I already have a hub** | You type the hub's SSH login (`user@host`). This computer gets an agent and a supervised SSH tunnel to that hub. |
| **On a server I own** | You type the server's SSH login. The installer runs the same bootstrap on the server over SSH (with a terminal, so `sudo` prompts work), installs the hub there with SSH-only panel access, then connects this computer to it like the previous choice. |

Everything else has a default and is not asked: the machine name comes from the
hostname (you are asked only if it cannot be turned into a valid name), there are no
project directories, MCP registration and armory enrollment stay off, and services are
installed (launchd on macOS, systemd user services on Linux). Folders, coding tools,
MCP and armory are set up afterwards in the panel's setup page. You see a four-line
summary and confirm once ("Install now?"); Ctrl-C at any prompt cancels without
installing anything.

For an SSH hub the installer makes SSH work the way you would by hand:

- If this computer has never connected to the host, it runs plain `ssh` once so you see
  OpenSSH's own fingerprint question. Compare the fingerprint with the server (its
  administrator or hosting console) before answering `yes`. Host key checking is never
  disabled and a changed host key stops the installation.
- If key login does not work without a password (`ssh -o BatchMode=yes`), it offers to
  create a dedicated key in the installation (`config/ssh/hub_ed25519`, made with
  `ssh-keygen -t ed25519 -N ''`) and authorise it with `ssh-copy-id`; you type the server
  password once. The tunnel service uses that key.
- For "On a server I own" on Linux, a non-root account needs systemd lingering so the hub
  keeps running after logout; the installer offers to run `sudo loginctl enable-linger "$USER"`
  on the server. The same offer appears for a hub on this Linux computer.

When the hub is ready, the installer starts the panel's setup guide, creates a one-hour,
single-use sign-in link, opens it in your browser (macOS `open`; Linux `xdg-open` when a
display exists; WSL `wslview`, or `cmd.exe /c start`) and prints it. Joined computers get a
sign-in link through the tunnel the same way. With `--yes` nothing is opened and no link is
printed: links are credentials and unattended logs are not the place for them.

Arguments are passed through to the wizard, so all flags below work with the one-liner:

```sh
curl -fsSL https://longhall.ai/install.sh | bash -s -- join --hub user@hub.example
curl -fsSL https://longhall.ai/install.sh | bash -s -- hub --yes --access ssh --name hub
```

### What is downloaded and checked

The bootstrap (`install/get.sh` in the repository, published as `https://longhall.ai/install.sh`)
is wrapped in a function that runs only from its last line, so a truncated download runs
nothing. It:

1. Refuses anything but macOS and Linux on x64/arm64 (WSL is detected and reported).
2. Makes sure **tmux** and an **ssh** client exist. On Linux it offers to install them with
   apt, dnf, pacman or zypper (asking first; `sudo` when you are not root). On macOS it uses
   Homebrew when present, otherwise it prints `brew install tmux` and stops. It never
   installs Homebrew. `--yes` counts as consent; without a terminal and without `--yes` it
   prints the command to run and stops.
3. Uses `node` from PATH when it is version 24 or newer. Otherwise it downloads the official
   Node.js 24 build for the platform from `nodejs.org` over HTTPS, checks it against the
   `SHASUMS256.txt` from the same site and unpacks it to `~/.local/share/longhall-runtime`.
   This is an integrity check, not an independent signature verification.
4. Downloads `latest.json` and the release archive it names from
   `https://longhall.ai/releases/`, verifies the archive's SHA-256 from `latest.json`, unpacks it
   to `~/.local/share/longhall-dist/<version>` and starts `install/wizard.mjs` from there.

The release archive is prebuilt (agent, hub server, web panel, MCP, roles and the installer).
Nothing is compiled and no npm runs on your machine. Only HTTPS is accepted for downloads.
No coding CLI or provider account is installed or authenticated by Longhall.

Environment overrides, mainly for testing: `LONGHALL_DOWNLOAD_BASE` (release directory;
plain `http://` only to `127.0.0.1` or `localhost`), `LONGHALL_INSTALL_URL` (the bootstrap
the "server" choice runs remotely; by default `install.sh` next to the release directory),
`LONGHALL_RUNTIME_DIR`, `LONGHALL_DIST_DIR`, and `LONGHALL_NO_BROWSER=1` (print the sign-in
link but do not open a browser).

### Windows (WSL2)

> **Partly verified.** On 2026-11-23 the PowerShell bootstrap ran without anyone at the keyboard
> on Windows Server 2025 (WSL 3.0.5, Ubuntu 26.04): installing WSL as administrator, turning on
> systemd, lingering, the keep-alive task with a real sign-in, the Linux installer, the hub
> answering on Windows `localhost`, a rerun and uninstall. **Not verified yet:** Windows 10 and
> Windows 11 desktops, and everything that needs a person: the UAC window, the first start of
> Ubuntu where you choose a Linux user, the arrow-key question and the browser opening. See the
> [results](windows-validation.md#7-results).

Longhall cannot run natively on Windows: sessions run in tmux and the agent and hub talk over
Unix sockets. The supported route is **WSL 2 with Ubuntu**. From a normal (not administrator)
PowerShell on Windows 10 version 2004 (build 19041) or later, or Windows 11:

```powershell
irm https://longhall.ai/install.ps1 | iex
```

`irm | iex` cannot pass options. To pass them, use the scriptblock form; everything after `--`
goes to the Longhall installer unchanged:

```powershell
& ([scriptblock]::Create((irm https://longhall.ai/install.ps1))) -Yes -- hub --yes --name pc
```

| Option | Meaning |
| --- | --- |
| `-Yes` | Answer yes to questions that change nothing destructive (install WSL, update WSL, install Ubuntu, edit `/etc/wsl.conf`, lingering, keep-alive). |
| `-AllowShutdown` | With `-Yes`, also allow restarting Ubuntu or WSL and converting a WSL 1 distribution (these close running Linux programs). Without it, those steps are asked in a console and refused without one. |
| `-Distro NAME` | WSL distribution to use or install (default `Ubuntu`). |
| `-NoKeepAlive` | Do not offer the keep-alive task. |

The bootstrap (`install/get.ps1`, published as `https://longhall.ai/install.ps1`) is wrapped in
functions that run only from its last line, so a truncated download runs nothing. It checks, in
order, and for each missing piece explains in one or two sentences what it will do and asks first:

1. **Windows build** 19041 or later (stops otherwise: update Windows). It warns when the
   firmware reports hardware virtualization turned off.
2. **WSL installed** (`wsl --status`). If not, it offers `wsl.exe --install --no-distribution`.
   That needs administrator rights: in an administrator PowerShell it runs directly; otherwise it
   offers to open one elevated window (UAC prompt) for just that command, or prints how to run it
   yourself. Installing WSL usually needs a **restart of Windows**. The script never restarts
   Windows and schedules nothing; it stops and prints the exact command to run again after the
   restart. Ubuntu is installed afterwards as your own user, not by the administrator window.
3. **Current WSL** (`wsl --version` 0.67.6 or newer, needed for systemd). The old built-in WSL
   gets `wsl.exe --update`.
4. **A WSL 2 distribution**: if `Ubuntu` is missing it runs `wsl.exe --install -d Ubuntu`
   (on Windows Server with `--web-download`), which opens Ubuntu once in the same window so you
   create your Linux user name and password; type `exit` to continue. If WSL 1 is the default it
   first offers `wsl --set-default-version 2`; an existing WSL 1 distribution is converted with
   `wsl --set-version Ubuntu 2` only after asking (back it up first with `wsl --export`).
5. **A normal default user** (not root). An installed but never opened Ubuntu is opened once
   for its first-run user setup.
6. **systemd**: Longhall's hub and agent are systemd user services. If systemd is not PID 1 it
   sets `systemd=true` in the `[boot]` section of `/etc/wsl.conf` (as root, other settings kept,
   original saved once as `/etc/wsl.conf.longhall.bak`), then asks before restarting Ubuntu with
   `wsl --terminate Ubuntu` (only that distribution). If systemd still does not start it asks
   before `wsl --shutdown` (all of WSL, including Docker Desktop's distributions).
7. **Lingering** (`loginctl enable-linger` for your Linux user), so the user services start when
   Ubuntu starts without an open terminal.
8. **Keep-alive** (optional, see below).

Then it runs the Linux bootstrap inside Ubuntu as your Linux user, attached to the same console
so the installer's arrow-key question works:
`wsl -d Ubuntu --exec bash -lc 'curl -fsSL https://longhall.ai/install.sh | bash -s -- <args>'`
(the bash script travels base64-encoded and each argument is single-quoted, so no argument is
re-interpreted by Windows or bash). From there everything is the Linux installation described
above, including the sign-in link opened in your Windows browser (`wslview` or `cmd.exe /c start`).

**Keep-alive.** WSL stops a distribution shortly after its last Windows-side process ends
(`instanceIdleTimeout`, 15 s by default) and the VM after `vmIdleTimeout`; systemd services do
not keep it alive. Without help, the hub and agent stop when you close the last Ubuntu window.
The installer asks whether to add a per-user scheduled task, **`Longhall WSL keep-alive`**
(named `Longhall WSL keep-alive (your Windows user name)` when another user of the same computer
already has one, because task names are shared by all users of a computer):
it starts when you sign in to Windows, runs in your session without administrator rights, and
holds one hidden `wsl.exe -d Ubuntu --exec sleep infinity`. It runs only while you are signed in
(locking the screen or disconnecting Remote Desktop is fine; signing out or shutting down stops
Longhall until you sign in again), and a PowerShell window may flash briefly at sign-in. The
installer does not change the global `%UserProfile%\.wslconfig`. Remove the task with:

```powershell
Unregister-ScheduledTask -TaskName 'Longhall WSL keep-alive' -Confirm:$false
wsl.exe --terminate Ubuntu   # optional: stop Ubuntu now
```

**Where things are.** The panel of a hub on this computer is at `http://localhost:8740` in
the Windows browser: WSL 2 forwards ports bound to `127.0.0.1` inside Linux to Windows
`localhost`, both in the default NAT networking mode (`localhostForwarding`, on by default) and in
mirrored mode (Windows 11 22H2 and later). Other computers on your network cannot reach it,
which matches the hub's loopback-only design. Coding tools must be installed and signed in
**inside Ubuntu** (open it with `wsl -d Ubuntu`): Claude Code and the Codex CLI document
installing their Linux build inside WSL 2; for the Antigravity CLI (`agy`) there is no official
WSL guidance and users report sign-in persistence problems because WSL has no desktop keyring.
Longhall does not control Windows desktop apps or tools installed on the Windows side.
Diagnostics: `wsl -d Ubuntu -- ~/.local/share/longhall-managed/bin/longhall doctor`.

**Windows Server.** Installing Ubuntu (`wsl.exe --install -d Ubuntu --web-download`) needs
administrator permission there, also after the restart, so the second run asks for it again. The
Windows user who answers that prompt is the one who gets Ubuntu, so use an account that is an
administrator itself.

**Limits.** Windows apps are not controlled; Longhall runs only while Ubuntu runs (keep-alive
while signed in, or an open Ubuntu window); the first WSL installation needs a restart of
Windows; projects should live in the Linux file system (`~/...`), not under `/mnt/c`, for speed
and file watching. If `irm` fails with "Could not create SSL/TLS secure channel" on an old
Windows PowerShell, run `[Net.ServicePointManager]::SecurityProtocol = 'Tls12'` first.

**Undo.** Inside Ubuntu: `~/.local/share/longhall-managed/bin/longhall uninstall` (see
[uninstall](#update-recovery-diagnostics-and-uninstall)). On Windows: remove the keep-alive task
as above. To turn systemd off again, restore `/etc/wsl.conf.longhall.bak` (or remove
`systemd=true`) and run `wsl --terminate Ubuntu`; `sudo loginctl disable-linger "$USER"` turns
lingering off. WSL and Ubuntu stay installed; remove Ubuntu with `wsl --unregister Ubuntu`
(deletes everything in it) and WSL from Settings > Apps if you no longer need them.

Without the bootstrap, the manual route still works: install Ubuntu (`wsl --install -d Ubuntu`),
enable systemd as above, open Ubuntu and run the Linux one-liner there.

## From a checkout

The repository entry point builds the packages from source (`npm ci` and `npm run build`
in each package) and then runs the same wizard:

```sh
./install.sh
```

For unattended setup on a fresh Debian/Ubuntu host (or macOS with Homebrew):

```sh
./install.sh hub --yes --install-deps --name hub --access ssh
```

`--install-deps` installs tmux, Git and the download/SSH prerequisites. On Linux,
Node.js 24 is downloaded from nodejs.org as described above; on macOS, Homebrew supplies
Node.js 24 and tmux. Other Linux distributions can install Node.js 24+, npm, tmux, Git and
OpenSSH themselves and omit `--install-deps`.

To build the release archive the one-liner downloads:

```sh
node install/bundle.mjs --out dist-release        # builds all packages first
node install/bundle.mjs --out dist-release --no-build
```

It writes `longhall-<version>.tar.gz`, `longhall-<version>.tar.gz.sha256` and `latest.json`
(`version`, `file`, `sha256`, `node`, `builtAt`); the version comes from `agent/package.json`.
The archive has one top-level directory `longhall-<version>/` with the built files at the
paths the wizard copies from a checkout, plus `install.sh`, `LICENSE`, `NOTICE`, `VERSION`
and the `PREBUILT` marker. Publishing means uploading these three files to
`https://longhall.ai/releases/` and `install/get.sh` as `https://longhall.ai/install.sh`.

## Files and services

The default installation root is `~/.local/share/longhall-managed`, separate from
legacy `agent/install.sh` installations. The one-liner also keeps Node.js (if it had to
download it) in `~/.local/share/longhall-runtime` and the unpacked release in
`~/.local/share/longhall-dist/<version>`. Use `--prefix /absolute/dedicated/path`
for another instance. The wizard never adopts legacy directories. Pick a short
path: Unix sockets have a small platform-dependent path-length limit.

| Directory | Contents |
| --- | --- |
| `bin/longhall` | Management commands and the existing agent CLI |
| `share/` | Agent, roles, MCP, installer, and (on a hub) server and web panel |
| `config/` | Configuration, private tokens, pairing state, MCP ownership and backups |
| `state/` | Agent socket/state, hub database and logs |
| `share.previous/` | Previous runtime after an update; not an automatic database rollback |
| `install.json` | Saved installation options, installed version and completion state |
| `releases/` | The release downloaded by `longhall update` (only the current one is kept) |
| `config/ssh/` | The dedicated SSH key, when the installer created one for the hub connection |

Use the full command path or add its `bin` directory to your PATH:

```sh
~/.local/share/longhall-managed/bin/longhall doctor
~/.local/share/longhall-managed/bin/longhall login
```

The installer does not edit shell startup files. On macOS it creates per-user
launchd agents, which start when that user logs in. On Linux it uses systemd user
services; enable lingering first so they survive logout and start at boot:

```sh
sudo loginctl enable-linger "$USER"
```

A root installation uses system services. Prefer a dedicated unprivileged account
for a shared hub. Services are named using a hash of the installation root, so
separate prefixes do not overwrite each other's services. The daemon PATH includes
the chosen Node executable and common CLI installation directories.
`--service none` only installs files and prints foreground commands; supervise
`longhall run agent` and `longhall run hub` (or `tunnel`) yourself, then run
`longhall finish`. It does not pretend that a container has systemd.

## First login and access

The hub always binds to `127.0.0.1`. `--access local` is for a browser on the hub.
`--access ssh` prints the forwarding command for another computer:

```sh
ssh -N -L 8740:127.0.0.1:8740 user@hub.example
```

Run `longhall login` on the hub and open its one-hour, single-use link through that
tunnel. Existing browser-cookie authentication remains unchanged. There is no new
password account or passkey flow in this wizard. Login links are credentials;
the installer does not print them into unattended installation logs.

The planned external-access options are a domain with Caddy HTTPS, Cloudflare
Tunnel, and Tailscale. This version implements local access and SSH only. Do not
expose the current hub publicly merely by changing its bind address: device
pairing, stronger browser authentication and the public-access policy must land
first. SSH over an existing private network such as Tailscale works with the same
SSH target option; installing or configuring that network is outside this wizard.

## Join another Mac or Linux host

Interactively ("I already have a hub"), the installer walks through the host key and key
setup described above. For `--yes`, first verify the hub's SSH fingerprint through a
trusted channel, establish SSH access with a key, and make sure unattended
`ssh -o BatchMode=yes user@hub.example` works. The wizard requires an existing known-host entry; it never disables host
key checking or silently trusts a new key. Its SSH key must work without an
interactive prompt when the system service starts (an unlocked login-time agent
alone may not survive a reboot).

On the joining host (one-liner with `bash -s -- join ...`, or from a checkout):

```sh
./install.sh join --yes --name laptop --hub user@hub.example \
  --key ~/.ssh/hub_ed25519 --dirs '["~/projects"]' \
  --mcp detected --enroll detected
```

For a custom installation root on the hub, add
`--hub-command /home/user/hub/bin/longhall`. `--ssh-port` selects the SSH port;
`--port` selects the local panel forwarding port when 8740 is already occupied.
A different port is added as an exact loopback Host/Origin allowlist entry on the
hub, with a brief restart of its managed hub service. A manually supervised hub
needs that allowlist entry and restart performed by its operator first.

Pairing uses the user's authenticated SSH connection. The wizard provisions a
separate revocable service token for this installation, transfers it directly over
SSH into a mode-600 file, starts a supervised reverse Unix-socket tunnel and a
loopback panel forward, then attaches the agent to the hub. Repeating setup uses
the same saved identity and token. A host name already owned by another
installation is refused. SSH failures, offline agents and partial setups return
an error rather than a success message. After fixing the problem, rerun setup or
`longhall finish` as instructed.

This is **SSH account pairing with a single-use host grant**. SSH authenticates
access to the hub account. Before provisioning a new host's MCP credential, the
wizard issues and consumes a five-minute `purpose: host` code from the same
`PairingCodes` store in `devices.mts` used by mobile pairing. The code binds the
machine name, installation identity and MCP opt-in; exchange input cannot raise
its permissions. The code travels only through private process stdin/stdout and
is stored only as a hash. Consumption, service-token creation and audit commit
atomically, and replay or expiry cannot rotate an existing token.

`server.mjs host-pairing issue|exchange` is the CLI adapter; it is reached through
the authenticated SSH account, not an unauthenticated public HTTP endpoint.
Mobile device codes cannot provision hosts, host codes cannot pair phones, and
device credentials never turn into dispatcher/admin tokens. Existing installations
reuse their saved token; they do not need to re-pair on update. An older hub that
lacks the host-pairing command must be updated first: there is no silent fallback
to direct service-token creation. SSH still authenticates and transports the host
connection; possession of a code alone does not establish an SSH tunnel.

## Coding tools, MCP, roles and armory

Detection covers Claude Code, Codex and Antigravity CLI/app/configuration. A
configuration directory is evidence of a tool setup, not proof of a runnable,
authenticated CLI; `doctor` distinguishes these cases. A hub works without any
coding CLI, but running sessions needs a separately authenticated CLI on an agent.

`--mcp detected` explicitly opts into user-global registration for the detected
tools. The default is `none`. Tokens have dispatcher scopes when MCP is selected,
and read-only scopes otherwise. This does not grant permission to approve tool
requests. Registration changes only `longhall` in these files:

- Claude Code: `~/.claude.json` (`mcpServers.longhall`).
- Codex: `~/.codex/config.toml` (`mcp_servers.longhall`).
- Antigravity: `~/.gemini/config/mcp_config.json` (`mcpServers.longhall`).

Existing unrelated settings remain intact. Original files are backed up in the
installation's `config/backups`; foreign or manually changed Longhall entries
cause an error, not a takeover. Open new coding-tool sessions to load MCP changes.
Builder and Jarl roles are copied with the agent and selected per session; they
are not enabled globally.

`--enroll detected` explicitly authorizes armory management for each detected tool.
The default is `none`. Enrollment uses the hub's existing audited API; it does not
create a canon, register an armory repo or deploy rules. Register your armory and
review its preview in the panel before deploying. Uninstallation leaves any
previously deployed armory files in place, matching existing unenroll semantics.

## Moving the hub

Many people start with the hub on the computer they work on and later get a server that
is always on. `longhall hub move` moves the hub there without losing anything: orders,
routines, session history, usage, settings, panel sign-ins, paired phones and the other
paired computers. It works for installations made by this installer (launchd or systemd
services; not `--service none`).

Run it on the computer where the hub runs now, with an SSH login to the new server:

```sh
longhall hub move user@server            # interactive: shows a plan, asks once
longhall hub move user@server --key ~/.ssh/server_ed25519 --ssh-port 2222 --yes
longhall hub move user@server --check    # only the checks; nothing changes
```

Settings > Hub in the panel runs the same move: it runs the checks, shows the plan and
what is missing (the server's key fingerprint to confirm, a public key to add to the
server), then starts the move and shows its log.

**Which Longhall the server gets.** A hub installed from a release (the one-line installer
or `longhall update`) sends that release to the server itself, so the server gets exactly
this hub's version and nothing is downloaded from longhall.ai: a private
`longhall-<version>.tar.gz` of the release and this installation's `get.sh` go into the
same private directory as the data archive, and the server runs
`LONGHALL_BUNDLE=... LONGHALL_BUNDLE_SHA256=... bash get.sh hub --yes ...`, which checks the
SHA-256 before it installs anything (Node.js is still downloaded from nodejs.org when the
server has no Node.js 24). A hub installed from a repository checkout installs the
published release there instead, which must not be older than this hub.

What happens, in this order:

1. **Checks, nothing changed yet.** SSH to the server (fingerprint prompt and an optional
   key, as in the first installation); the server runs Linux or macOS and has no Longhall
   installation in `~/.local/share/longhall-managed`; for a hub from a repository checkout,
   the published release is not older than this hub. The plan lists what moves and what
   needs work by hand, then asks once.
2. **The hub stops here** (the agent keeps running). Its database is copied consistently
   (`VACUUM INTO`) with `server.json`, the paired computers, `known_hosts` and settings
   files into a private archive (mode 600) that goes to a mode-700 directory on the
   server, together with the release bundle and `get.sh` when the hub sends its own
   release. Everything there is removed on both sides afterwards, also when something fails.
3. **The server gets Longhall with this data** (`hub --yes --import ...` through the same
   bootstrap as "On a server I own", including turning on lingering with `sudo` in a terminal). The admin
   token, port, allowed hosts, panel address and notification settings stay; paths and the
   paired computers' sockets are rewritten for the server. The server's own agent gets a new
   name from its host name (`--name` chooses another). The move checks that the new hub
   runs, uses the same admin token and lists the paired computers.
4. **This computer becomes a joined computer with the same name**, installation identity
   and local port: it pairs with the new hub, the hub service is removed and the tunnel
   service starts. The panel here stays at `http://localhost:<port>`, so browser sign-ins
   and MCP registrations keep working. This hub's database, `server.json` and pairings are
   moved to `<prefix>/hub-move/rollback`, never deleted.

At the end the move prints, for every other paired computer, the one command to run on it.
Those computers are offline until then:

```sh
longhall rehome user@server     # on each other computer; add --ssh-port, --key or --yes as needed
```

`rehome` sets up SSH to the server (prompts as at installation), finds the pairing the
computer had on its old hub (same name, installation identity and token; another identity
is refused), switches the tunnel and checks that the computer is online.

**What does not move by itself.** The move refuses until these are handled, or until you
pass `--accept-manual-work` to move anyway and handle them afterwards:

- an armory whose repository lives on the hub's own disk: move it to one of your computers
  first (Armory page), or copy the folder to the same path on the server;
- machines added "over SSH from the hub": the new hub connects to them itself, so add them
  again on the new hub after the move.

If the panel address (`publicUrl`) is not `localhost`, point its DNS name or reverse proxy
at the new server; phones paired to another address must be paired again. Sockets and
files outside the installation directory are listed as notes and must be moved by hand.

**Without a terminal** (the panel, scripts): `--check` runs the checks without any prompt
and `--check --json` prints one JSON object (exit 0 when the move can start):

- `{"ok":true,"plan":{"target","sshPort","targetOs","targetName","version","versionSource":"local"|"published","source","others","warnings","blockers":[{"kind","name","text"}],"key"}}`;
  blockers are listed, not an error: the move needs `--accept-manual-work` for them;
- `{"ok":false,"need":"host-key","fingerprints":["SHA256:..."],"error"}`: this computer has
  not connected to the server before. Compare a fingerprint with the one the server's
  administrator or hosting console shows, then pass it with `--trust-host SHA256:...`
  (to `--check` or the move). It is added to `~/.ssh/known_hosts` only when the server
  offers a key with exactly that fingerprint; host key checking is never turned off;
- `{"ok":false,"need":"key-login","keyFile","publicKey","error"}`: no SSH key logs in.
  The check creates `<prefix>/config/ssh/hub_ed25519` (the only change it makes); add
  `publicKey` to `~/.ssh/authorized_keys` on the server and check again. Without `--key`
  the check and the move use that key whenever the default login does not work;
- `{"ok":false,"error"}` for everything else, with `"phase"` when a move is unfinished.

`hub move user@server --yes [--ssh-port N] [--accept-manual-work]` then runs without any
prompt. On a Linux server lingering must already be on for that account
(`sudo loginctl enable-linger "$USER"` there), because nobody can answer `sudo`; the move
refuses before anything changes otherwise. Every move appends its log, with a timestamp
per line, to `<prefix>/state/hub-move.log` (mode 600, kept after success and failure),
including the server installer's output when there is no terminal.

**Interruptions.** Progress is recorded in `<prefix>/hub-move/state.json`. Rerun the same
command to continue. Until the data has reached the server, a failure restarts the hub
here and nothing changes. From the moment the server's installer starts with the data,
the hub here is never restarted on its own, so two hubs never serve the same data;
rerun the command or undo. `longhall doctor` reports an unfinished move.

**Undo** on the old hub computer, as long as `<prefix>/hub-move` exists:

```sh
longhall hub move --undo
```

It first stops the hub on the server (`longhall uninstall --discard-import <id>` there,
which keeps its files; add `--purge` there to remove them), then restores this computer's
hub with the data it had when the move started and starts it again. Changes made on the new
hub since the move are not brought back. Computers that ran `rehome` run it again with this
computer's SSH login. If the server cannot be reached, undo refuses; stop that hub yourself
and use `--undo --force`. When everything works on the new server, delete
`<prefix>/hub-move` to drop the rollback copy.

## Update, recovery, diagnostics and uninstall

```sh
longhall update
longhall update --source /path/to/trusted/longhall-checkout
longhall doctor
longhall uninstall
# Or remove this installation's configuration/database/backups too:
longhall uninstall --purge
```

`longhall update` without `--source` downloads `latest.json` from the download base,
says "already up to date" when the installed version is the same or newer, and otherwise
downloads the archive, verifies its SHA-256, unpacks it to `releases/<version>` in the
installation and updates from it (a wrong checksum stops before anything changes). With
`--source` it updates from a checkout (built first) or an unpacked release, as before.
Updates retain configuration, tokens and identity, stage the runtime, stop only this
installation's services, swap the files and restart. No git pull or merge happens.
A failed download or build leaves the running installation intact. An interruption after the swap can be recovered by rerunning
from the same source and prefix; the saved manifest remains marked incomplete
until connectivity, enrollment and MCP registration succeed. Server database
migration backups remain governed by the existing server implementation.

`doctor` checks Node, tmux, agent RPC, bundled roles, service state, credential file
permissions and whether the hub sees this agent online. It returns nonzero on
failure and gives the log location. On Linux use `journalctl --user` (or system
journalctl for root); on macOS see `state/agent.log`, `hub.log` and `tunnel.log`.
A missing optional coding CLI is informational. Diagnostic output contains no
tokens or login links.

Uninstall a joining host while its hub and tunnel are reachable: its enrollment,
registration and token must be revoked before removing local files. Uninstall all
paired hosts before uninstalling the hub. If the hub is unavailable, restore
connectivity and retry; the wizard does not silently leave a live credential.
Only unchanged MCP entries owned by this installation are removed. Regular
uninstall retains data for restoration; `--purge` removes the dedicated prefix
(including a dedicated SSH key the installer created; remove its line from the hub's
`~/.ssh/authorized_keys` yourself). `~/.local/share/longhall-runtime` and
`~/.local/share/longhall-dist` are shared and kept; delete them when no installation uses them.
Node.js, tmux, SSH configuration and user lingering are shared prerequisites and
are intentionally retained. No coding sessions are killed by uninstalling the
daemons; end sessions explicitly before retiring a machine.

## Tests

```sh
npm --prefix collector ci && npm --prefix collector run build
npm --prefix agent ci && npm --prefix agent run build
node --test install/test/*.test.mjs
```

The Windows bootstrap has a Docker-based check that needs no Windows machine: the PowerShell
parser, PSScriptAnalyzer with Windows PowerShell 5.1 compatibility rules, Pester tests of every
decision with the Windows calls mocked, and the real `/etc/wsl.conf` edit in an Ubuntu container
(`node --test` above only covers its truncation guard):

```sh
install/test/ps1-check.sh
```

The one-command installation has an opt-in end-to-end check that never touches the real
installation (isolated HOME, a short prefix under `/tmp`, its own tmux server, no services):

```sh
node install/test/bundle-e2e.mjs --disposable /path/to/new/workdir [--no-build] [--fresh-node]
node install/test/bundle-e2e.mjs --disposable /path/to/new/workdir --no-build --docker ubuntu:24.04
node install/test/bundle-e2e.mjs --disposable /path/to/new/workdir --no-build --docker-join ubuntu:24.04
node install/test/bundle-e2e.mjs --disposable /path/to/new/workdir --no-build --docker-server ubuntu:24.04
node install/test/bundle-e2e.mjs --disposable /path/to/new/workdir --no-build --docker-move ubuntu:24.04
```

The first builds a bundle and a fake newer one, serves them on `127.0.0.1`, runs
`curl ... | bash -s -- hub --yes --service none`, supervises `longhall run agent|hub`, runs
finish, doctor and `/api/health`, refuses a tampered update, updates, uninstalls, and on
macOS drives the interactive prompts through a pseudo-terminal (`--fresh-node` makes the
bootstrap download Node). `--docker` repeats the bootstrap and hub install in a fresh
container (Node and tmux installed by the bootstrap). `--docker-join` answers the real
prompts of "I already have a hub" with `expect` against a second container running sshd
(fingerprint, key creation, `ssh-copy-id` password). `--docker-server` does the same for
"On a server I own" against a container that boots systemd, so the remote hub runs as real
systemd user services after lingering is enabled through `sudo`. `--docker-move` builds
one image (systemd, sshd, expect, Node 24) and runs three containers: a hub with an order,
a display setting, onboarding progress and a web sign-in, a computer joined to it and an
empty server. It interrupts `hub move` after the export and after the import, reruns it to
the end, checks the data, the old cookie through the tunnel and `doctor` everywhere,
rehomes the joined computer, then undoes the move and rehomes back.

The clean-host integration procedure and its results are recorded in
[installation validation](installation-validation.md); shared host-code integration
and live launchd QA are recorded in [follow-up validation](installation-followup.md). Browser installation tests
use `e2e/wizard.config.ts`, with explicit test-only URL and login-link inputs. They
do not load the regular E2E target configuration or require provider accounts.
