// SPDX-License-Identifier: Apache-2.0
/**
 * Opt-in, zero-knowledge encrypted cloud backup for the desktop app.
 *
 * Reuses the MyTownCart `/backups/` endpoint with format `desktop-mtbd-v2`.
 * The bundle is encrypted client-side with the desktop app's existing
 * OS-keychain recovery key (`backup.recovery-key`) and NEVER uploads or
 * overwrites the server's `BackupKey` escrow setting, so MyTownCart cannot
 * decrypt desktop backups and an existing hosted-web `managed` key is safe.
 */
import { APP_VERSION } from "@mytowncart-billing/core";
import { MarketplaceError, type CloudBackup } from "@mytowncart-billing/connector-mytowncart";

import { loadConnection } from "./connection";
import { encryptMasterBackup, hasRecoveryKey } from "./cryptoStore";
import { BACKUP_SCHEMA_VERSION } from "./fullBackup";
import { getConnector } from "./marketplace";
import { getRepository } from "./repository";
import { invoke, invokeRaw } from "./shell";
import { isInTauri } from "./tauri";

export const DESKTOP_CLOUD_BACKUP_FORMAT = "desktop-mtbd-v2";
export const DESKTOP_CLOUD_BACKUP_KEY = "backup.cloud";
export const BACKUP_WRITE_SCOPE = "backups:write";
export const DESKTOP_CLOUD_INTERVAL_MS = 24 * 60 * 60_000;
export const DESKTOP_CLOUD_COOLDOWN_MS = 2 * 60_000;

export interface DesktopCloudSettings {
  enabled: boolean;
  lastSuccessAt: string | null;
}

let inFlight: Promise<boolean> | null = null;
let retryNotBefore = 0;
let lastForcedAt = 0;

export function hasBackupWriteScope(scopes: readonly string[] | undefined): boolean {
  return Array.isArray(scopes) && scopes.includes(BACKUP_WRITE_SCOPE);
}

export function parseDesktopCloudSettings(raw: string | null): DesktopCloudSettings {
  if (!raw) return { enabled: false, lastSuccessAt: null };
  try {
    const parsed = JSON.parse(raw) as Partial<DesktopCloudSettings>;
    return {
      enabled: parsed.enabled === true,
      lastSuccessAt: typeof parsed.lastSuccessAt === "string" && parsed.lastSuccessAt ? parsed.lastSuccessAt : null,
    };
  } catch {
    return { enabled: false, lastSuccessAt: null };
  }
}

export async function getDesktopCloudSettings(): Promise<DesktopCloudSettings> {
  const raw = await getRepository().getAppSetting(DESKTOP_CLOUD_BACKUP_KEY);
  return parseDesktopCloudSettings(raw);
}

export async function setDesktopCloudEnabled(enabled: boolean): Promise<DesktopCloudSettings> {
  const current = await getDesktopCloudSettings();
  const next: DesktopCloudSettings = { ...current, enabled };
  await getRepository().setAppSetting(DESKTOP_CLOUD_BACKUP_KEY, JSON.stringify(next));
  return next;
}

/**
 * Encrypt the current desktop database + photos with the stored recovery key
 * and upload the ciphertext to MyTownCart. Throws on failure so manual UI
 * clicks can show an actionable message.
 */
export async function uploadDesktopCloudBackup(): Promise<CloudBackup> {
  if (!isInTauri()) throw new Error("not_desktop");
  if (typeof navigator !== "undefined" && navigator.onLine === false) throw new Error("offline");

  const conn = await loadConnection();
  if (!conn) throw new Error("not_signed_in");
  if (!hasBackupWriteScope(conn.scopes)) throw new Error("missing_backup_scope");

  const createdAt = new Date().toISOString();
  const bytes = await encryptMasterBackup(invoke, invokeRaw, {
    schemaVersion: BACKUP_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    createdAt,
  });

  const uploaded = await getConnector().uploadBackup(bytes, {
    appVersion: APP_VERSION,
    schemaVersion: BACKUP_SCHEMA_VERSION,
    cryptoParams: {
      format: DESKTOP_CLOUD_BACKUP_FORMAT,
      cipher: "aes-256-gcm",
      kdf: "hkdf-sha-256",
      compression: "gzip",
    },
  });

  const current = await getDesktopCloudSettings();
  await getRepository().setAppSetting(
    DESKTOP_CLOUD_BACKUP_KEY,
    JSON.stringify({ ...current, lastSuccessAt: createdAt }),
  );
  return uploaded;
}

/**
 * Background check: uploads a desktop cloud backup when opted in, online,
 * signed in with `backups:write`, a recovery key exists, and either `force`
 * is set (e.g. day-end closure, subject to a 2-minute cooldown) or >= 24 h
 * have elapsed since the last upload. Never throws.
 */
export function checkAndRunDesktopCloudBackup(opts?: { force?: boolean }): Promise<boolean> {
  if (!isInTauri()) return Promise.resolve(false);
  if (inFlight) return inFlight;

  const now = Date.now();
  if (now < retryNotBefore) return Promise.resolve(false);
  if (opts?.force && now - lastForcedAt < DESKTOP_CLOUD_COOLDOWN_MS) return Promise.resolve(false);
  if (typeof navigator !== "undefined" && navigator.onLine === false) return Promise.resolve(false);

  const run = (async () => {
    try {
      const settings = await getDesktopCloudSettings();
      if (!settings.enabled) return false;

      if (!opts?.force && settings.lastSuccessAt) {
        if (Date.now() - Date.parse(settings.lastSuccessAt) < DESKTOP_CLOUD_INTERVAL_MS) {
          return false;
        }
      }

      const conn = await loadConnection();
      if (!conn || !hasBackupWriteScope(conn.scopes)) return false;
      if (!(await hasRecoveryKey(invoke))) return false;

      if (opts?.force) lastForcedAt = Date.now();
      const uploaded = await uploadDesktopCloudBackup();
      console.info(`[desktop-cloud-backup] Uploaded backup ${uploaded.id}`);
      return true;
    } catch (err) {
      if (err instanceof MarketplaceError && err.retryAfterSeconds) {
        retryNotBefore = Date.now() + err.retryAfterSeconds * 1000;
      }
      console.warn("[desktop-cloud-backup] Skipped or failed:", err);
      return false;
    } finally {
      inFlight = null;
    }
  })();

  inFlight = run;
  return run;
}

export async function listDesktopCloudBackups(): Promise<CloudBackup[]> {
  const all = await getConnector().listBackups();
  return all.filter((b) => b.cryptoParams.format === DESKTOP_CLOUD_BACKUP_FORMAT);
}

export async function downloadDesktopCloudBackup(id: string): Promise<Uint8Array> {
  return getConnector().downloadBackup(id);
}

/** Reset internal state for unit tests. */
export function _resetDesktopCloudBackupForTest(): void {
  inFlight = null;
  retryNotBefore = 0;
  lastForcedAt = 0;
}
