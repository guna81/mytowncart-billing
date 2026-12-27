# DECISIONS

Decisions taken in this repo, including every deviation from the hand-off
spec (`my-town-cart/roadmap/billing-integration.md`, referenced as "roadmap
§x"). Programme-level decisions (D1–D12, O1–O6) live in roadmap §2 and are
not repeated here.

## B0-1 — SQLite via `rusqlite` commands, not `tauri-plugin-sql`
**Date:** 2026-11-04 · **Deviates from:** roadmap §8.1 ("SQLite plugin")

The migrations runner must copy the DB file to
`backups-local/pre-migration-*.db` *before* migrating (§8.2) and must be
forward-only with a tested downgrade refusal. That control lives naturally
in Rust behind Tauri commands (`db_status`, `db_hello`, …) using `rusqlite`
(bundled SQLite, so no system dependency on Windows). `tauri-plugin-sql`
runs its own migration list without a pre-migration hook and exposes SQL to
the webview, which we do not want. If a future package needs JS-side SQL we
can add the plugin then; all data access for now goes through typed commands.

## B0-2 — Pre-migration backup naming and new-DB behaviour
**Date:** 2026-11-04 · **Deviates from:** roadmap §8.2 ("copies the DB file
to `backups-local/pre-migration-<ver>.db`")

Files are named `pre-migration-v<from_version>-<unix_ts>.db` so successive
upgrades never overwrite an earlier copy (the spec's literal name would
clobber the previous backup on every second migration). No copy is made for
a brand-new/empty database — there is nothing to lose. Copies are never
deleted automatically yet; B3's backup work adds retention.

## B0-3 — Tailwind / react-router / Zustand deferred to B1
**Date:** 2026-11-04 · **Deviates from:** roadmap §8.1 (apps/web stack)

B0 ships a single "hello" screen; adding Tailwind, a router and a store for
one screen would be unused dependency weight. They land together with the
first real screens in B1. Plain CSS keeps the hello UI dependency-free.

## B0-4 — Playwright deferred to B1
**Date:** 2026-11-04 · **Deviates from:** roadmap §8.1 (test stack)

There are no UI flows to drive yet. The OS-level proof in B0 is the CI
build + the launch smoke test (`tooling/scripts/smoke-app.sh`). Playwright
arrives with the first real flow (POS) in B1.

## B0-5 — Keychain covered by the hello UI, not by headless unit tests
**Date:** 2026-11-04

A real credential-store round trip needs a desktop session (and on macOS CI
can block on a Keychain prompt), so `cargo test` covers only key validation.
The runtime path is proven manually via the B0 hello screen (and, on Windows,
in the CI build job where Credential Manager is available to the runner).

## B0-6 — Unsigned builds + checksums, per D12
**Date:** 2026-11-04 · **Implements:** roadmap §2.3

No code-signing certificates (O3/O5 are owner tasks). Release builds are
unsigned; the release workflow attaches SHA-256 checksums for every
installer and builds only in public CI so users can verify what they run.
The README documents the Windows SmartScreen and macOS Gatekeeper steps.

## B3-1 — Backup envelope format (`.mtcb`) and key wrapping
**Date:** 2026-11-05 · **Implements:** roadmap §8.3, D9

One file: magic `MTCB1`, a u32-BE header length, the JSON header, then
AES-256-GCM ciphertext. The header (version, per-backup salt + nonce, cipher,
KDF, schema/app version, UTC timestamp) is the GCM *associated data*, so
tampering with any bound field fails decryption. The key is HKDF-SHA-256 over
a 160-bit recovery key (salt per backup, fixed `info`), shown as 8 × 4 base32
groups. The recovery key is wrapped with a non-extractable AES-GCM key derived
by PBKDF2 and stored in the OS credential store under
`backup.recovery-key`; it is never written to SQLite or localStorage and never
logged (diagnostics redact the grouped form). The desktop shell snapshots via
`VACUUM INTO`, gzips, writes atomically, and warns when the folder is on the
same drive as the database; restore always copies the current DB to
`backups-local/pre-restore-<ts>.db` first.

## B5-1 — Outbox entries, merge-per-run, fresh idempotency keys
**Date:** 2026-11-05 · **Implements:** roadmap §8.6, BR5

The ledger writes one outbox row per remote-linked movement
(`bill:<bill_id>:<movement_id>`, `adj:<id>`). Fractional (by-weight) deltas are
kept local — truncating them would push a sale the shop did not make. Each sync
run merges pending rows per item into one net delta and sends it under a new
key (`itm_<id>:merge:<ts>:<rand>`), so intermediate clamped values never reach
the marketplace; the server's clamp result is applied locally before catalog
hashes are compared. Failed batches back off 30 s × 2ⁿ (cap 30 min). The stock
pull cursor advances in the same transaction as the applied moves.

## B4-1 — Diagnostics are opt-in, local-only and redacted
**Date:** 2026-11-05 · **Implements:** roadmap §8.9, D12

The pilot toggle (`pilot.diagnostics` app setting) starts an in-memory ring
buffer of screen/render events; nothing is transmitted. The report copies
environment details and the buffer after redacting recovery keys and
token-like strings. Cloud telemetry stays out of scope (zero-spend).

## B4-2 — Auto-update configured but disabled until signing keys exist
**Date:** 2026-11-05 · **Implements:** roadmap §2.3

`createUpdaterArtifacts` is pinned to `false`: signing updater artifacts needs a
key the owner generates and stores, which is an O-series owner task. The
release workflow keeps publishing unsigned installers + SHA-256 checksums, and
the Settings screen tells users to download the new build manually.

## B4-3 — "Update available" button via GitHub Releases check (notify only)
**Date:** 2026-11-06 · **Builds on:** B4-2

Until updater signing keys exist (B4-2), the desktop app tells the user when a
newer release is published instead of installing it. On launch (at most once
per 24 h) and on a manual "Check for updates" click, the app reads
`https://api.github.com/repos/guna81/mytowncart-billing/releases/latest`,
compares `tag_name` with `APP_VERSION` (semver), and shows an
**Update available (vX.Y.Z)** button. Clicking it opens that release page in
the system browser; the user downloads and installs manually exactly as today
(unsigned installers + SHA-256 checksums, D12).

- **No new secrets, keys, or backend.** `/releases/latest` ignores drafts and
  prereleases, so "published the draft" in `docs/RELEASING.md` step 6 is the
  release signal. `release.yml` is unchanged.
- **Network is best-effort.** Offline, rate-limited (60 req/h unauthenticated),
  or malformed responses fail silently; billing never depends on the check.
  Nothing is sent beyond a plain GET (no telemetry, per the diagnostics rule).
- **Needs:** `https://api.github.com` added to the CSP `connect-src`, and a way
  to open the URL in the system browser (`tauri-plugin-opener`, scoped to
  `https://github.com/guna81/mytowncart-billing/releases/*`), since
  `window.open` inside the webview is not a reliable external-browser launch.
- **Version sources must stay in sync** (`tauri.conf.json`, `Cargo.toml`,
  `APP_VERSION`, the git tag) — already required by `docs/RELEASING.md`; a
  mismatch would show a false "update available".
- **Upgrade path:** the real one-click updater (Tauri updater plugin + signed
  `latest.json`) can replace the click action later; the check, banner and
  button UI stay.

## B6-1 — Roles are enforced in Rust; PINs are hashed
**Date:** 2026-11-08

Two roles, `cashier` < `owner`. `auth.rs` holds the policy (`required_role`),
login sessions (random 192-bit tokens, in memory, 12 h) and a throttle (8 wrong
PINs → 30 s lockout). Owner-only commands: void bills, stock adjustments and
audits, credit notes, purchases, suppliers (write/delete), item create/edit/
import, customer delete, shop profile, users, audit log. Everything else needs
a cashier login. Desktop commands take a `session` argument; the LAN server
reads `X-MTC-Session`. Until some active user has a PIN the shop is in setup
mode and nothing is gated.

PINs live in `user_pins` as `h1$salt$iterated-SHA-256` (migration 0009); the old
`users.pin` is blanked at start-up after hashing. `query_rows` refuses
`user_pins`. PINs are 4–6 digits; the first user must be an owner, and the last
active owner cannot be demoted or deactivated. The UI hides owner-only screens
and buttons, but only mirrors this policy.

`set_app_setting` is gated by key: `lan.*`, `shop.logo` and `pilot.diagnostics`
need the owner; other keys (backup/sync status, caches) are written by background
jobs, even while the terminal is locked, so they are open. `/api/photos` needs the access key like every other
LAN data request, and no response carries CORS headers.

Reports and the Dashboard read `get_bills_report_data`, which is owner-only, so
cashiers no longer see revenue or profit. The day-end count uses its own
command (`get_day_end_expected_cash`) and stays open, so a cashier can still
close the till. Other lists a cashier needs to sell (items, customers, bills)
are readable. The sync/backup commands are not reachable from the LAN server.
A forgotten owner
PIN is reset offline by clearing `user_pins` (see PILOT.md).

## B0-7 — Windows signing via SignPath Foundation (application declined)
**Date:** 2026-11-24 · **Builds on:** B0-6

Unsigned installers stop non-technical shop owners at the SmartScreen prompt, and
a commercial certificate is out of budget. The project is Apache-2.0 and built in
GitHub Actions, so it applied to the free SignPath Foundation programme.

- **Applied:** 2026-11-24, as an individual maintainer.
- **Outcome:** declined the same day. SignPath looks for external signals
  (stars, forks, contributors, articles, discussions, backing) and the project
  does not have them yet. They invite a reapplication once it has broader
  recognition, or a paid SignPath subscription. Releases stay unsigned. Next
  options are in [docs/plans/signpath-setup.md](docs/plans/signpath-setup.md).
- **Evidence given:** real figures only. The repo is three weeks old, with 7
  releases, about 120 downloads, no stars and one maintainer. A rejection for
  being too new is a realistic outcome.
- **Download URL given:** the GitHub Releases page, which does not mention
  SignPath, although the form asks that it should. If asked, add a code-signing
  note to the site and README.
- **Code in the repo:** `release.yml` has Windows signing steps that stay off
  until the repository variable `SIGNPATH_ORGANIZATION_ID` is set. The public
  policy page is [docs/CODE_SIGNING_POLICY.md](docs/CODE_SIGNING_POLICY.md).
  Setup and the fallback plan are in
  [docs/plans/signpath-setup.md](docs/plans/signpath-setup.md).
- **Until approval:** keep saying "unsigned" in the README, site, release notes
  and `RELEASING.md`. Change them only after a signed release candidate is
  verified.
- **Fallbacks:** the Certum open-source certificate (check the live price), or
  reapply to SignPath once usage grows. macOS notarization stays out of scope
  (needs the paid Apple Developer Program).

## B7-1 — Hosted web app: in-memory adapter persisted to IndexedDB
**Date:** 2026-11-26 · **Implements:** roadmap D2 (un-deferred) and D13

The hosted build (`VITE_HOSTED=1`, `build:hosted`) reuses `MemoryRepository`
instead of a new IndexedDB adapter. `exportState()`/`importState()` capture
every data field, and a Proxy writes the whole state to IndexedDB after each
mutating call; the call resolves only after that write commits. This keeps one
implementation of the repository semantics (already exercised by Vitest and
Playwright) at the cost of rewriting the full state per change, which is fine
for a small shop. Desktop, LAN and the dev server are unchanged.

## B7-2 — Hosted web app: one tab, mandatory sign-in, owner lock
**Date:** 2026-11-26

- A Web Lock allows one open tab per browser; a second tab would hold its own
  copy in memory and overwrite the first one's writes.
- Sign-in uses the existing device-code flow and must grant `backups:write`.
  The token and recovery key are sealed with a non-extractable AES-GCM key in
  IndexedDB (never localStorage, state, backups or logs).
- The browser records which seller's data it holds. Signing in as a different
  seller while data is present is refused, so one shop's bills are never
  backed up into another seller's account.
- Sync runs in the hosted app too (`syncAvailable()`), coordinated by the
  single-tab lock rather than the desktop's Rust coordinator.

## B7-3 — Hosted cloud backup format and schedule
**Date:** 2026-11-26

Plaintext is `gzip("MTWS1" + JSON state)`; the envelope is the existing
`MTCB1` AES-256-GCM/HKDF format with the same recovery key scheme (D5).
`crypto_params.format = "web-state-v1"` marks these backups; desktop backups
(`MTBD1` SQLite bundle) and web backups cannot be restored into each other.
Schedule: about a minute after the first change, then at most every
30 minutes while changes are pending (the server allows 48 per day), right
after a day-end closure, and when the browser comes back online. A
"pending" flag survives reloads. The server keeps the newest 10 plus the
newest per day for 14 days.

## B7-4 — MyTownCart keeps the hosted web app's backup key by default
**Date:** 2026-11-26 (revises D13's "restore = recovery key")

The mandatory recovery-key screen was onboarding friction, and a lost key
meant lost bills, which defeats D13's purpose ("we can't let the user lose the
data"). Now each shop's backup key is generated in the browser and also stored
on the server (`backups/key/`), sealed with AES-256-GCM under
`BACKUP_KEY_ENCRYPTION_KEY` with the seller id as associated data. Sign-in on
an empty browser restores the newest backup automatically.

- **Trade-off accepted:** MyTownCart (or anyone holding both the database row
  and the master key, e.g. a full server compromise) can open managed backups.
  The master key must be kept off the server too: losing it makes every
  managed shop's backups unreadable.
- **Private mode (opt-in, Settings):** the server copy is wiped, a new key the
  server never saw is shown and must be confirmed (typed, paste blocked), and
  new backups use it. Older backups made with the managed key age out under
  normal retention.
- **Conflicts:** the server stores a key only once unless `replace` is sent,
  so two devices never overwrite each other; the loser adopts the server's
  key before its first upload. Offline, the browser makes a local key and
  hands it over before the next backup; billing never waits.
- Desktop is unchanged (local-folder backups, recovery key in the OS keychain).

## B7-5 — Hosted web app as an installable, offline-ready PWA
**Date:** 2026-12-27 · **Builds on:** B7-1

The hosted web build (`VITE_HOSTED=1`, `build:hosted`) is a full Progressive
Web App with zero new runtime dependencies:

- **Manifest & icons:** `apps/web/public/manifest.webmanifest` defines
  `id: "./"`, `any` and `maskable` icons (`apps/web/public/pwa/`), `apple-touch-icon`,
  and 4 hash-routed shortcuts (`./#/`, `./#/bills`, `./#/items`, `./#/day-end`).
- **Build-time precache SW:** `vite.config.ts` (`hostedPwaSwPlugin`) stamps a
  content-hashed cache version and precache URL list (shell + JS/CSS bundles +
  manifest + icons; large `.wasm` stays on-demand) into `dist-hosted/sw.js`.
  `cache.match` uses `{ ignoreVary: true }` so `crossorigin` module/CSS
  requests hit precached entries offline. Navigation handling stays strictly
  scoped to `""` and `"index.html"` so GitHub Pages `/download/` and `/app/`
  are never intercepted.
- **Controlled updates:** `sw.js` does not auto-`skipWaiting()` on install,
  avoiding mid-checkout reloads. `apps/web/src/lib/hosted/pwa.ts` surfaces an
  update banner (`PwaShellBanners`) that sends `{ type: "SKIP_WAITING" }` only
  when the user clicks refresh, plus install prompts (Chrome/Edge + iOS Safari
  instructions) and an offline status pill. Desktop and LAN builds never call
  `initPwa()`.

## B8-1 — Android APK via Capacitor (`apps/android`) with first-party Java plugins
**Date:** 2026-12-27 · **Builds on:** B7-1, B7-5

To deliver an installable Android APK with **offline-from-first-launch**
bundled assets and **direct Bluetooth Classic SPP ESC/POS thermal printing**
(58 mm / 80 mm) without blocking on Play Store publishing or refactoring the
desktop-coupled Rust crates (`keyring`, `tauri-plugin-dialog`, `tiny_http` LAN
server, OpenSSL `reqwest`) in `apps/desktop/src-tauri`, Android is packaged as
a separate Capacitor 6 workspace (`apps/android`, `com.mytowncart.billing`):

- **Zero Capacitor deps in `apps/web`:** All `@capacitor/*` packages live only
  in `apps/android/package.json`. `apps/web` uses `--mode android`
  (`build:android` → `dist-android`, setting `VITE_HOSTED=1` +
  `VITE_ANDROID_APP=1`) and talks to `window.Capacitor.Plugins` through
  `apps/web/src/lib/android/bridge.ts`. Desktop and hosted web builds are
  unaffected.
- **First-party Java plugins:** `BluetoothPrinterPlugin` (Classic SPP RFCOMM
  with insecure fallback), `PrintBridgePlugin` (Android `PrintManager` for A4 /
  PDF), `OAuthLoopbackPlugin` (RFC 8252 `127.0.0.1:<port>/callback` + Chrome
  Custom Tabs returning to `com.mytowncart.billing://oauth-done`), and
  `FileSharePlugin` (`FileProvider` + Android Share sheet for CSV exports).
- **Zero backend changes:** Capacitor serves bundled assets from
  `https://localhost` (already allowed by `CORS_ALLOWED_ORIGIN_REGEXES`) and
  registers `"MyTownCart Billing (android)"` with a loopback `/callback`
  redirect URI (already accepted by `is_first_party_billing`).
- **Upgrade path:** Using `com.mytowncart.billing` and encrypted cloud backups
  means a future native-SQLite or Play Store `.aab` build can upgrade existing
  installs cleanly with automatic data restore.

