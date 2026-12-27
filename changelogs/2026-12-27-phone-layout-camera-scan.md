# Phone layout and camera barcode scanning (2026-12-27)

Below 768px the web app now has a phone layout with camera scanning. The desktop app is unchanged.

## Changes

- **Navigation** (`Layout.tsx`, `MobileNav.tsx`): sidebar replaced by bottom tabs (Billing, Bills, Items, Customers, More).
- **Billing** (`PosScreen.tsx`): cart lines as cards, pinned total/Pay bar, full-screen payment panel, unfinished bill kept across tabs.
- **Scanning** (`BarcodeScanner.tsx`, `ScanButton.tsx`, `lib/scanner.ts`, `lib/scanGate.ts`): continuous on billing with beep, torch and "Add this item"; single scan on the item list and item form.
- **Shared:** 16px inputs and bottom-sheet dialogs on phones, `viewport-fit=cover`, decoder cached ahead on hosted phones.
- **Dependencies:** `barcode-detector`, `zxing-wasm` (decoder bundled, no CDN).
- **Tests:** `e2e/mobile.spec.ts` (fake camera), `lib/scanGate.test.ts`.

## Fixes after first phone trial (LAN server)

- Bottom tabs sat below the browser toolbar (`h-screen` overrode `h-dvh`); the shell is now fixed to the viewport.
- No camera button over plain `http://`: falls back to reading a photo of the barcode.
- Settings tabs no longer wrap; added a top bar with back arrow and screen title on non-tab screens.
- LAN server serves `.wasm` as `application/wasm`.

## LAN server password

- A password replaces the per-start URL key entirely (`lan_access.rs`, `server.rs`, `LanServerPanel.tsx`, `LanGate.tsx`, setup wizard). Every browser asks once. The server does not start without one, so shops with autostart must set it once.

## Follow-ups and known issues

- Not yet tried on a real iPhone or Android phone; offline scanning not tested.
- Other tables (reports, stock, bills, items) still scroll sideways.
- The unfinished bill is lost if the page reloads.
- Failing both with and without this change: `pos-billing`, `stock-audit`, `ui-open-issues` (Add Item) e2e tests, and five hosted e2e tests.
