// SPDX-License-Identifier: Apache-2.0
/**
 * Global background auto-sync manager for MyTownCart Billing.
 * Periodically syncs products and stock counts to and from MyTownCart marketplace,
 * and handles debounced immediate syncs after sales, restocks, or item changes.
 */

import { useEffect, useRef, useState } from "react";
import { currentToken } from "./connection";
import { isDemo } from "./hosted/session";
import { getConnector } from "./marketplace";
import { getRepository, isInTauri, isLanServer } from "./repository";
import { platformOnlyIsStale } from "./platformOnly";
import { runSync, syncAvailable, type SyncOutcome } from "./syncEngine";
import { useAppStore } from "../store/appStore";

export const AUTO_SYNC_SETTING_KEY = "sync.auto_enabled";
export const SYNC_LAST_KEY = "sync.last";
export const SYNC_INTERVAL_SETTING_KEY = "sync.interval_min";
export const SYNC_DETAILS_SETTING_KEY = "sync.details_enabled";
export const SYNC_LIST_SETTING_KEY = "sync.list_enabled";
/** Server enforces a 120 s floor (`min_poll_interval`); never go below it. */
export const SYNC_INTERVAL_CHOICES = [2, 5, 15] as const;
export const DEFAULT_SYNC_INTERVAL_MIN = 2;
export const AUTO_SYNC_INTERVAL_MS = DEFAULT_SYNC_INTERVAL_MIN * 60_000;
/**
 * Pulling MyTownCart's catalog is automatic: a full catalog read runs on start,
 * on reconnect, when the window regains focus, and at least this often.
 */
export const CATALOG_REFRESH_MS = 5 * 60_000;

export function normaliseIntervalMin(raw: string | number | null): number {
  const n = Number(raw);
  return (SYNC_INTERVAL_CHOICES as readonly number[]).includes(n) ? n : DEFAULT_SYNC_INTERVAL_MIN;
}

export async function loadSyncSettings(): Promise<{
  intervalMin: number;
  details: boolean;
  list: boolean;
}> {
  try {
    const repo = getRepository();
    const [interval, details, list] = await Promise.all([
      repo.getAppSetting(SYNC_INTERVAL_SETTING_KEY),
      repo.getAppSetting(SYNC_DETAILS_SETTING_KEY),
      repo.getAppSetting(SYNC_LIST_SETTING_KEY),
    ]);
    // Import existing MyTownCart listings by default.
    return { intervalMin: normaliseIntervalMin(interval), details: details !== "0", list: list !== "0" };
  } catch {
    return { intervalMin: DEFAULT_SYNC_INTERVAL_MIN, details: true, list: true };
  }
}

export async function setSyncScopeSetting(which: "details" | "list", enabled: boolean): Promise<void> {
  const key = which === "details" ? SYNC_DETAILS_SETTING_KEY : SYNC_LIST_SETTING_KEY;
  await getRepository().setAppSetting(key, enabled ? "1" : "0");
  const store = useAppStore.getState();
  if (which === "details") store.setSyncDetails(enabled);
  else store.setSyncList(enabled);
}

export async function setSyncIntervalSetting(minutes: number): Promise<void> {
  const value = normaliseIntervalMin(minutes);
  await getRepository().setAppSetting(SYNC_INTERVAL_SETTING_KEY, String(value));
  useAppStore.getState().setSyncIntervalMin(value);
}

let verifiedToken: string | null = null;
let inFlightSync = false;
let reconciling = false;
let catalogRequested = false;
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
// In-memory by design: a restart always performs a fresh full reconciliation.
let lastCatalogSuccess: number | null = null;
let stockRetryTimer: ReturnType<typeof setTimeout> | null = null;
let stockRetryAt = 0;
// Periodic work takes precedence over a pull retry, then event-driven pushes.
let queuedSync: "stock" | "pull" | "full" | "catalog" | null = null;

function requestBackgroundSync(kind: "stock" | "pull" | "full" | "catalog"): void {
  if (!useAppStore.getState().autoSyncEnabled) return;
  if (inFlightSync || reconciling) {
    if (kind === "catalog" || queuedSync === null ||
        (queuedSync !== "catalog" && (kind === "full" || (kind === "pull" && queuedSync === "stock")))) queuedSync = kind;
    return;
  }
  const elapsed = lastCatalogSuccess === null ? Infinity : Date.now() - lastCatalogSuccess;
  const catalogDue = elapsed < 0 || elapsed >= CATALOG_REFRESH_MS;
  void runAutoSync({
    stockOnly: kind !== "catalog" && (kind !== "full" || !catalogDue),
    pullStock: kind !== "stock" && kind !== "catalog" && Date.now() >= stockRetryAt,
  });
}

function scheduleStockRetry(seconds: number): void {
  stockRetryAt = Date.now() + Math.max(1, seconds) * 1000;
  if (stockRetryTimer) clearTimeout(stockRetryTimer);
  stockRetryTimer = setTimeout(() => {
    stockRetryTimer = null;
    requestBackgroundSync("pull");
  }, stockRetryAt - Date.now());
}

function flushQueuedSync(): void {
  const kind = queuedSync;
  queuedSync = null;
  if (kind) requestBackgroundSync(kind);
}

// LAN browsers have no host-wide ownership protocol. Do not let them start a
// sync or apply a reconciliation concurrently with the desktop's work.
async function acquireHostCoordination(): Promise<() => Promise<void>> {
  if (isLanServer() && !isInTauri()) {
    throw new Error("Sync and reconciliation are only available on the desktop host");
  }
  if (!isInTauri()) {
    if (!globalThis.navigator?.locks) return async () => {};
    return new Promise((resolve, reject) => {
      void navigator.locks.request("mytowncart-connected-catalog", { ifAvailable: true }, async (lock) => {
        if (!lock) { reject(new Error("Another Billing tab is updating the catalog")); return; }
        await new Promise<void>((release) => resolve(async () => release()));
      }).catch(reject);
    });
  }
  const { invoke } = await import("@tauri-apps/api/core");
  const token = await invoke<string>("acquire_sync_coordinator");
  return async () => { await invoke("release_sync_coordinator", { token }); };
}

/** Exclude sync while applying a reconciliation decision. */
export async function withReconciliationLock<T>(action: () => Promise<T>): Promise<T> {
  if (inFlightSync || reconciling) throw new Error("Sync or reconciliation is already in progress");
  reconciling = true;
  let release: (() => Promise<void>) | undefined;
  try {
    release = await acquireHostCoordination();
    return await action();
  } finally {
    try {
      await release?.();
    } finally {
      reconciling = false;
      flushQueuedSync();
    }
  }
}

export async function isAutoSyncConfigured(): Promise<boolean> {
  try {
    const raw = await getRepository().getAppSetting(AUTO_SYNC_SETTING_KEY);
    // Automatic sync is ON by default; only disabled if the user explicitly turned it off.
    return raw !== "0";
  } catch {
    return true;
  }
}

export async function setAutoSyncSetting(enabled: boolean): Promise<void> {
  const repo = getRepository();
  await repo.setAppSetting(AUTO_SYNC_SETTING_KEY, enabled ? "1" : "0");
  useAppStore.getState().setAutoSyncEnabled(enabled);
}

/**
 * Execute a sync run if auto-sync is allowed (or forced) and not currently running.
 */
export async function runAutoSync(
  options: { force?: boolean; manual?: boolean; stockOnly?: boolean; pullStock?: boolean } = {},
): Promise<SyncOutcome | null> {
  if (isDemo()) return null;
  if (inFlightSync || reconciling) return null;
  if (!syncAvailable()) return null;
  if (!currentToken()) return null;

  const state = useAppStore.getState();
  if (!options.force && !state.autoSyncEnabled) return null;

  inFlightSync = true;
  const setIsSyncing = useAppStore.getState().setIsSyncing;
  const bumpDataVersion = useAppStore.getState().bumpDataVersion;
  setIsSyncing(true);
  let release: (() => Promise<void>) | undefined;

  try {
    release = await acquireHostCoordination();
    const repo = getRepository();
    // Products made on MyTownCart itself: always on a manual sync, otherwise only
    // when the saved list is old (a full read can be many pages).
    const platformOnly = options.manual === true || (!options.stockOnly && (await platformOnlyIsStale(new Date())));
    const connector = getConnector();
    const current = currentToken();
    if (current !== verifiedToken) {
      const profile = await connector.me();
      if (currentToken() !== current) return null;
      useAppStore.getState().applyMarketplaceAccount(profile);
      const owner = await repo.getAppSetting("catalog.seller");
      if (owner !== null && owner !== profile.sellerId) {
        throw new Error("This Billing catalog belongs to a different MyTownCart shop");
      }
      if (owner === null) await repo.setAppSetting("catalog.seller", profile.sellerId);
      verifiedToken = currentToken();
    }
    let deviceId = await repo.getAppSetting("catalog.device");
    if (!deviceId) {
      deviceId = crypto.randomUUID();
      await repo.setAppSetting("catalog.device", deviceId);
    }
    connector.setStockDeviceId(deviceId);
    const outcome = await runSync({
      repo,
      connector,
      now: () => new Date(),
      isApproved: () => true,
    }, {
      force: options.manual === true,
      stockOnly: options.stockOnly === true && options.manual !== true,
      pullStock: options.manual === true || (options.pullStock ?? options.stockOnly !== true),
      platformOnly,
      serverCatalog: true,
      details: state.syncDetails,
      list: state.syncList,
    });

    if (outcome.retryAfterSeconds !== undefined) {
      scheduleStockRetry(outcome.retryAfterSeconds);
    } else if (options.manual || (options.pullStock ?? !options.stockOnly)) {
      if (outcome.problems.length === 0) {
        if (stockRetryTimer) clearTimeout(stockRetryTimer);
        stockRetryTimer = null;
        stockRetryAt = 0;
      }
    }

    // A successful narrow run cannot establish that a previous full-run error
    // has been resolved. Preserve those errors until the next full run.
    let previousProblems: string[] = [];
    let previousCatalogFailed = 0;
    let previousDraftProblems: SyncOutcome["draftProblems"];
    if (options.stockOnly) {
      const previous = await repo.getAppSetting(SYNC_LAST_KEY);
      if (previous) {
        try {
          const parsed = JSON.parse(previous) as { outcome?: Partial<SyncOutcome> };
          previousDraftProblems = parsed.outcome?.draftProblems;
          if (Array.isArray(parsed.outcome?.problems)) previousProblems = parsed.outcome.problems.filter((p): p is string => typeof p === "string");
          if (typeof parsed.outcome?.catalogFailed === "number") previousCatalogFailed = parsed.outcome.catalogFailed;
        } catch { /* Ignore an invalid saved status. */ }
      }
    }
    const savedOutcome = {
      ...outcome,
      draftProblems: outcome.draftProblems ?? previousDraftProblems,
      problems: [...new Set([...previousProblems, ...outcome.problems])],
      catalogFailed: Math.max(previousCatalogFailed, outcome.catalogFailed),
      // A push or catalog-only run cannot resolve an outstanding pull delay.
      retryAfterSeconds: outcome.retryAfterSeconds ?? (stockRetryAt ? Math.max(1, Math.ceil((stockRetryAt - Date.now()) / 1000)) : undefined),
    };
    const record = { at: outcome.at, outcome: savedOutcome, stockRetryAt: stockRetryAt || undefined };
    await repo.setAppSetting(SYNC_LAST_KEY, JSON.stringify(record));
    if ((!options.stockOnly || options.manual) && outcome.problems.length === 0 && outcome.catalogFailed === 0) {
      lastCatalogSuccess = Date.now();
    }
    bumpDataVersion();
    return outcome;
  } catch (err) {
    if (options.manual) throw err;
    console.warn("[auto-sync] Background sync error:", err);
    return null;
  } finally {
    try {
      await release?.();
    } finally {
      inFlightSync = false;
      setIsSyncing(false);
      flushQueuedSync();
    }
  }
}

/**
 * Trigger an immediate sync run debounced by 3 seconds.
 * Useful after ringing up a bill, editing an item, or auditing stock.
 */
export function triggerImmediateSync(catalog = false): void {
  if (isDemo()) return;
  if (!useAppStore.getState().autoSyncEnabled) return;
  catalogRequested ||= catalog;
  if (debounceTimer) clearTimeout(debounceTimer);
  debounceTimer = setTimeout(() => {
    debounceTimer = null;
    const kind = catalogRequested ? "catalog" : "stock";
    catalogRequested = false;
    requestBackgroundSync(kind);
  }, 3000);
}

/**
 * React hook mounted at application root to keep background auto-sync active.
 */
export function useAutoSync(): void {
  const autoSyncEnabled = useAppStore((s) => s.autoSyncEnabled);
  const setAutoSyncEnabled = useAppStore((s) => s.setAutoSyncEnabled);
  const booted = useAppStore((s) => s.booted);
  const intervalMin = useAppStore((s) => s.syncIntervalMin);
  const initialRunDone = useRef(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  // Do not start the timer until all persisted scopes and the interval are loaded.
  useEffect(() => {
    if (!booted || isDemo()) {
      setSettingsLoaded(false);
      return;
    }
    let cancelled = false;
    void Promise.all([
      isAutoSyncConfigured(),
      loadSyncSettings(),
      getRepository().getAppSetting(SYNC_LAST_KEY).catch(() => null),
    ]).then(([enabled, s, saved]) => {
      if (cancelled) return;
      if (enabled && saved && !stockRetryAt) {
        try {
          const retryAt = (JSON.parse(saved) as { stockRetryAt?: unknown }).stockRetryAt;
          if (typeof retryAt === "number" && Number.isFinite(retryAt) && retryAt > Date.now()) {
            scheduleStockRetry((retryAt - Date.now()) / 1000);
          }
        } catch { /* Ignore an invalid saved status. */ }
      }
      setAutoSyncEnabled(enabled);
      useAppStore.getState().setSyncIntervalMin(s.intervalMin);
      useAppStore.getState().setSyncDetails(s.details);
      useAppStore.getState().setSyncList(s.list);
      setSettingsLoaded(true);
    });
    return () => { cancelled = true; };
  }, [booted, setAutoSyncEnabled]);

  // Periodic interval loop
  useEffect(() => {
    if (!booted || !settingsLoaded || !autoSyncEnabled || !syncAvailable() || isDemo()) return;

    // Run initial sync after a short delay on startup
    let initialTimer: ReturnType<typeof setTimeout> | null = null;
    if (!initialRunDone.current) {
      initialTimer = setTimeout(() => {
        initialRunDone.current = true;
        requestBackgroundSync("full");
      }, 5000);
    }

    const reconnect = () => { if (currentToken()) void runAutoSync({}); };
    window.addEventListener("online", reconnect);
    // Coming back to Billing picks up listings added in the seller app meanwhile.
    const onVisible = () => {
      if (document.visibilityState === "visible" && currentToken()) requestBackgroundSync("full");
    };
    document.addEventListener("visibilitychange", onVisible);
    const interval = setInterval(() => {
      requestBackgroundSync("full");
    }, intervalMin * 60_000);

    return () => {
      if (initialTimer) clearTimeout(initialTimer);
      clearInterval(interval);
      window.removeEventListener("online", reconnect);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [booted, settingsLoaded, autoSyncEnabled, intervalMin]);
}
