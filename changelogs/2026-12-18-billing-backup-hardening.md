# 2026-12-18 — Billing backup hardening (Phases 1 & 3)

**Summary:** Added hosted web storage persistence and snapshot size warnings, periodic and day-end desktop auto-backups, and opt-in zero-knowledge encrypted cloud backups for the signed-in desktop app.

## Changes

### Hosted web app (Phase 1A)
- `apps/web/src/lib/hosted/idb.ts`: Normalized `QuotaExceededError` to `storage_quota_exceeded`.
- `apps/web/src/lib/hosted/cloudBackup.ts`: Added `requestPersistentStorage()`, `classifySnapshotSize()` (40 MB warning / 50 MB limit), persisted `lastSnapshotBytes`, and marked `sizeWarning = "exceeded"` on HTTP 413.
- `apps/web/src/components/hosted/HostedGate.tsx`: Called `requestPersistentStorage()` non-blockingly on startup.
- `apps/web/src/components/hosted/HostedBackupPanel.tsx`: Displayed last backup size in MB and warning banners for non-persistent browser storage and approaching/exceeded snapshot size limits.
- `apps/web/src/lib/hosted/cloudBackup.test.ts`: Added unit tests for `classifySnapshotSize()`.

### Desktop auto-backup scheduling (Phase 1B)
- `apps/web/src/lib/autoBackup.ts`: Added in-flight deduplication, `startDesktopAutoBackupScheduler()` (checks on start, hourly, on window focus, and on `online`), and `triggerDayEndBackup()` (with 2-minute cooldown).
- `apps/web/src/App.tsx`: Wired `startDesktopAutoBackupScheduler()` with cleanup instead of a one-shot startup check.
- `apps/web/src/screens/DayEndScreen.tsx`: Triggered `triggerDayEndBackup()` after saving a day-end closure.
- `apps/web/src/lib/autoBackup.test.ts`: Added unit tests for 24 h gating, concurrency deduplication, day-end cooldown, and scheduler cleanup.

### Desktop opt-in cloud backup (Phase 3)
- `apps/web/src/lib/desktopOAuth.ts`: Requested `backups` (`backups:write`) scope during desktop OAuth sign-in.
- `apps/web/src/lib/cryptoStore.ts`: Extracted `openBackupBytes()` from `openBackupFile()` so downloaded cloud backups can be decrypted in memory.
- `apps/web/src/lib/desktopCloudBackup.ts`: Added opt-in, zero-knowledge desktop cloud backup helpers (`desktop-mtbd-v2` format) using the existing OS-keychain recovery key without calling `putBackupKey`.
- `apps/web/src/components/DesktopCloudBackupSection.tsx`: Added optional cloud backup controls (toggle, manual upload, reconnect prompt when `backups:write` is missing) for signed-in desktop users.
- `apps/web/src/components/BackupPanel.tsx`: Mounted `DesktopCloudBackupSection`.
- `apps/web/src/components/RestoreFlow.tsx`: Added a Local file / MyTownCart cloud source selector to restore `desktop-mtbd-v2` snapshots using the recovery key.
- `apps/web/src/lib/desktopCloudBackup.test.ts`: Added unit tests for opt-in gating, upload format, missing scope, and 429 retry backoff.
- `apps/web/src/i18n/{en,hi,ta}.ts`: Added English, Hindi, and Tamil strings for the new notices and cloud backup controls.

## Follow-ups
- Phases 4 (web ↔ desktop export/import) and 5 (separating photos into incremental blobs for `web-state-v2`) were deferred until user demand warrants the added complexity.
