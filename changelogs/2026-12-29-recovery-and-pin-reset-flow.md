# 2026-12-29 — Recovery key warnings, QR recovery kit, desktop managed key option, and Forgot PIN flow

**Date:** 2026-12-29  
**Summary:** Strengthened backup recovery key creation/verification (including QR recovery sheet and optional managed key escrow for desktop cloud backups) and added a Forgot PIN recovery flow with MyTownCart OAuth re-verification.

## Changes

### PIN Recovery & Warnings
- `packages/storage/src/repository.ts`, `memory.ts`, `tauri.ts`, `http.ts`:
  - Added `resetAllPins()` to `BillingRepository` (clears stored PINs and writes a `pins_reset` audit log entry; explicitly blocked over LAN in `HttpRepository`).
- `apps/desktop/src-tauri/src/repo.rs`, `lib.rs`:
  - Added local-only `reset_all_pins` Tauri command (not exposed on `server.rs` LAN HTTP endpoints) that clears `user_pins`, revokes active sessions, resets PIN throttle, and writes an audit log entry.
- `apps/web/src/lib/hosted/oauth.ts`:
  - Added `purpose?: "signin" | "pin_reset"` to hosted Web and Android loopback OAuth flows; after verifying shop ownership (`sellerId`), clears PINs in the persisted repository.
- `apps/web/src/components/PinLockModal.tsx`:
  - Added a `"Forgot PIN?"` recovery panel explaining cashier vs owner recovery, offering `"Verify with MyTownCart & Reset PINs"` on Hosted Web, Android, and MyTownCart-connected Desktop, and displaying offline `sqlite3` reset steps on Desktop.
- `apps/web/src/screens/UsersScreen.tsx`:
  - Added an inline warning when creating or editing an Owner account reminding sellers to keep the Owner PIN safe.

### Recovery Key Confirmation, QR Recovery Sheet & Verification
- `apps/web/src/lib/recoverySheet.ts`:
  - Added `printRecoverySheet` (printable recovery sheet with shop name, date, recovery key, and QR code) and `downloadRecoverySheet` (`.txt` download).
- `apps/web/src/components/hosted/RecoveryKeyConfirm.tsx`:
  - Upgraded to use `printRecoverySheet` (with QR code) and added a `Download .txt` action alongside Print and Copy.
- `apps/web/src/components/VerifyRecoveryKeyBox.tsx`:
  - Added a reusable "Verify my saved key" widget (paste-blocked) with unverified/verified status tracking.
- `apps/web/src/components/BackupPanel.tsx`, `apps/web/src/components/hosted/HostedBackupPanel.tsx`:
  - Upgraded Desktop recovery key creation to use `RecoveryKeyConfirm` before saving to the OS keychain.
  - Added Print (QR), Download `.txt`, and `VerifyRecoveryKeyBox` to both Desktop and Hosted Private mode backup panels.

### Desktop Cloud Backup Managed vs Private Mode
- `apps/web/src/lib/desktopCloudBackup.ts`, `apps/web/src/components/DesktopCloudBackupSection.tsx`:
  - Added explicit zero-knowledge warning callout when Desktop Cloud Backup is in `private` mode.
  - Added opt-in `managed` key mode (`enableManagedDesktopKey` / `disableManagedDesktopKey`) so sellers can optionally escrow their desktop recovery key with MyTownCart for automatic new-PC restore.
- `apps/web/src/components/RestoreFlow.tsx`:
  - When restoring from MyTownCart cloud on Desktop, automatically checks for a MyTownCart-managed recovery key and allows checking/restoring without manually typing the 32-character key.

### Localization & Tests
- `apps/web/src/i18n/en.ts`, `ta.ts`, `hi.ts`: Added localized strings for all new PIN recovery, key verification, and managed cloud backup flows.
- Added unit tests in `packages/storage/test/memory.test.ts`, `apps/web/src/lib/desktopCloudBackup.test.ts`, `apps/web/src/components/VerifyRecoveryKeyBox.test.tsx`, and `apps/desktop/src-tauri/src/repo.rs`.
