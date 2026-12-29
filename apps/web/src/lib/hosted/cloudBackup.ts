// SPDX-License-Identifier: Apache-2.0
/**
 * Automatic encrypted cloud backup for the hosted web app (D13).
 *
 * Snapshot = gzip("MTWS1" + JSON state) sealed with the same AES-256-GCM /
 * HKDF recovery-key scheme as desktop backups (D5), then uploaded to the
 * seller's MyTownCart account as ciphertext. Who else can open it depends on
 * the key mode (backupKey.ts): by default MyTownCart keeps the key so a new
 * device restores on sign-in; in private mode only the seller's key opens it.
 *
 * Schedule: soon after the first change, then at most every 30 minutes while
 * there are unsaved changes, right after a day-end closure, and when the
 * connection comes back. Billing never waits for any of this.
 */
import { useSyncExternalStore } from "react";

import { APP_VERSION } from "@mytowncart-billing/core";
import {
  decryptSnapshot,
  encryptSnapshot,
  parseRecoveryKey,
} from "@mytowncart-billing/backup";
import { MarketplaceError, type CloudBackup } from "@mytowncart-billing/connector-mytowncart";
import { decodeMemoryState, encodeMemoryState, type MemoryState } from "@mytowncart-billing/storage";

import { getConnector } from "../marketplace";
import { keyForBackup } from "./backupKey";
import { idbGet, idbSet } from "./idb";
import type { PersistedRepository } from "./persistedRepository";
import { broadcastTabEvent, subscribeTabEvents } from "./tabSync";

const BACKUP_LOCK_NAME = "mytowncart-billing-backup";

export const WEB_BACKUP_FORMAT = "web-state-v1";
export const WEB_BACKUP_SCHEMA = 1;
const LAST_SUCCESS_KEY = "cloudBackup.lastSuccessAt";
const LAST_SIZE_KEY = "cloudBackup.lastSnapshotBytes";
/** Survives a reload: changes from the last session not yet in the cloud. */
const PENDING_KEY = "cloudBackup.pending";
export const MIN_INTERVAL_MS = 30 * 60_000;
const FIRST_BACKUP_DELAY_MS = 60_000;
const TICK_MS = 60_000;
/** Matches backend BACKUP_MAX_SNAPSHOT_BYTES default (50 MB). */
export const SNAPSHOT_MAX_BYTES = 50 * 1024 * 1024;
export const SNAPSHOT_WARN_BYTES = Math.floor(SNAPSHOT_MAX_BYTES * 0.8);

export type SizeWarning = "approaching" | "exceeded" | null;

export function classifySnapshotSize(bytes: number | null): SizeWarning {
  if (bytes === null || !Number.isFinite(bytes)) return null;
  if (bytes >= SNAPSHOT_MAX_BYTES) return "exceeded";
  if (bytes >= SNAPSHOT_WARN_BYTES) return "approaching";
  return null;
}

export interface CloudBackupStatus {
  lastSuccessAt: string | null;
  lastError: string | null;
  running: boolean;
  /** Changes made since the last successful backup. */
  pending: boolean;
  lastSnapshotBytes: number | null;
  sizeWarning: SizeWarning;
  /** true = browser granted persistent storage, false = browser may evict, null = unknown/unsupported. */
  storagePersisted: boolean | null;
}

let status: CloudBackupStatus = {
  lastSuccessAt: null,
  lastError: null,
  running: false,
  pending: false,
  lastSnapshotBytes: null,
  sizeWarning: null,
  storagePersisted: null,
};
const subscribers = new Set<() => void>();

/**
 * Ask the browser for persistent storage so IndexedDB is less likely to be
 * evicted under disk pressure (e.g. Safari/iOS). Safe to call when unsupported.
 */
export async function requestPersistentStorage(): Promise<boolean | null> {
  if (typeof navigator === "undefined" || !navigator.storage?.persist) return null;
  try {
    const already = navigator.storage.persisted ? await navigator.storage.persisted() : false;
    const granted = already ? true : await navigator.storage.persist();
    setStatus({ storagePersisted: granted });
    return granted;
  } catch {
    return null;
  }
}

function setStatus(patch: Partial<CloudBackupStatus>): void {
  status = { ...status, ...patch };
  for (const fn of subscribers) fn();
}

export function getCloudBackupStatus(): CloudBackupStatus {
  return status;
}

export function useCloudBackupStatus(): CloudBackupStatus {
  return useSyncExternalStore(
    (fn) => {
      subscribers.add(fn);
      return () => subscribers.delete(fn);
    },
    () => status,
  );
}

async function transform(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Blob([bytes as BlobPart]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(out).arrayBuffer());
}

export const gzip = (bytes: Uint8Array) => transform(bytes, new CompressionStream("gzip"));
export const gunzip = (bytes: Uint8Array) => transform(bytes, new DecompressionStream("gzip"));

/** Seal a repository state for upload. Exported for tests. */
export async function sealState(state: MemoryState, key: Uint8Array, createdAt: Date): Promise<Uint8Array> {
  return encryptSnapshot(await gzip(encodeMemoryState(state)), key, {
    schemaVersion: WEB_BACKUP_SCHEMA,
    appVersion: APP_VERSION,
    createdAt: createdAt.toISOString(),
  });
}

export type OpenResult =
  | { ok: true; state: MemoryState; key: Uint8Array; createdAt: string }
  | { ok: false; error: "bad_key" | "wrong_key" | "corrupt" };

/** Decrypt and decode a backup without applying it. Exported for tests. */
export async function openSealed(ciphertext: Uint8Array, typedKey: string | Uint8Array): Promise<OpenResult> {
  const key = typeof typedKey === "string" ? parseRecoveryKey(typedKey) : typedKey;
  if (key === null) return { ok: false, error: "bad_key" };
  let plain: Uint8Array;
  let createdAt: string;
  try {
    const out = await decryptSnapshot(ciphertext, key);
    plain = out.plaintext;
    createdAt = out.header.created_at;
  } catch (err) {
    return { ok: false, error: err instanceof Error && err.message === "wrong_key" ? "wrong_key" : "corrupt" };
  }
  try {
    const state = decodeMemoryState(await gunzip(plain));
    // Clear device-local sync identity so restoring onto another browser/device
    // mints its own device_id and never echo-suppresses the original device.
    if (state.appSettings instanceof Map) {
      state.appSettings.delete("catalog.device");
    }
    return { ok: true, state, key, createdAt };
  } catch {
    return { ok: false, error: "corrupt" };
  }
}

export async function listWebBackups(): Promise<CloudBackup[]> {
  const all = await getConnector().listBackups();
  return all.filter((b) => b.cryptoParams.format === WEB_BACKUP_FORMAT);
}

export async function downloadAndOpen(id: string, typedKey: string | Uint8Array): Promise<OpenResult> {
  return openSealed(await getConnector().downloadBackup(id), typedKey);
}

let running: Promise<boolean> | null = null;
let lastAttemptAt = 0;
let retryNotBefore = 0;
let onSignedOut: (() => void) | null = null;

/** Back up now. Resolves true on success; never throws. */
export function backupNow(persisted: PersistedRepository, verifyUpload = false): Promise<boolean> {
  if (running) return verifyUpload ? running.then(() => backupNow(persisted, true)) : running;
  const runBody = async (): Promise<boolean> => {
    lastAttemptAt = Date.now();
    setStatus({ running: true });
    try {
      const key = await keyForBackup();
      await persisted.flush();
      await persisted.sync();
      // Taken before the async seal/upload: a change made meanwhile keeps
      // `pending` set and is picked up by the next run.
      const changedDuringRun = { value: false };
      const stopLocal = persisted.onMutation(() => {
        changedDuringRun.value = true;
      });
      const stopRemote = subscribeTabEvents((msg) => {
        if (msg.type === "mutated") changedDuringRun.value = true;
      });
      try {
        const now = new Date();
        const sealed = await sealState(structuredClone(persisted.memory.exportState()), key, now);
        const sizeBytes = sealed.byteLength;
        const sizeWarning = classifySnapshotSize(sizeBytes);
        const uploaded = await getConnector().uploadBackup(sealed, {
          appVersion: APP_VERSION,
          schemaVersion: WEB_BACKUP_SCHEMA,
          cryptoParams: { format: WEB_BACKUP_FORMAT, cipher: "aes-256-gcm", kdf: "hkdf-sha-256", compression: "gzip" },
        });
        if (verifyUpload && !(await downloadAndOpen(uploaded.id, key)).ok) {
          throw new Error("Billing could not open the uploaded backup.");
        }
        const iso = now.toISOString();
        await idbSet(LAST_SUCCESS_KEY, iso);
        await idbSet(LAST_SIZE_KEY, sizeBytes);
        if (!changedDuringRun.value) await idbSet(PENDING_KEY, false);
        setStatus({
          lastSuccessAt: iso,
          lastError: null,
          pending: changedDuringRun.value,
          lastSnapshotBytes: sizeBytes,
          sizeWarning,
        });
        broadcastTabEvent({ type: "backup_status", lastSuccessAt: iso, pending: changedDuringRun.value });
      } finally {
        stopLocal();
        stopRemote();
      }
      return true;
    } catch (err) {
      let extra: Partial<CloudBackupStatus> = {};
      if (err instanceof MarketplaceError) {
        if (err.code === "unauthorized" || err.code === "expired_token") onSignedOut?.();
        if (err.retryAfterSeconds) retryNotBefore = Date.now() + err.retryAfterSeconds * 1000;
        if (err.status === 413) extra = { sizeWarning: "exceeded" };
      }
      setStatus({ lastError: err instanceof Error ? err.message : String(err), ...extra });
      return false;
    } finally {
      setStatus({ running: false });
      running = null;
    }
  };

  running = (async () => {
    const locks = (typeof navigator !== "undefined" ? navigator.locks : undefined) as LockManager | undefined;
    if (!locks) return runBody();
    return locks.request(BACKUP_LOCK_NAME, { ifAvailable: !verifyUpload }, async (lock) => {
      if (!lock) {
        // Another tab is already uploading a backup right now.
        running = null;
        return false;
      }
      return runBody();
    });
  })();
  return running;
}

/**
 * Start the background schedule. `signedOut` is called when the server says
 * the token is no longer valid, so the app can ask the seller to sign in.
 * Returns a stop function.
 */
export async function startCloudBackupScheduler(
  persisted: PersistedRepository,
  signedOut: () => void,
): Promise<() => void> {
  onSignedOut = signedOut;
  const last = (await idbGet<string>(LAST_SUCCESS_KEY)) ?? null;
  const lastSize = (await idbGet<number>(LAST_SIZE_KEY)) ?? null;
  const pendingFromLastSession = (await idbGet<boolean>(PENDING_KEY)) === true;
  setStatus({
    lastSuccessAt: last,
    pending: pendingFromLastSession,
    lastSnapshotBytes: lastSize,
    sizeWarning: classifySnapshotSize(lastSize),
  });
  let firstChangeAt = 0;

  const due = (now: number): boolean => {
    if (!status.pending || status.running || now < retryNotBefore) return false;
    if (typeof navigator !== "undefined" && navigator.onLine === false) return false;
    if (status.lastSuccessAt === null && lastAttemptAt === 0) return now - firstChangeAt >= FIRST_BACKUP_DELAY_MS;
    return now - lastAttemptAt >= MIN_INTERVAL_MS;
  };

  const tick = () => {
    if (due(Date.now())) void backupNow(persisted);
  };

  const stopListening = persisted.onMutation((method) => {
    if (!status.pending) {
      firstChangeAt = Date.now();
      void idbSet(PENDING_KEY, true);
    }
    setStatus({ pending: true });
    // Close of day: back up straight away (still at most one run at a time).
    if (method === "createDayEndClosure" && Date.now() - lastAttemptAt > 2 * 60_000) {
      void backupNow(persisted);
    }
  });
  const stopTabSync = subscribeTabEvents((msg) => {
    if (msg.type === "mutated") {
      if (!status.pending) firstChangeAt = Date.now();
      setStatus({ pending: true });
    } else if (msg.type === "backup_status") {
      setStatus({ lastSuccessAt: msg.lastSuccessAt, pending: msg.pending, lastError: null });
    }
  });
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible") tick();
  };
  const timer = setInterval(tick, TICK_MS);
  window.addEventListener("online", tick);
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
  }
  // If the previous session left unsaved changes and we're online, back up
  // right away instead of waiting a full tick interval (and flashing an
  // overdue warning on launch).
  tick();

  return () => {
    stopListening();
    stopTabSync();
    clearInterval(timer);
    window.removeEventListener("online", tick);
    if (typeof document !== "undefined") {
      document.removeEventListener("visibilitychange", onVisibilityChange);
    }
    onSignedOut = null;
  };
}
