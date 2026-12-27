# 2026-12-27 — Billing Android APK (Capacitor + Offline + Bluetooth Thermal Printing)

## Summary
Added a Capacitor Android app (`apps/android`, package ID `com.mytowncart.billing`) that bundles the billing web app (`build:android`) for offline-from-first-launch use, direct Bluetooth Classic SPP ESC/POS thermal receipt printing (58mm/80mm), native Android A4 printing, native CSV sharing, camera permissions, and zero-backend-change loopback OAuth 2.1 sign-in.

## Changes Made

### Android Workspace & Native Plugins (`apps/android/`)
- Added `apps/android/package.json` (`@mytowncart-billing/android`) with Capacitor 6 (`@capacitor/core`, `@capacitor/android`, `@capacitor/browser`, `@capacitor/app`, `@capacitor/cli`) and scripts `web:build`, `sync`, `apk:debug`, `apk:release`, and `aab:release`.
- Added `apps/android/capacitor.config.ts` pointing at `../web/dist-android` with `androidScheme: "https"`, `hostname: "localhost"`.
- Scaffolded `apps/android/android/` with adaptive launcher icons generated from `apps/web/public/pwa/icon-maskable-512.png`, brand background `#1D4ED8`, `compileSdkVersion = 36`, `targetSdkVersion = 35`, `versionName = "0.1.11"`, `versionCode = 11`, optional env-var release signing (`MTC_KEYSTORE_*`), and permissions for Camera, Network, and Bluetooth Classic (Android <=11 and Android 12+).
- Added four first-party Java Capacitor plugins in `apps/android/android/app/src/main/java/com/mytowncart/billing/plugins/` registered in `MainActivity.java`:
  - `BluetoothPrinterPlugin.java` — paired device listing, runtime Android 12+ Bluetooth permission handling, and RFCOMM SPP streaming (with automatic insecure RFCOMM fallback for budget printers).
  - `PrintBridgePlugin.java` — bridges A4 invoices and fallback printing to Android `PrintManager`.
  - `OAuthLoopbackPlugin.java` — ephemeral `127.0.0.1:<port>/callback` HTTP listener for RFC 8252 Custom Tab OAuth returning to `com.mytowncart.billing://oauth-done`.
  - `FileSharePlugin.java` — writes generated CSVs to app cache and opens the Android Share/Save sheet via `FileProvider`.

### Web App Android Mode, ESC/POS Engine & Bridges (`apps/web/`)
- Updated `apps/web/vite.config.ts` and `apps/web/package.json` with `--mode android` / `build:android` (`outDir: dist-android`, `VITE_HOSTED=1`, `VITE_ANDROID_APP=1`, relative base `./`, skipping web PWA SW/manifest stamping).
- Updated `apps/web/src/lib/hosted/mode.ts` (`isAndroidApp()`, `hostedClientName()`) and `apps/web/src/lib/hosted/pwa.ts` (skips SW/install prompts on Android while preserving online/offline status tracking).
- Added `apps/web/src/lib/android/bridge.ts` (zero-dependency typed `window.Capacitor.Plugins` bridge) and `apps/web/src/lib/android/printerPrefs.ts` (device-local `localStorage` printer preference).
- Added `apps/web/src/print/escpos.ts` — pure TypeScript ESC/POS encoder (58mm 32-col / 80mm 48-col, ASCII-safe `Rs.` formatting) supporting POS receipts, Day-End Z-Reports, payment receipts, and test pages.
- Updated `apps/web/src/print/PrintView.tsx` to route Android thermal jobs to the configured Bluetooth printer (with an error banner + fallback button to Android Print/PDF) and A4/other jobs to `PrintBridge`.
- Added `apps/web/src/components/android/BluetoothPrinterCard.tsx` and rendered it in `SettingsScreen.tsx` (Documents tab on Android), plus `android.printer.*` i18n keys in `en.ts`, `hi.ts`, and `ta.ts`.
- Updated `apps/web/src/lib/hosted/oauth.ts` and `HostedGate.tsx` to run loopback + Chrome Custom Tab OAuth on Android (`MyTownCart Billing (android)`).
- Added `apps/web/src/lib/downloadFile.ts` and wired `ItemsScreen.tsx`, `ReportsScreen.tsx`, and `StockAuditScreen.tsx` to use it so CSV exports open the Android Share/Save sheet.
- Added root scripts `android:sync` and `android:apk` in `package.json`, and updated `.gitignore` and `eslint.config.js`.

### Tests & Verification
- Added `apps/web/src/print/escpos.test.ts` (5 unit tests) and `apps/web/src/lib/android/bridge.test.ts` (3 unit tests).
- Verified `pnpm --filter @mytowncart-billing/web test` (40 files, 328 tests passed), `pnpm typecheck` (0 errors), `pnpm lint` (0 errors), `build`, `build:hosted`, `build:android`, and `pnpm android:apk` → `apps/android/android/app/build/outputs/apk/debug/app-debug.apk` (4.5 MB).

### Release Pipeline & Download Page
- Updated `.github/workflows/release.yml` to verify `apps/android/android/app/build.gradle` `versionName`, run a `build-android` job on every `v*` production release (signing with `MTC_KEYSTORE_*` secrets when set, otherwise building the debug-signed sideloadable APK), and wait for both `build-installers` and `build-android` before publishing.
- Updated `tooling/release-downloads.py` to package and checksum `MyTownCart-Billing-vX.Y.Z-android.apk`, `MyTownCart-Billing-android.apk`, and `checksums-android.txt`.
- Updated `tooling/bump-version.py` to keep `apps/android/android/app/build.gradle` (`versionCode` and `versionName`) in sync with semver bumps.
- Updated `site/download/index.html`, `README.md`, and `docs/RELEASING.md` with the Android APK download button, automatic Android OS detection/highlighting, Android install & Bluetooth thermal printer setup steps, and iPhone/iPad PWA notes.

## Follow-ups
- Test `app-debug.apk` on a physical Android phone with a paired 58mm/80mm Bluetooth thermal printer, airplane-mode first boot, OAuth sign-in, camera barcode scanning, and CSV export.
- Generate a release signing keystore (stored outside git) and set `MTC_KEYSTORE_PATH`, `MTC_KEYSTORE_PASSWORD`, `MTC_KEY_ALIAS`, `MTC_KEY_PASSWORD` when ready to build signed release APKs (`pnpm --filter @mytowncart-billing/android apk:release`) or Play Store AABs (`aab:release`).
