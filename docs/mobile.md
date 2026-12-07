# Phone access: PWA and Android

Longhall uses one universal client paired with an independently hosted hub. Stages 1 and 2 deliver the hub pairing API and an installable PWA. Stage 3 adds a universal Android APK with Capacitor, native credential storage, local unlocking and optional native notifications. Stage 4 (0.25.0) makes the Android app the main phone client: phone access through Tailscale set up from the panel, a signed APK shipped with every Longhall release and served by the hub, self-update, a live connection for instant alerts and a phone-first UI.

## Delivered architecture

- `server/src/devices.mts`: purpose-bound, single-use codes and revocable device credentials in the hub SQLite database. The additive `pairing_codes` and `devices` tables do not change panel login or service tokens.
- `server/src/http.mts`: authentication integration, explicit device route allowlist, pairing and device management endpoints. No changes to `main.mts` are necessary.
- Panel **Phone** (`/#/phone`): QR code, pairing link, read-only choice, device list, expiry, last use and **Disconnect**.
- `/pair`: a browser landing page, with the credential in the URL fragment. It removes the fragment from browser history before making API calls. Scanning with the phone camera opens this page; no camera permission is needed in the PWA.
- `/mobile/`: separate, lazy-loaded React UI for sessions, the latest 80 transcript entries, Waiting for you, plain messages and notifications. It shares the hub with the panel but has no administration controls.
- A manifest with 192px and 512px icons and a network-only service worker. Offline navigation displays a reconnect screen. No API data, transcript, token or queued action is put in Cache Storage, localStorage or IndexedDB.

The UI polls every five seconds and when brought back to the foreground. Device credentials cannot open the unrestricted panel WebSocket. Disconnect blocks the next API request immediately; an open PWA clears its private view on its next request, normally within five seconds. It cannot cancel an agent action already accepted before disconnection or erase a transcript someone has already viewed.

## Pairing and access

1. The administrator opens **Phone** in the existing panel and selects interactive or read-only access.
2. The hub generates a random 256-bit code valid for five minutes. Only its SHA-256 hash is stored. Every code works once, even under concurrent exchange attempts.
3. The QR opens `https://hub.example.com/pair#code=<code>`. On that page the user names the device and explicitly pairs it. The page also accepts a pasted code, PWA link or the native link format `longhall://pair?url=<hub-origin>&code=<code>`. A pasted link for another hub is rejected.
4. The exchange issues a random per-device token, independent of the server administrator token. Only its hash is stored. Scope escalation in the exchange request is ignored; the administrator's original grant is authoritative.
5. The PWA receives the token only as `longhall_device`, an HttpOnly, SameSite=Strict cookie, with Secure when `publicUrl` uses HTTPS. The credential has an absolute lifetime of 30 days. Mobile requests explicitly select device authentication so an existing panel cookie cannot supply administrator rights.
6. Install from the browser's **Add to Home screen / Install app** menu. The in-app install button is shown when the browser offers the installation prompt. Pair again after expiry or disconnection.

Use a separate browser/profile for an independently paired second computer if the main panel browser should retain its own login. A browser device cookie is not Android Keystore storage. The Android app uses the separate native credential store described below.

### Scopes

| Scope | Allowed operations |
| --- | --- |
| `read` | Device identity, session tree, individual session/history/dialog, current permission requests, notifications, display settings (role names, read only), self-disconnect |
| `message` | Send a plain message to an existing session; no slash commands, control characters, force, raw keys or arbitrary RPC arguments |
| `respond` | Answer hook questions, allow a request once, deny it, select a numbered option in a current terminal question/permission/plan dialog, or answer an Antigravity permission dialog (allow once, allow in this conversation, deny; 0.25.2) |

Read-only grants contain `read`. Interactive grants contain `read`, `message`, `respond`. Neither includes token management, machine management, armory, roles, session creation, kill, restart, settings, uploads or routine management. New panel endpoints are unavailable to devices unless explicitly added to the allowlist.

Every response requires `confirm: true` in the API request. Since 0.25.4 the app sends a card answer at once (the owner dropped the second confirmation sheet); the sheet stays for disconnecting, forgetting the hub and messages to sessions started outside Longhall. Messages may carry images (0.25.4): pasted or picked in the composer, uploaded with `POST .../sessions/:sid/upload` (message scope) and sent as paths (Claude, Antigravity) or `images` (Codex). Hook approvals do not persist allow rules; hook plan approvals retain manual permissions. Terminal settings/trust menus, free-text terminal options and raw key navigation must be handled in the terminal. A changed terminal dialog fingerprint is rejected. Existing hub and agent guards still apply, including confirmation for an unmanaged session and read-only ownership of external Codex threads.

All authenticated device API calls, including denied operations, carry `device:<id>` in the audit log. Pairing creation, exchange and disconnection are audited without credential plaintext. Pairing exchange has per-peer and global limits (20/100 requests per minute); it does not trust forwarded client IP headers. Limits are process-local and reset on a hub restart. Behind a proxy, clients share the direct proxy peer budget.

## Phone access through Tailscale (0.25.0)

The hub keeps listening on loopback only. **Phone** in the panel publishes it inside the user's own tailnet with `tailscale serve` (never `funnel`): the phone opens `https://<hub-machine>.<tailnet>.ts.net`, whose Let's Encrypt certificate every Android trusts, and nothing is reachable from the internet.

**Phone** in the panel is one checklist of five steps in the order the person does them (0.25.2). The hub ticks off every step it can detect and highlights the next one:

1. **Connect the hub to Tailscale.** Install Tailscale on the hub machine (Linux: `curl -fsSL https://tailscale.com/install.sh | sh`; macOS: the Tailscale app). On Linux allow your user to change it once: `sudo tailscale set --operator=$USER`. The button opens the Tailscale sign-in; done when the hub is `Running` in the tailnet.
2. **Turn on the phone address** runs `tailscale serve --bg http://127.0.0.1:<port>`. The first time, Tailscale asks to enable HTTPS certificates for the tailnet: the panel opens that page and then retries by itself every few seconds (up to 10 minutes), so no second click is needed.
3. **Put the phone in the same tailnet**: Tailscale from Google Play, signed in with the same account. Done when the hub sees an Android or iOS device online in the tailnet (`tailscale status` peers, shown as `tailscale.phones` in `GET /api/phone/access`); a button continues when the phone is hidden from the hub.
4. **Install the Longhall app** from the hub (QR code to `/downloads/longhall.apk`).
5. **Pair the phone** by QR, then turn on Live alerts in the app's Settings.

A hub that already has its own HTTPS address (`publicUrl`) skips steps 1 to 3.

The phone origin is stored in the hub database (kv `phone.origin`), not in `server.json`, and takes effect at once: its Host is accepted, pairing codes and the APK link use it, and the device cookie is `Secure` on it. `publicUrl` and the panel's own address do not change. **Turn off phone access** removes only the serve handler that points at this hub. Each step is in the audit log (`phone.tailscale.login`, `phone.access.enable`, `phone.access.disable`). Admin routes: `GET /api/phone/access`, `POST /api/phone/access/login|enable|disable`.

## Private access and HTTPS

These stages are for private access only. The existing administrator login is unchanged; this is not a public-internet hardening release.

The phone must reach the hub's configured `publicUrl`. A tunnel bound only to a laptop's localhost does not provide phone access. An administrator must separately approve and arrange private connectivity and trusted HTTPS, for example an existing Tailscale network and HTTPS endpoint. This branch does not install, configure or enable a VPN, DNS, proxy or public listener.

Set `publicUrl` to the reachable origin, for example `https://hub.example.com`, and include its host in `allowedHosts` if a reverse proxy preserves that Host header. Origins mounted under a URL subpath are not supported. Cookie Secure is determined from configured `publicUrl`, not an untrusted forwarding header. The phone should open this same origin. HTTPS is required for installability except on loopback development origins ([browser requirements](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Guides/Making_PWAs_installable)).

The installation wizard's access modes remain:

1. Own domain and HTTPS (Caddy).
2. Cloudflare Tunnel, optionally Access.
3. Tailscale on the hub and client devices.

The first two need passkeys and stronger browser-session policy before public exposure. A Longhall Cloud relay is deferred.

## Notifications

**0.25.0, Android app: live connection.** When **Live alerts** is on, the app runs a foreground service with a silent ongoing notification and keeps one long-poll open to `GET /api/devices/attention` (read scope). The hub answers as soon as something needs the user (a permission request, AskUserQuestion, plan approval, terminal dialog or form of a live session on an online machine) or a new notice exists, otherwise after about 50 s. The app posts one high-priority notification per waiting item after a chosen delay (0, 30 or 120 s, default 30 s, so answering at the computer does not buzz the phone) and removes it when the item is answered anywhere; notices (session finished, order ready for review, failures, limits) go to a quieter channel. Lock-screen text is generic. Android asks once to exempt Longhall from battery optimisation, otherwise Doze cuts the connection. No Firebase or third-party push service is involved; successful long-polls are not written to the audit log. The service starts at boot and after an app update when enabled. It is read-only: it never sends messages or responses.

New notice kind `done` (0.25.0): a Claude Code or Antigravity session that worked at least 30 s finished its turn and waits for the next message; Codex turn ends (before: kind `review`) use it too. ntfy gets `done` only when `notify.ntfy.kinds` lists it.

**Earlier stages.** The PWA displays the existing hub notification list. When the hub already has ntfy configured, use the ntfy client for background alerts. There is no Firebase relay or Web Push subscription. Closing the PWA stops its polling; the ntfy channel remains independent. Android can show native alerts while open and optionally poll in the background with WorkManager. The interval is 15 minutes, with additional delays possible under Android battery and network constraints; it is not a real-time push channel. Background work only reads `/api/notifications`. Urgent alerts still use the existing ntfy client. Native alerts are opt-in, suppress pre-existing notifications on the first poll, deduplicate subsequent updates and use generic lock-screen content. Disconnecting clears the credential and cancels background work. Existing notification tests cover delivery to a local fake ntfy server; these changes do not send alerts to a real topic.

## API contract

Administrator operations require the existing panel cookie or administrator bearer token. Service and device tokens cannot manage device grants.

| Method and route | Request / response |
| --- | --- |
| `POST /api/devices/pairing` | `{ "readonly": false }` → `{ code, expiresAt, scopes, hubUrl, webUrl, appUrl }` |
| `POST /api/devices/exchange` | No prior authentication. `{ code, name, transport: "cookie" }` → `{ device }` plus HttpOnly cookie. Omit `transport` for `{ device, token }` for the native client. |
| `GET /api/devices` | Administrator only: `{ devices, hubUrl }`; never returns token hashes or codes. |
| `POST /api/devices/:id/revoke` | Administrator only, `{}` → `{ ok: true }`; idempotent. |
| `GET /api/devices/me` | Device only: `{ device }`. |
| `POST /api/devices/disconnect` | Device only: `{}` → revoke self and expire cookie. |
| `GET /api/devices/attention?after=&state=&wait=` | Device read scope (0.25.0). Long-poll, `wait` 0-55 s. → `{ cursor, state, items: [{ key, kind, machine, sessionId, session, tool, title, since }], notices: [...], app: { version, versionCode } \| null }`. Answers at once on the first call (no `after`), when a notice id > `after` exists or the waiting set differs from `state`. |
| `GET /api/mobile/install` | No authentication. `{ apkUrl, version, versionCode, sha256, size }` (all null without an APK). |

Device fields: `id`, `name`, `scopes`, `createdAt`, `expiresAt`, `lastUsedAt`, `revokedAt` (timestamps in milliseconds). Authenticated PWA requests include `X-Longhall-Client: device`. Native clients use `Authorization: Bearer <device-token>`, never query parameters. The exchange does not enable cross-origin browser CORS.

The code store exports `PairingCodes.issue(purpose, payload)` and atomic `consume(purpose, code)`, accepting `device` or `host`. Host enrollment can reuse it without letting a device exchange consume a host grant. The caller owns any surrounding transaction when it must atomically create an associated record. The installation wizard uses `server/src/hostpairing.mts` and the CLI-only `server.mjs host-pairing issue|exchange` adapter to consume host grants over authenticated SSH. Code consumption and issuance of a separately scoped MCP service token are atomic. There is no public host-enrollment HTTP route, and device tokens cannot authorize this adapter. See [installation](installation.md).

## Build and local verification

Use Node.js 24. From the checkout root:

```sh
for package in collector agent server web mcp e2e; do
  npm --prefix "$package" ci || exit 1
done
npm --prefix collector run build
npm --prefix agent run build
npm --prefix server run build
npm --prefix web run build
PLAYWRIGHT_BROWSERS_PATH=0 npm --prefix e2e exec -- playwright install chromium
npm --prefix e2e run test:mobile
```

The dedicated E2E runner allocates a loopback port and a temporary SQLite database, starts a synthetic local agent, and launches headless Chromium with fresh contexts. It never loads the live E2E target configuration, reuses a running hub, opens a real browser profile or connects to SSH. Tests cover panel QR, cookie storage, pairing replay, session history, sending, cancellation/confirmation, approvals, answers, read-only access, revocation, reload, service worker and offline recovery; `names.spec.ts` (0.16.30) checks role names on the panel and the phone in both styles of Settings > Display and writes `names-*.png` screenshots. The runner shuts down the hub and removes its temporary state.

Package checks:

```sh
npm --prefix collector test
npm --prefix agent test
npm --prefix server test
npm --prefix mcp test
npm --prefix web test
npm --prefix web run build
node --test roles/builder/hooks/guard.test.mjs
```

For an interactive disposable fixture, choose an unused local port and run `LONGHALL_MOBILE_TEST_PORT=18749 node server/build/server/test/mobile-hub.mjs`. It uses synthetic data only and cleans up on Ctrl-C. Do not use it for real sessions. The normal live E2E suite is separate and is not required for this feature.

## Android architecture (stage 3)

Capacitor 8 preserves the React client and provides the native Android runtime ([official documentation](https://capacitorjs.com/docs/android)). The APK bundles the web assets; it does not load executable UI from the hub. There are no per-installation addresses or credentials in the APK. Minimum Android 11 (API 30); compile/target SDK 36.

`LonghallDevicePlugin` implements a small bridge: state, unlock, pair, scoped request, local forget and notification settings. `HubTransport` exchanges the code and sends authenticated requests natively. The token is never returned to JavaScript, placed in a WebView cookie or written into browser storage. Native requests use a separate allowlist as well as the hub's authoritative scope checks. HTTPS with system-trusted certificates is mandatory; cleartext, user-added certificate authorities and redirects are rejected. A self-signed development certificate is not accepted by the installed APK.

`CredentialStore` encrypts the token and hub origin with an Android Keystore AES-GCM key and stores only ciphertext and IV in app-private preferences. Android backup is disabled. The key does not require authentication for each decryption, because an explicitly enabled notification worker must read it in the background. Foreground access is separately gated by Android `BiometricPrompt`, accepting strong biometrics or the device PIN, pattern or password ([Android authentication documentation](https://developer.android.com/identity/sign-in/biometric-auth)). The app refuses to unlock without a configured device screen lock.

App lock (0.25.3, **Settings > App lock**, kept in app-private preferences): **Never** (default: the app opens without its own unlock and the phone screen lock protects it), **After 5 min** (unlock again after five minutes in the background) or **Every time** (the behaviour before 0.25.3). Every answer and approval is still confirmed in the app. With **Every time**, or when the five minutes have passed: Pausing invalidates foreground requests and unmounts the private UI; results arriving after pause are not returned to it. Screenshots are allowed by default since 0.25.3; **Settings > Block screenshots** blocks screen capture and task snapshots (FLAG_SECURE). An already accepted server action cannot be cancelled by locking. The optional worker is a fixed read-only notification client; it cannot send messages or responses. Device tokens retain their administrator-selected scopes and 30-day expiry. Every approval or answer still requires the UI confirmation. These controls do not claim protection against a compromised Android OS or an authorized debug session.

### Android app 0.25.0: live alerts, self-update, release signing

- `HubLinkService` (foreground service, type `specialUse`) replaces the 15-minute WorkManager poll: long-poll of `/api/devices/attention` (read timeout 65 s), backoff 2-60 s on errors, immediate reconnect on a network change, stop on 401 (the credential is cleared) or when switched off. `BootReceiver` restarts it after boot and after an app update. Channels: `needs-you` (high: one notification per waiting item after the chosen delay, removed when answered), `updates` (notices: finished turns, reviews, failures, limits, new app version), `connection` (silent, ongoing). Tapping a notification opens the session after unlocking; the intent carries a random per-install key, so only the app's own notifications can restore an unlocked view. No wakelock: retries during deep sleep wait for the next network change or app start.
- Self-update: `checkUpdate()` reads `/api/mobile/install`; `installUpdate()` downloads only from the paired hub origin (`/downloads/*.apk`, no token sent), enforces the advertised size (max 200 MB) and SHA-256, checks that the archive is `org.longhall.app` with the advertised, higher versionCode, and hands it to `PackageInstaller` (Android shows its confirmation; the first time it asks to allow installs from Longhall). The service announces each new version once.
- In-app QR scanner (`zxing-android-embedded`, no Google Play Services); the camera permission is requested only when scanning.
- Versions: `versionName` = the Longhall version, `versionCode` = major*1000000 + minor*1000 + patch (0.25.0 = 25000).
- Release build: `npm --prefix mobile run build:release` builds the web UI, syncs Capacitor, runs `assembleRelease` and writes `mobile/dist/longhall.apk` and `mobile/dist/longhall-apk.json` (`version`, `versionCode`, `sha256`, `size`, `minSdk`, `signerSha256`). Signing reads `~/.config/longhall/android/signing.properties` (or `$LONGHALL_ANDROID_SIGNING`: `storeFile`, `storePassword`, `keyAlias`, `keyPassword`) and refuses to build without it. Every release must use the same key, or phones have to uninstall the app (and pair again) before an update. Keep a backup of the keystore outside the machine.
- Distribution: `server/deploy.sh`, the prebuilt release bundle and the installation wizard put both files into the hub's `server/downloads/`; the hub serves them at `/downloads/longhall.apk` (`mobileApkPath` in `server.json` still overrides). Phone > 02 App shows the version and a QR code to the download on the phone origin.

### Build a debug APK

Install Node.js 24, JDK 21, Android SDK platform 36 and Build Tools 36.0.0. Set `JAVA_HOME` to JDK 21 and `ANDROID_HOME` to your SDK directory. From the checkout root:

```sh
npm --prefix web ci
npm --prefix mobile ci
npm --prefix mobile run build:debug
npm --prefix mobile test
npm --prefix mobile run lint
```

Output: `mobile/android/app/build/outputs/apk/debug/app-debug.apk`. Gradle uses the developer's local debug signing key; no signing keys or APKs are committed. This is a debug build, not a signed store release. Updates must use the same signing key, otherwise uninstalling the old build clears pairing and requires a new code.

For instrumented tests, start a disposable emulator (API 30 or later) and explicitly select it:

```sh
ANDROID_SERIAL=emulator-5554 npm --prefix mobile run test:device
```

Use only a test emulator: these tests exercise the actual Keystore, notification permission and scheduling preferences. They use synthetic credentials and an isolated in-process TLS fixture. The fixture's custom trust is injected only by the test; production transport uses platform TLS validation. JVM tests cover route/origin policy, notification deduplication and lifecycle request invalidation. CI builds the APK, runs JVM tests and checks Android lint; emulator tests are run locally.

### Install and pair a phone

1. Copy the debug APK to an Android 11+ phone and open it. Allow installation from the selected file manager/browser when Android asks. Alternatively, with authorized USB debugging, run `adb -s <phone-serial> install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk`.
2. Enable a device screen lock if needed. The phone must already have approved private connectivity to the hub and trust its HTTPS certificate. This project does not install a VPN or change network settings.
3. In the hub panel, open **Phone**, choose interactive or read-only access and generate a fresh code. Scan the QR with the phone camera and choose **Open Android app** on the pairing page. If installing takes longer than five minutes, generate a new code.
4. Unlock Longhall with biometrics or the device screen lock, check the displayed hub address, name the phone and select **Pair this device**. You can also paste a `longhall://pair?url=<hub-origin>&code=<code>` link in the app, or enter the HTTPS origin and raw code separately.
5. Use **Sessions**, **Waiting for you** and **Notifications**. Native alerts and background checks are separate opt-in switches on **Notifications**. Keep ntfy enabled for urgent alerts. Use **Disconnect** in the hub panel to revoke access immediately.

If the old hub becomes unreachable, **Forget this device locally** removes the local credential. It cannot revoke the server record while offline; disconnect that device in the old hub panel when possible.

For optional download from the private hub, copy a reviewed APK to a file readable by the hub and explicitly configure `mobileApkPath` with that absolute path. `GET /api/mobile/install` advertises the download only when configured; `GET`/`HEAD /downloads/longhall.apk` serves that one file without authentication so an unpaired phone can install it. The Phone panel and pairing page then show **Download APK**. This feature does not build, upload or deploy an APK automatically, and no configuration is changed by the build.

### Remaining acceptance and stage 4

A real phone acceptance test still requires an approved reachable private HTTPS hub. Local headless PWA tests and emulator tests do not establish physical-device biometric reliability, manufacturer-specific background delivery or actual private-network connectivity. Test pairing, read-only access, messaging, approvals, lock/reopen, notifications and revocation on the intended phone before relying on it.

Stage 4 may evaluate **UnifiedPush** for timely background notifications without Firebase, plus release signing/update distribution and iOS packaging. Public exposure remains deferred until passkeys and the wider browser authentication policy are ready. No Play Store publication, VPN setup or deployment is part of this branch.

## Notifications with answers (0.25.5)

Each attention item carries `text` (the decision as one question) and `actions` (at most three `{label, path, body}`; `body.confirm` is always true; empty for devices without the `respond` scope). The app posts the item with the session name as the title, the question as the text and one notification action per answer; Android mirrors them to a paired watch. A tap on an action goes to `NotificationActionReceiver` (not exported), which checks the path against `DevicePolicy`, sends it with the stored credential and replaces the notification with the result. Items without actions (forms, questions with more than three options or several questions, text input) open the session. "Finished" notices are shown only when Settings > Finished turns is on.


## One alert per decision (0.25.6)

Each waiting item rings once. When an item leaves the hub's list, the phone keeps its notification for 20 seconds (`AttentionTracker.CANCEL_GRACE_MS`): a machine that reconnects, or a hub that restarts, drops its items for a moment and they come back with the same key. An item that already rang and comes back later is posted again silently. The phone remembers the last 500 alerted keys in its preferences (`alerted`), so this also holds after the app or the service restarts; the list is cleared only when the phone forgets the hub.

## Offline only when the hub stays unreachable (0.25.8)

The app polls the hub every 5 seconds. A failed poll keeps the last data on screen and retries after 2 seconds; the header shows Offline, and the "Hub unreachable" toast appears, only after polls have failed for 12 seconds (`OFFLINE_AFTER_MS` in `web/src/mobile/present.ts`). Coming back to the foreground starts the count again. On Android, `HubTransport` tries a failed GET once more on a fresh connection (a pooled connection dropped while the phone slept); writes are never repeated, and neither is a read that timed out. Reads run on a small pool of their own, so a long transcript does not delay the next poll.

## Messages at any time (0.25.8)

The composer is never blocked by a working session or an open decision (only by Offline, a machine offline, an ended or restarting session). The phone sends text, images and `confirm`; the hub sends it through the session inbox (`InboxService.send`) and picks the mode from the session: Claude Code gets `force` while working (Claude Code's own queue reads it during the turn); a Longhall Antigravity session gets it after the current step on agents with `agy-steer`, otherwise it waits until the turn ends; Codex adds it to the running turn; a session that refuses it (a decision open, earlier messages waiting) gets it from the inbox when it is free, in order and once. The session view lists the waiting messages (`GET .../inbox`, read scope) and offers Withdraw for those the phone sent (`POST /api/inbox/:id/cancel`, message scope, own messages only).
