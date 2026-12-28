// SPDX-License-Identifier: Apache-2.0
/** Hosted-mode session state shared by the gate and the settings panel. */
import { clearConnection, HOSTED_OWNER_KEY, loadConnection } from "../connection";
import { getConnector } from "../marketplace";
import { backupNow } from "./cloudBackup";
import { idbClearAll, idbGet } from "./idb";
import { resetDeviceKeyCache } from "./keystore";
import { withTxLock, type PersistedRepository } from "./persistedRepository";
import { broadcastTabEvent } from "./tabSync";

const DEMO_FLAG = "mtc.hosted.demo";

let persisted: PersistedRepository | null = null;

export function setHostedRepository(next: PersistedRepository | null): void {
  persisted = next;
}

export function getHostedRepository(): PersistedRepository | null {
  return persisted;
}

export async function dataOwner(): Promise<string | null> {
  return (await idbGet<string>(HOSTED_OWNER_KEY)) ?? null;
}

export function isDemo(): boolean {
  try {
    return sessionStorage.getItem(DEMO_FLAG) === "1";
  } catch {
    return false;
  }
}

export function setDemo(on: boolean): void {
  try {
    if (on) sessionStorage.setItem(DEMO_FLAG, "1");
    else sessionStorage.removeItem(DEMO_FLAG);
  } catch {
    // Private mode without sessionStorage: demo simply ends on reload.
  }
}

async function revokeCurrentToken(): Promise<void> {
  const conn = await loadConnection().catch(() => null);
  if (conn?.clientId) {
    const tokenToRevoke = conn.refreshToken || conn.token;
    if (tokenToRevoke) {
      await getConnector().revokeOAuthToken({ clientId: conn.clientId, token: tokenToRevoke }).catch(() => {});
    }
  }
}

export async function signOutKeepingData(): Promise<void> {
  await revokeCurrentToken();
  await clearConnection();
  broadcastTabEvent({ type: "signed_out" });
  window.location.reload();
}

/**
 * Wipe all local hosted data (IndexedDB records, metadata, secrets, OAuth
 * cache, and shop owner binding) so another shop can sign in on this browser.
 */
export async function clearHostedBrowserData(options: { reload?: boolean } = {}): Promise<void> {
  const { reload = true } = options;
  await withTxLock(async () => {
    await idbClearAll();
  });
  resetDeviceKeyCache();
  await clearConnection().catch(() => {});
  setHostedRepository(null);
  broadcastTabEvent({ type: "signed_out" });
  if (reload) {
    window.location.reload();
  }
}

export type SignOutRemoveResult =
  | { ok: true }
  | { ok: false; reason: "backup_failed" };

/**
 * Sign out and wipe all local data for this shop from the browser.
 * Attempts a final cloud backup first unless `skipBackup` is true; if the
 * backup fails, aborts without wiping so the user can decide whether to
 * proceed anyway.
 */
export async function signOutRemovingData(
  options: { skipBackup?: boolean; reload?: boolean } = {},
): Promise<SignOutRemoveResult> {
  const { skipBackup = false, reload = true } = options;
  if (!skipBackup && persisted) {
    const backedUp = await backupNow(persisted);
    if (!backedUp) {
      return { ok: false, reason: "backup_failed" };
    }
  }
  await revokeCurrentToken();
  await clearHostedBrowserData({ reload });
  return { ok: true };
}
