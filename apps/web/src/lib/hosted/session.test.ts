// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PersistedRepository } from "./persistedRepository";

const idbClearAllSpy = vi.fn(async () => {});
const idbGetSpy = vi.fn(async (..._args: unknown[]) => undefined);
const resetDeviceKeyCacheSpy = vi.fn();
const clearConnectionSpy = vi.fn(async () => {});
const loadConnectionSpy = vi.fn(async () => ({
  token: "access-1",
  refreshToken: "refresh-1",
  clientId: "client-1",
  sellerId: "seller-1",
  sellerName: "Shop One",
  sellerIsApproved: true,
  scopes: ["catalog", "stock", "orders", "backups"],
  expiresAt: Date.now() + 60_000,
}));
const revokeOAuthTokenSpy = vi.fn(async (..._args: unknown[]) => {});
const backupNowSpy = vi.fn(async (..._args: unknown[]) => true);
const broadcastTabEventSpy = vi.fn();

vi.mock("./idb", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./idb")>();
  return {
    ...actual,
    idbClearAll: () => idbClearAllSpy(),
    idbGet: (...args: unknown[]) => idbGetSpy(...args),
  };
});

vi.mock("./keystore", () => ({
  resetDeviceKeyCache: () => resetDeviceKeyCacheSpy(),
}));

vi.mock("./cloudBackup", () => ({
  backupNow: (...args: unknown[]) => backupNowSpy(...args),
}));

vi.mock("./tabSync", () => ({
  broadcastTabEvent: (...args: unknown[]) => broadcastTabEventSpy(...args),
}));

vi.mock("../connection", () => ({
  HOSTED_OWNER_KEY: "owner.sellerId",
  clearConnection: () => clearConnectionSpy(),
  loadConnection: () => loadConnectionSpy(),
}));

vi.mock("../marketplace", () => ({
  getConnector: () => ({
    revokeOAuthToken: (...args: unknown[]) => revokeOAuthTokenSpy(...args),
  }),
}));

const {
  clearHostedBrowserData,
  getHostedRepository,
  setHostedRepository,
  signOutRemovingData,
} = await import("./session");

describe("hosted session data clearing", () => {
  const fakePersisted = {} as PersistedRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    backupNowSpy.mockResolvedValue(true);
    setHostedRepository(fakePersisted);
  });

  it("clearHostedBrowserData wipes IDB, resets caches, clears connection, and broadcasts signed_out", async () => {
    await clearHostedBrowserData({ reload: false });

    expect(idbClearAllSpy).toHaveBeenCalledTimes(1);
    expect(resetDeviceKeyCacheSpy).toHaveBeenCalledTimes(1);
    expect(clearConnectionSpy).toHaveBeenCalledTimes(1);
    expect(getHostedRepository()).toBeNull();
    expect(broadcastTabEventSpy).toHaveBeenCalledWith({ type: "signed_out" });
  });

  it("signOutRemovingData backs up first, then revokes token and wipes local data", async () => {
    const res = await signOutRemovingData({ reload: false });

    expect(res).toEqual({ ok: true });
    expect(backupNowSpy).toHaveBeenCalledWith(fakePersisted);
    expect(revokeOAuthTokenSpy).toHaveBeenCalledWith({
      clientId: "client-1",
      token: "refresh-1",
    });
    expect(idbClearAllSpy).toHaveBeenCalledTimes(1);
    expect(broadcastTabEventSpy).toHaveBeenCalledWith({ type: "signed_out" });
  });

  it("signOutRemovingData aborts without wiping when backup fails", async () => {
    backupNowSpy.mockResolvedValueOnce(false);

    const res = await signOutRemovingData({ reload: false });

    expect(res).toEqual({ ok: false, reason: "backup_failed" });
    expect(revokeOAuthTokenSpy).not.toHaveBeenCalled();
    expect(idbClearAllSpy).not.toHaveBeenCalled();
    expect(getHostedRepository()).toBe(fakePersisted);
  });

  it("signOutRemovingData with skipBackup skips backup and wipes local data", async () => {
    const res = await signOutRemovingData({ skipBackup: true, reload: false });

    expect(res).toEqual({ ok: true });
    expect(backupNowSpy).not.toHaveBeenCalled();
    expect(revokeOAuthTokenSpy).toHaveBeenCalledTimes(1);
    expect(idbClearAllSpy).toHaveBeenCalledTimes(1);
  });
});
