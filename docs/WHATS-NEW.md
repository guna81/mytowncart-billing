# Recent improvements

Reviewed against the working source on November 6, 2026.

## Release status

The latest published installer is [v0.1.15](https://github.com/guna81/mytowncart-billing/releases/tag/v0.1.15).

### New in v0.1.15

- **Hosted & Android cloud backup reliability:** automatically back up pending changes on app launch and when returning to the app, move the overdue backup notice above the mobile bottom navigation bar, and add **Back up now** and dismiss buttons.
- **macOS release downloads:** fixed installer asset packaging so macOS downloads always match their target architecture.

### New in v0.1.14

- **Account page & Data & app tab:** the MyTownCart page is now **Account** (holding sign out and the cloud storage bar), and *Backup & data* and *App & system* are combined into one **Data & app** Settings tab.
- **Recovery key verification & PIN reset flow:** added recovery key verification (`VerifyRecoveryKeyBox`), printable/saveable recovery sheet, and a PIN reset flow for locked accounts across desktop and hosted web/Android.
- **Barcode scanning & mobile UI polish:** prefer native `BarcodeDetector` with canvas fallback for faster camera scanning, plus mobile navigation and layout polish.
- **Versioned download filenames:** download page serves versioned installer filenames with revalidation headers so browsers never serve stale cached installers.

### New in v0.1.13

- **Android edge-to-edge & status bar polish:** fixed Android 15+ system bar, display cutout, gesture bar, and keyboard insets in `MainActivity.java` and light status/navigation bar styling so the app never overlaps system chrome.
- **Download & demo mode improvements:** made `billing.mytowncart.com/download/` canonical, added in-app download buttons, improved demo mode login and PIN hints, and added safe-area padding on the sign-in screen.

### New in v0.1.12

- **Android app:** offline billing on phones and tablets, with Bluetooth thermal printing.
- **Phones and browsers:** new phone layout, camera barcode scanning, and the web app can be installed.
- **Updates from our website:** the app now checks billing.mytowncart.com for new versions, and installers download from there. Please update within 14 days of this release to keep getting update notices.
- **Cloud backup quota & Plan bridge:** added a live cloud backup storage progress bar, snapshot count, and Free vs Plus retention callout to both hosted and desktop cloud backup panels (`CloudBackupQuotaCard`), a dedicated **Plan & Billing** card on the MyTownCart screen linking to `mytowncart.com/seller/billing`, and a clickable `Free` / `Plus` badge in the sidebar.

### New in v0.1.11

- **Configurable documents & templates:** added customizable document settings with selectable templates, layout previews, signature and seal support, and restored the **Classic** A4 invoice/proforma template alongside **Modern** and **GST grid**, plus standardized printed dates and improved compact receipt wrapping.
- **B2B GST invoice details & custom display units:** added buyer GSTIN/B2B invoice fields, custom display units, and financial-year (FY) invoice numbering suffixes.
- **Tabbed Settings screen:** organized Settings into four focused tabs (**Shop**, **Documents & printing**, **Backup & data**, and **App & system**) with URL tab syncing.
- **Clean print and export filenames:** set descriptive, filesystem-safe filenames automatically when printing/saving PDFs and exporting CSVs (invoices, receipts, proformas, challans, credit notes, Z-reports, barcode labels, items, and reorder lists).
- **MyTownCart Plus & item save polish:** added MyTownCart Plus subscription status and cloud backup limit indicators, and simplified item form buttons to **Save** and **Save & Publish**.

### New in v0.1.10

- **Photo sync reliability:** added a 30-second timeout on product photo downloads so a stalled request cannot freeze background sync, cleared the desktop sync lock automatically when the window reloads, and saved photo sync progress after each item instead of only at the end of a full sync.
- **Desktop auto-backup & opt-in cloud backup:** added periodic (hourly, startup, focus, and reconnect) and day-end automatic local backups on desktop, plus optional zero-knowledge encrypted cloud backups (`desktop-mtbd-v2`) with restore support from MyTownCart cloud or a local file.
- **Hosted web backup safeguards:** requested persistent browser storage on startup and added last-backup size reporting with warnings when approaching (40 MB) or exceeding (50 MB) the snapshot limit.

### New in v0.1.9

- **Desktop item photo sync fix:** allow the desktop app's Content Security Policy (`connect-src`) to fetch product photos from `https://media.mytowncart.com`, fixing missing item images after signing in with MyTownCart and shared catalog photo imports.

### New in v0.1.8

- **Two save buttons:** the item form has "Save in Billing" and "Save in Billing & MyTownCart", for new and existing items. Items already on MyTownCart can now be edited in Billing; the second button sends the changes, including photos, to the listing.
- **Choose a MyTownCart category while publishing:** publishing an item whose category isn't mapped opens a category popup on the Items screen.
- **Deleted listings go back to Billing-only:** when a listing is deleted on MyTownCart, the next sync unlinks the item and shows it as Local, so it can be published again with its photos.
- **Reset all data (desktop, owner only):** a Settings option that wipes this computer's shop data and restarts, after offering a verified full backup.
- **Sign-in and sync fixes:** Billing refuses to connect a different shop than the one it is set up for, editing a user signs out that user's sessions, network errors no longer look like "no backup" on the web app, and stock sync pauses on network or server errors and retries later instead of pushing the rest.

### New in v0.1.7

- **Automatic pull from MyTownCart:** item changes are pulled every 5 minutes, when the window regains focus and when the connection returns. Imported items keep their barcode and MRP.
- **Manual publishing:** items go to MyTownCart only when you press Publish, and arrive as hidden listings for you to review. Photo uploads during sync never make a listing visible.
- **Desktop sign-in through MyTownCart:** sign in with your MyTownCart account in the browser. Billing stays tied to the first shop it signs in to; the sidebar prompts you when the session expires.
- **Sales across devices:** stock sold on one Billing device reaches your other connected devices without being counted twice.
- **Simpler MyTownCart screen:** the separate sync panels are replaced by one MyTownCart screen. Signing out of the web app keeps your local data.

### New in v0.1.6

- **Shared catalog lookup:** search MyTownCart's shared catalog by name or barcode (with search-as-you-type) from Add Item to prefill product details and download approved local snapshots.
- **Item archiving:** archive and restore items (Owner role) with active/archived/all filtering on the Items screen.
- **FMCG pack presets & specifications:** added weight and volume variant presets alongside clothing and shoe sizes, and aligned specifications vs. variants in the item form.
- **Stock sync cleanup:** removed legacy v1 upgrade scaffolding to enforce stock protocol v2 cleanly.
- **macOS desktop polish:** Title Case app bundle and Keychain service naming (`MyTownCart Billing`) with automatic migration from legacy credentials.

### New in v0.1.5

- **Stock sync with MyTownCart (protocol v2):** a durable outbox, stock snapshots,
  reconciliation and a committed-feed pull, plus an audited recovery flow for
  sync sources that could not be delivered.
- **MyTownCart page:** inline category picker, a Ready-to-pull list with Pull,
  category mapping on Overview, Sync now in Settings, and choices for what to
  sync (prices, names and new products can be pulled automatically).
- **Item variants:** multi-variant items.
- **Fixes:** stock setup only bootstraps items linked to the marketplace; setup
  errors show on the Settings tab; the LAN web app shows the PIN screen before
  loading shop data; confirmation dialogs work under the desktop shell; a
  database migration repairs hand-repaired older databases.

### New in v0.1.4

- **Master backup path and folder controls:** Automatic default path provisioning (`Documents/MyTownCart Backups`), native folder browsing dialog, Open Folder button to inspect backup archives in system file manager, and automatic folder persistence.
- **Customer creation from billing:** Direct customer addition from the POS counter billing screen with phone number validation.
- **Update available notifications:** Clearer update checks and release notice controls in Settings.
- **Website improvements:** Improved layout and responsive presentation for billing documentation and downloads.

### New in v0.1.3

- **Categories:** a Categories screen to manage item categories, with a
  category picker on the item form.
- **Item details and photos:** richer item details and multiple product
  images per item, with a main image.
- **MyTownCart publishing:** items and categories can be published to the
  MyTownCart marketplace, including over the local network, with automatic
  catalog sync.

The list below describes current source functionality. A new release
must build the intended committed source; updating docs or GitHub Pages does
not rebuild desktop installers.

## Current source workflows

- **Counter billing:** search suggestions, line and bill discounts, round-off,
  split payments, credit sales, held bills, and receipt/invoice printing.
- **Customer accounts:** GSTIN and address, outstanding credit, received
  payments, and displayed loyalty balances. Voiding a bill gives back redeemed
  loyalty points and removes the ones it earned.
- **Returns:** create credit notes from saved bills and retain the original
  sale for history.
- **Purchasing:** supplier records, purchase invoices and received stock,
  item cost prices, and profit reporting.
- **Shop operations:** dashboard, stock audit, barcode labels, user/PIN records,
  and day-end cash counting with expected-versus-counted variance and Z-report.
- **Reports:** date-range sales, item and payment summaries, profit, sales
  trend/payment charts, and B2B/B2CS/CDNR/HSN GSTR-1 CSV datasets for review.
- **Users and security:** PIN login with owner and cashier roles enforced in the
  app core, hashed PINs, an audit log of sensitive actions, and an access key for
  the LAN browser. Credit notes are limited to what was sold, customer balances
  include credit notes, and loyalty points are saved with the bill. Reports and
  the Dashboard are owner-only; cashiers can still close the day.
- **Billing accuracy:** bill discounts lower the total by exactly the discount on
  mixed-GST carts, saved cash is the cash kept (change removed, older bills are
  corrected on upgrade), day-end counts only real cash refunds, and voiding a
  bill reverses its loyalty points.
- **Releases:** pushing a version tag builds, publishes and refreshes the
  website download section on its own; see [RELEASING.md](RELEASING.md).
- **Language:** English, Tamil and Hindi selection in Settings. Some operational
  text remains English.
- **Backups:** encrypted folder backups and a startup check that attempts a
  backup when more than 24 hours have passed, provided a folder and recovery
  key already exist. This requires the desktop app running at startup.

## Latest local development changes

These changes were present locally at review time and need inclusion in a
future application commit/build:

- Refreshed navigation, page headers, tables, empty states, forms and chart layout.
- Optional [LAN server](LAN.md) with URL/QR sharing and an HTTP repository
  connected to the desktop host's SQLite database.
- A notify-only **Update available** control, automatic release checks at launch
  throttled to once per 24 hours, and manual checks in Settings. Clicking opens
  the published release in a browser; installation remains manual.
- Shared date formatting and stock-alert helpers, plus additional update and
  repository coverage.
- **Demo and dummy data seeding:** added `pnpm seed` CLI (`tooling/scripts/seed-sqlite.py`),
  reusable `seedDemoData` in `@mytowncart-billing/storage`, and an in-app
  "Demo & Sample Data" panel in Settings (translated in English, Tamil, and Hindi).
- Fixed `get_day_end_expected_cash` in `apps/desktop/src-tauri/src/repo.rs` to query
  `customer_payments.mode = 'cash'`.

## Operator details

The POS currently handles **F2** for scan/search focus, **F4** to hold, and
**F9** to save and print. The help overlay currently lists different actions
for F4/F7/F9; follow the POS controls until that overlay is aligned.

See [screens and workflows](SCREENS.md), [pilot checklist](PILOT.md), and
[release runbook](RELEASING.md).
