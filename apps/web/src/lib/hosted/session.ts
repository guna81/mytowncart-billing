// SPDX-License-Identifier: Apache-2.0
/** Hosted-mode session state shared by the gate and the settings panel. */
import { clearConnection, HOSTED_OWNER_KEY, loadConnection } from "../connection";
import { getConnector } from "../marketplace";
import { idbGet } from "./idb";
import type { PersistedRepository } from "./persistedRepository";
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

export async function signOutKeepingData(): Promise<void> {
  const conn = await loadConnection().catch(() => null);
  if (conn?.clientId) {
    const tokenToRevoke = conn.refreshToken || conn.token;
    if (tokenToRevoke) {
      await getConnector().revokeOAuthToken({ clientId: conn.clientId, token: tokenToRevoke }).catch(() => {});
    }
  }
  await clearConnection();
  broadcastTabEvent({ type: "signed_out" });
  window.location.reload();
}
