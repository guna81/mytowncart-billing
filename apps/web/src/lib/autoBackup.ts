// SPDX-License-Identifier: Apache-2.0
import { BACKUP_SETTINGS_KEY, defaultBackupDir, parseBackupSettings } from "@mytowncart-billing/backup";
import { hasRecoveryKey } from "./cryptoStore";
import { checkAndRunDesktopCloudBackup } from "./desktopCloudBackup";
import { createFullBackup } from "./fullBackup";
import { invoke } from "./shell";
import { getRepository } from "./repository";
import { isInTauri } from "./tauri";

export const AUTO_BACKUP_INTERVAL_MS = 24 * 60 * 60_000;
export const AUTO_BACKUP_CHECK_MS = 60 * 60_000;
export const DAY_END_COOLDOWN_MS = 2 * 60_000;

let inFlight: Promise<boolean> | null = null;
let lastDayEndTriggerAt = 0;

/**
 * Check if automated daily backup is due (> 24 hours since last backup)
 * and perform automated local backup if configured. Deduplicates concurrent
 * calls so startup, timer, and focus events never overlap.
 */
export function checkAndRunAutoBackup(opts?: { force?: boolean }): Promise<boolean> {
  if (!isInTauri()) return Promise.resolve(false);
  if (inFlight) return inFlight;

  const run = (async () => {
    try {
      const repo = getRepository();
      const raw = await repo.getAppSetting(BACKUP_SETTINGS_KEY);
      const settings = parseBackupSettings(raw);
      let folder = settings?.folder?.trim();
      if (!folder) {
        try {
          folder = await defaultBackupDir(invoke);
        } catch {
          return false;
        }
      }
      if (!folder) return false;

      if (!opts?.force && settings?.lastSuccessAt) {
        const msSince = Date.now() - Date.parse(settings.lastSuccessAt);
        if (msSince < AUTO_BACKUP_INTERVAL_MS) {
          return false;
        }
      }

      const hasKey = await hasRecoveryKey(invoke);
      if (!hasKey) return false;

      const result = await createFullBackup(folder);
      console.info(`[auto-backup] Automated daily backup saved: ${result.file}`);
      return true;
    } catch (err) {
      console.warn("[auto-backup] Automated backup skipped or failed:", err);
      return false;
    } finally {
      inFlight = null;
    }
  })();

  inFlight = run;
  return run;
}

/**
 * Trigger an immediate desktop backup right after a day-end closure, guarded
 * by a short cooldown so repeated saves don't spam the disk.
 */
export function triggerDayEndBackup(): Promise<boolean> {
  if (!isInTauri()) return Promise.resolve(false);
  const now = Date.now();
  if (now - lastDayEndTriggerAt < DAY_END_COOLDOWN_MS) return Promise.resolve(false);
  lastDayEndTriggerAt = now;
  void checkAndRunDesktopCloudBackup({ force: true });
  return checkAndRunAutoBackup({ force: true });
}

/**
 * Start the desktop auto-backup scheduler: checks right away, every hour
 * (writing only once >= 24 h have elapsed), and when the window regains focus.
 * Returns a stop function.
 */
export function startDesktopAutoBackupScheduler(): () => void {
  if (!isInTauri()) return () => {};
  const tick = () => {
    void checkAndRunAutoBackup();
    void checkAndRunDesktopCloudBackup();
  };
  tick();
  const timer = setInterval(tick, AUTO_BACKUP_CHECK_MS);
  if (typeof window !== "undefined") {
    window.addEventListener("focus", tick);
    window.addEventListener("online", tick);
  }
  return () => {
    clearInterval(timer);
    if (typeof window !== "undefined") {
      window.removeEventListener("focus", tick);
      window.removeEventListener("online", tick);
    }
  };
}

/** Reset internal state for unit tests. */
export function _resetAutoBackupForTest(): void {
  inFlight = null;
  lastDayEndTriggerAt = 0;
}
