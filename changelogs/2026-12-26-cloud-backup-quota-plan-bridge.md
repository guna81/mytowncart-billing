# 2026-12-26 — Cloud Backup Quota & Plan Bridge

**Date:** 2026-12-26  
**Summary:** Added cloud backup storage quota/retention visibility (with Plus comparison) and a Plan & Billing bridge card in `mytowncart-billing`, backed by extended `/api/v1/integrations/me/` limits.

## Changes

### Connector (`packages/connector-mytowncart/`)
- `src/index.ts`, `src/myTownCart.ts`: Added `backupUsedBytes`, `backupSnapshotCount`, `plusBackupDailyDays`, and `plusBackupMaxTotalBytes` to `MarketplaceProfile.limits` and mapped them in `me()`.

### Billing App (`apps/web/`)
- `src/lib/hosted/mode.ts`: Added `SELLER_BILLING_URL` (`https://www.mytowncart.com/seller/billing`) and `canShowExternalBilling()` helper (Play Store ready via `VITE_PLAY_STORE=1`).
- `src/store/appStore.ts`: Added `BackupQuotaInfo`, `subscription`, `backupQuota`, and `applyMarketplaceAccount(profile)` (wired into `autoSync.ts`, `SetupWizard.tsx`, and `MyTownCartScreen.tsx`).
- `src/components/Layout.tsx`: Made the sidebar `Free` / `Plus` badge a clickable `<Link to="/mytowncart">` outside the home `<NavLink>`.
- `src/screens/MyTownCartScreen.tsx`: Added the **Plan & Billing** card showing plan status, expiry/auto-renew info, expiring-soon warning, Plus benefits summary, and **Upgrade to Plus →** / **Manage Plan & Billing →** external link.
- `src/components/CloudBackupQuotaCard.tsx` (NEW): Displays cloud storage used vs limit progress bar, snapshot count, daily restore points, and a Free → Plus upgrade callout. Wired into `HostedBackupPanel.tsx` and `DesktopCloudBackupSection.tsx`.

## Follow-ups / Notes
- Core local POS billing, GST, reports, and local backups remain 100% free and unchanged.
- No database migrations or token reconnections required.
