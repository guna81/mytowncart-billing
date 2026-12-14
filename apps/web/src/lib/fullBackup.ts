// SPDX-License-Identifier: Apache-2.0
/**
 * One full, encrypted, verified backup (database + photos) written to the
 * owner's backup folder. Shared by the daily auto-backup and the
 * "back up before reset" step, so both produce the same .mtcb file.
 */
import { APP_VERSION } from "@mytowncart-billing/core";
import {
  backupFileName,
  BACKUP_SETTINGS_KEY,
  defaultBackupDir,
  folderExists,
  joinPath,
  parseBackupSettings,
  sameVolume,
  writeBackupRaw,
} from "@mytowncart-billing/backup";

import { encryptMasterBackup, verifyWrittenBackup } from "./cryptoStore";
import { invoke, invokeRaw } from "./shell";
import { getRepository } from "./repository";

export const BACKUP_SCHEMA_VERSION = 5;

export interface FullBackupResult {
  folder: string;
  file: string;
  path: string;
  itemCount: number | null;
  photoCount: number | null;
}

/** The configured backup folder when it still exists, else the default one. */
export async function resolveBackupFolder(): Promise<string | null> {
  const settings = parseBackupSettings(await getRepository().getAppSetting(BACKUP_SETTINGS_KEY));
  const configured = settings?.folder?.trim();
  if (configured && (await folderExists(invoke, configured))) return configured;
  try {
    return await defaultBackupDir(invoke);
  } catch {
    return null;
  }
}

/**
 * Write a backup to `folder`, read it back and decrypt it so a "saved" backup
 * is known good, then record it as the last successful backup. Throws
 * `no_recovery_key` when the recovery key has not been created yet.
 */
export async function createFullBackup(folder: string): Promise<FullBackupResult> {
  const createdAt = new Date();
  const bytes = await encryptMasterBackup(invoke, invokeRaw, {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    createdAt: createdAt.toISOString(),
  });
  const file = backupFileName(createdAt);
  const path = joinPath(folder, file);
  await writeBackupRaw(invokeRaw, path, bytes);
  const check = await verifyWrittenBackup(invoke, invokeRaw, path);
  if (!check.ok) throw new Error(`backup_unverified:${check.error}`);
  await getRepository().setAppSetting(
    BACKUP_SETTINGS_KEY,
    JSON.stringify({
      folder,
      lastSuccessAt: createdAt.toISOString(),
      sameDrive: await sameVolume(invoke, folder),
    }),
  );
  return {
    folder,
    file,
    path,
    itemCount: check.summary.itemCount,
    photoCount: check.summary.photoCount,
  };
}
