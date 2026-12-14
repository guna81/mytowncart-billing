// SPDX-License-Identifier: Apache-2.0
/**
 * Where the marketplace token lives. Inside the desktop shell it is written to
 * the OS keychain through the Rust `keychain_*` commands; a plain browser
 * (dev / Playwright) keeps it in memory only, so it never touches
 * localStorage or a log (§8.7).
 */
import type { ConnectionToken } from "@mytowncart-billing/connector-mytowncart";
import { getRepository, isInTauri, isLanServer } from "./repository";
import { lanConnection } from "./lanMarketplace";
import { isHosted } from "./hosted/mode";
import { hostedInvoke } from "./hosted/keystore";
import { idbSet } from "./hosted/idb";
import { isDemo } from "./hosted/session";

/** Fired in hosted mode when the token is cleared, so the sign-in gate shows. */
export const HOSTED_SIGNED_OUT_EVENT = "mtc:hosted-signed-out";

const KEYCHAIN_KEY = "mytowncart.integration";
export const HOSTED_OWNER_KEY = "owner.sellerId";

/** Browser store and the per-request token cache in one place. */
let current: ConnectionToken | null = null;
let loaded = false;

const sessionListeners = new Set<() => void>();

export function subscribeToMarketplaceSession(listener: () => void): () => void {
  sessionListeners.add(listener);
  return () => { sessionListeners.delete(listener); };
}

export function isMarketplaceSignedIn(): boolean {
  return current !== null;
}

/** MyTownCart rejected the saved session and it could not be renewed. */
let expired = false;

export function isMarketplaceSessionExpired(): boolean {
  return current !== null && expired;
}

/**
 * Keep the cached catalog and queued work, but tell the seller to sign in again:
 * background sync cannot send or receive anything until they do.
 */
export function markMarketplaceSessionExpired(): void {
  if (current === null || expired) return;
  expired = true;
  for (const listener of sessionListeners) listener();
}

function setCurrent(next: ConnectionToken | null): void {
  const wasSignedIn = isMarketplaceSignedIn();
  const wasExpired = isMarketplaceSessionExpired();
  // A new or renewed token is a working session again.
  if (next?.token !== current?.token) expired = false;
  current = next;
  loaded = true;
  if (wasSignedIn !== isMarketplaceSignedIn() || wasExpired !== isMarketplaceSessionExpired()) {
    for (const listener of sessionListeners) listener();
  }
}

async function invokeKeychain<T>(cmd: string, args: Record<string, unknown>): Promise<T> {
  // Hosted web app: the browser keystore (IndexedDB, sealed), not Tauri.
  if (isHosted()) return hostedInvoke<T>(cmd, args);
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

function parse(json: string | null): ConnectionToken | null {
  if (!json) return null;
  try {
    const parsed = JSON.parse(json) as Partial<ConnectionToken>;
    if (typeof parsed.token !== "string" || parsed.token === "") return null;
    return {
      token: parsed.token,
      ...(typeof parsed.sellerId === "string" ? { sellerId: parsed.sellerId } : {}),
      sellerName: typeof parsed.sellerName === "string" ? parsed.sellerName : "",
      sellerIsApproved: parsed.sellerIsApproved === true,
      scopes: Array.isArray(parsed.scopes) ? parsed.scopes.filter((s) => typeof s === "string") : [],
      ...(typeof parsed.refreshToken === "string" && parsed.refreshToken !== "" ? { refreshToken: parsed.refreshToken } : {}),
      ...(typeof parsed.expiresAt === "number" && Number.isFinite(parsed.expiresAt) ? { expiresAt: parsed.expiresAt } : {}),
      ...(typeof parsed.clientId === "string" && parsed.clientId !== "" ? { clientId: parsed.clientId } : {}),
    };
  } catch {
    return null;
  }
}

export async function loadConnection(opts?: { force?: boolean; sameShop?: boolean }): Promise<ConnectionToken | null> {
  if (isDemo()) {
    setCurrent(null);
    return null;
  }
  if (isLanServer()) {
    setCurrent(parse(await lanConnection("GET")));
    return current;
  }
  if (!isInTauri() && !isHosted()) return current;
  if (loaded && !opts?.force) return current;
  const previous = current;
  const stored = parse(await invokeKeychain<string | null>("keychain_get", { key: KEYCHAIN_KEY }));
  if (opts?.sameShop && isHosted()) {
    try {
      // Never hand out a credential that belongs to a different shop than this tab's data.
      const boundShop = await getRepository().getAppSetting("catalog.seller");
      const owner = previous?.sellerId ?? boundShop;
      if (stored && owner && stored.sellerId !== owner &&
          (stored.sellerId || stored.token !== previous?.token)) return null;
    } catch {
      return null;
    }
  }
  setCurrent(stored);
  return current;
}

export async function restoreCatalogConnection(): Promise<void> {
  if (isLanServer() || isDemo()) return;
  const token = await loadConnection();
  const repo = getRepository();
  const owner = await repo.getAppSetting("catalog.seller");
  if (token?.sellerId && owner && token.sellerId !== owner) {
    await clearConnection();
    return;
  }
  await repo.setAppSetting("catalog.connected", token ? "1" : "0");
}

/** Bind this install before enabling the connected catalog or any uploads. */
export async function bindCatalogShop(sellerId: string): Promise<void> {
  if (!sellerId?.trim()) throw new Error("MyTownCart could not verify the shop.");
  const repo = getRepository();
  const owner = await repo.getAppSetting("catalog.seller");
  if (owner && owner !== sellerId) {
    throw new Error("Billing is set up for a different MyTownCart shop. Sign in to that shop to resume.");
  }
  if (!owner) await repo.setAppSetting("catalog.seller", sellerId);
}

let sessionWrite: Promise<unknown> = Promise.resolve();

async function writeSession<T>(action: () => Promise<T>): Promise<T> {
  const locks = isHosted() && typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks?.request) return locks.request("mytowncart-billing-session-write", action);
  const result = sessionWrite.then(action);
  sessionWrite = result.catch(() => {});
  return result;
}

export function saveConnection(next: ConnectionToken): Promise<void>;
export function saveConnection(next: ConnectionToken, replacingToken: string): Promise<boolean>;
export function saveConnection(next: ConnectionToken, replacingToken?: string): Promise<void | boolean> {
  if (isDemo()) {
    return Promise.resolve(replacingToken !== undefined ? false : undefined);
  }
  return writeSession(async () => {
    if (replacingToken !== undefined &&
        (await loadConnection({ force: true, sameShop: true }))?.token !== replacingToken) return false;
    await persistConnection(next);
    if (replacingToken !== undefined) return true;
  });
}

async function persistConnection(next: ConnectionToken): Promise<void> {
  if (isHosted()) {
    const owner = await getRepository().getAppSetting("catalog.seller");
    if (owner && next.sellerId && owner !== next.sellerId) throw new Error("The active Billing shop changed.");
    if (next.sellerId) await idbSet(HOSTED_OWNER_KEY, next.sellerId);
  }
  if (isInTauri() || isHosted()) {
    await invokeKeychain<void>("keychain_set", { key: KEYCHAIN_KEY, value: JSON.stringify(next) });
  }
  const connecting = current === null;
  if (connecting && (isInTauri() || isHosted())) {
    await getRepository().setAppSetting("catalog.connected", "1");
  }
  setCurrent(next);
  if (connecting && (isInTauri() || isHosted())) window.dispatchEvent(new Event("online"));
}

export function clearConnection(): Promise<void> {
  if (isDemo()) {
    setCurrent(null);
    return Promise.resolve();
  }
  return writeSession(removeConnection);
}

async function removeConnection(): Promise<void> {
  if (isHosted() && current?.sellerId) {
    // A callback from a tab belonging to the previous shop cannot sign out
    // the new shop. This check runs under the session write lock.
    const stored = parse(await invokeKeychain<string | null>("keychain_get", { key: KEYCHAIN_KEY }));
    if (stored?.sellerId && stored.sellerId !== current.sellerId) {
      setCurrent(null);
      if (typeof window !== "undefined") window.dispatchEvent(new Event(HOSTED_SIGNED_OUT_EVENT));
      return;
    }
  }
  if (isLanServer()) await lanConnection("DELETE");
  if (isInTauri() || isHosted()) {
    await invokeKeychain<void>("keychain_delete", { key: KEYCHAIN_KEY });
  }
  setCurrent(null);
  if (isInTauri() || isHosted()) await getRepository().setAppSetting("catalog.connected", "0");
  if (isHosted() && typeof window !== "undefined") {
    window.dispatchEvent(new Event(HOSTED_SIGNED_OUT_EVENT));
  }
}

/** Token getter handed to the connector; null when disconnected. */
export function currentToken(): string | null {
  if (isDemo()) return null;
  return current?.token ?? null;
}

/** Reset in-memory cache for unit tests. */
export function _resetConnectionCacheForTest(): void {
  current = null;
  loaded = false;
  expired = false;
}
