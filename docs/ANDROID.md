# Android APK (`apps/android`)

MyTownCart Billing ships an Android APK (`com.mytowncart.billing`) built with
**Capacitor 6** (`@capacitor/android`) wrapping the bundled web app
(`apps/web/dist-android`). It is designed for direct APK sideloading today and
Google Play Store `.aab` publishing later.

## How it works

- **Offline from first launch:** `pnpm --filter @mytowncart-billing/web build:android`
  bundles all HTML, JS, CSS, icons, and the `zxing-wasm` barcode scanner into
  `apps/web/dist-android`, which Capacitor copies into the APK's assets. Shop
  data is stored locally in IndexedDB (`PersistedRepository`) and backed up
  encrypted to MyTownCart cloud automatically when online (same format as the
  hosted web app — see [`DECISIONS.md`](../DECISIONS.md) B7-1 through B7-4).
- **Bluetooth Classic thermal printing (58 mm & 80 mm):** A first-party Java
  plugin (`BluetoothPrinterPlugin.java`) connects over Bluetooth Classic SPP
  (RFCOMM, UUID `00001101-0000-1000-8000-00805F9B34FB`) and streams ESC/POS
  bytes produced by `apps/web/src/print/escpos.ts`. Supports POS receipts,
  Day-End Z-Reports, credit payment receipts, and a Settings test page.
- **A4 invoices & PDF fallback:** `PrintBridgePlugin.java` invokes Android's
  native `PrintManager` (`webView.createPrintDocumentAdapter`), used for A4
  invoices, proformas, challans, and as a fallback if no Bluetooth printer is
  configured or reachable.
- **CSV exports:** `FileSharePlugin.java` writes generated CSVs (items, sales,
  GSTR-1, reorder list) to app cache and opens the Android Share/Save sheet via
  `FileProvider` (`apps/web/src/lib/downloadFile.ts`).
- **OAuth 2.1 PKCE sign-in:** `OAuthLoopbackPlugin.java` binds an ephemeral
  `127.0.0.1:<port>/callback` listener, opens `/oauth/authorize/` in a Chrome
  Custom Tab (`@capacitor/browser`), and returns focus to the app via
  `com.mytowncart.billing://oauth-done`. No backend changes are needed because
  MyTownCart already allows `https://localhost` CORS and treats
  `MyTownCart Billing (android)` + loopback `/callback` as a first-party
  billing client.
- **Zero Capacitor dependencies in `apps/web`:** All `@capacitor/*` packages
  live only in `apps/android/package.json`. `apps/web/src/lib/android/bridge.ts`
  talks to `window.Capacitor.Plugins` directly, keeping desktop and hosted web
  builds untouched.

## Prerequisites

- Node ≥ 20 and pnpm
- **JDK 17** (`java -version` → OpenJDK 17; required by Capacitor 6 / Gradle 8)
- **Android SDK** (`ANDROID_HOME` set, e.g. `~/Library/Android/sdk`) with
  `platforms;android-36` and `build-tools;35.0.0` (or `36.0.0`)

## Build commands

All commands run from the `mytowncart-billing/` repo root unless noted:

| Command | Output |
|---|---|
| `pnpm android:sync` | Builds `apps/web/dist-android` and runs `cap sync android` |
| `pnpm android:apk` | Syncs and builds `apps/android/android/app/build/outputs/apk/debug/app-debug.apk` |
| `pnpm --filter @mytowncart-billing/android apk:release` | Builds `app-release.apk` (signed if `MTC_KEYSTORE_*` env vars are set) |
| `pnpm --filter @mytowncart-billing/android aab:release` | Builds `app-release.aab` for Google Play Store |

### Installing the debug APK on a phone

```sh
adb install -r apps/android/android/app/build/outputs/apk/debug/app-debug.apk
```

Or transfer `app-debug.apk` to the phone and open it (allow "Install unknown
apps" for your file manager / browser when prompted).

### Release signing (when ready for public sideload or Play Store)

Keep the release keystore **outside** the git repository (all `*.keystore` and
`*.jks` files are gitignored). Run these in your own terminal, and never write
the password into a file in the repository.

1. Create the key once. `keytool` asks for a password and a few details.

   ```sh
   mkdir -p ~/keys
   keytool -genkeypair -v -keystore ~/keys/mytowncart-billing.keystore \
     -alias mtc-billing -keyalg RSA -keysize 2048 -validity 10000
   ```

2. Add the GitHub secrets used by the release workflow. For the two password
   secrets, paste the same password when asked.

   ```sh
   base64 -i ~/keys/mytowncart-billing.keystore | gh secret set MTC_KEYSTORE_BASE64 -R guna81/mytowncart-billing
   gh secret set MTC_KEYSTORE_PASSWORD -R guna81/mytowncart-billing
   gh secret set MTC_KEY_PASSWORD -R guna81/mytowncart-billing
   gh secret set MTC_KEY_ALIAS -R guna81/mytowncart-billing --body mtc-billing
   ```

3. Back up the key file and password off this computer, for example in a
   password manager. If either is lost, installed apps cannot be updated.

For a signed build on your own computer:

```sh
export MTC_KEYSTORE_PATH="$HOME/keys/mytowncart-billing.keystore"
export MTC_KEY_ALIAS="mtc-billing"
read -rs MTC_KEYSTORE_PASSWORD && export MTC_KEYSTORE_PASSWORD
export MTC_KEY_PASSWORD="$MTC_KEYSTORE_PASSWORD"
pnpm --filter @mytowncart-billing/android apk:release
```

## Setting up a Bluetooth thermal printer (shop owner steps)

1. Turn on the 58 mm or 80 mm Bluetooth thermal printer and pair it in **Android
   Settings → Bluetooth** (default PIN on most printers is `0000` or `1234`).
2. Open **MyTownCart Billing → Settings → Documents → Bluetooth Thermal Printer**.
3. Tap **Refresh list** (approve Bluetooth permission when Android asks), then
   tap **Use printer** next to your thermal printer.
4. Pick **58mm** or **80mm** and tap **Print test page** to verify.
5. From POS, tapping **Save & Print** now prints directly to the Bluetooth
   printer. If the printer is off or out of range, an error bar offers a
   one-tap fallback to Android system print / Save as PDF.

The selected printer is stored device-locally in `localStorage`
(`mtc.android.btPrinter`) so it does not overwrite another device's printer
through cloud backup.
