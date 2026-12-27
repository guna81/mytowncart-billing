# Billing web app PWA support (2026-12-27)

Upgraded the hosted MyTownCart Billing web app (`@mytowncart-billing/web`, `VITE_HOSTED=1`) into a full, installable, offline-ready Progressive Web App while keeping the desktop Tauri build, LAN mode, and dev server unchanged.

## Changes

- **PWA icons & manifest** (`apps/web/public/pwa/`, `apps/web/public/manifest.webmanifest`):
  - Generated `icon-192.png`, `icon-maskable-192.png`, `icon-maskable-512.png`, and `apple-touch-icon-180.png` from `public/brand/logo-mark.svg`.
  - Updated `manifest.webmanifest` with `id`, `lang`, `categories`, `orientation`, `display_override`, `#1d4ed8` theme color, `any` and `maskable` icon entries, and 4 quick-launch `shortcuts` (POS, Bills, Items, Day-End).
- **Build-time precaching & HTML meta tags** (`apps/web/vite.config.ts`, `apps/web/public/sw.js`):
  - Injected iOS/Android standalone meta tags (`mobile-web-app-capable`, `apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`, `apple-mobile-web-app-title`, and `180×180` `apple-touch-icon`) in hosted HTML.
  - Added the `mtc-pwa-sw` Vite plugin (`build:hosted` only) to stamp a deterministic build hash and precache manifest (app shell, JS/CSS bundles, icons, excluding large `.wasm`) into `dist-hosted/sw.js`.
  - Upgraded `public/sw.js` to precache the shell on `install`, use `{ ignoreVary: true }` on cache lookups, prune stale `mtc-billing-shell-*` caches on `activate`, and wait for `{ type: "SKIP_WAITING" }` before activating updates so open billing tabs are never interrupted mid-bill.
- **PWA controller & UI** (`apps/web/src/lib/hosted/pwa.ts`, `apps/web/src/components/hosted/PwaPrompts.tsx`, `apps/web/src/main.tsx`, `apps/web/src/components/Layout.tsx`, `apps/web/src/screens/SettingsScreen.tsx`, `apps/web/src/styles.css`):
  - Captured `beforeinstallprompt` early before React mounts, tracked `appinstalled`, `display-mode: standalone`, iOS Safari, online/offline status, and waiting service workers.
  - Added a dismissible install banner (14-day snooze), sidebar & mobile "More" install triggers, a 2-step iOS Safari "Add to Home Screen" modal, a "Refresh to update" banner, an offline status banner, and a hosted-mode **Settings → System** PWA Install & Updates card.
  - Added `overscroll-behavior-y: none` in standalone display mode to prevent accidental pull-to-refresh wiping an in-progress cart.
- **Translations** (`apps/web/src/i18n/en.ts`, `hi.ts`, `ta.ts`): Added `pwa.*` strings across English, Hindi, and Tamil.
- **Tests** (`apps/web/src/lib/hosted/pwa.test.ts`, `apps/web/e2e-hosted/pwa.spec.ts`): Added Vitest unit tests for the PWA controller and Playwright E2E tests for manifest, icons, service worker registration, offline badge, install banner, and Settings PWA card.

## Follow-ups

- Existing `apps/web/e2e-hosted/hosted.spec.ts` has pre-existing failures because it expects Backup controls directly on `/#/settings` without clicking the Backup tab; those are unrelated to PWA changes and left untouched.
