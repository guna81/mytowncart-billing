// SPDX-License-Identifier: Apache-2.0
import { BACKUP_SETTINGS_KEY, defaultBackupDir, parseBackupSettings } from "@mytowncart-billing/backup";
import { hasRecoveryKey } from "./cryptoStore";
import { createFullBackup } from "./fullBackup";
import { invoke } from "./shell";
import { getRepository } from "./repository";
import { isInTauri } from "./tauri";

/**
 * Check if automated daily backup is due (> 24 hours since last backup)
 * and perform automated local backup if configured.
 */
export async function checkAndRunAutoBackup(): Promise<boolean> {
  if (!isInTauri()) return false;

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

    // Check if > 24 hours since last backup
    if (settings?.lastSuccessAt) {
      const msSince = Date.now() - Date.parse(settings.lastSuccessAt);
      if (msSince < 86_400_000) {
        return false; // Up to date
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
  }
}
