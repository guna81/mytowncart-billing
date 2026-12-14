// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetConnectionCacheForTest,
  clearConnection,
  currentToken,
  loadConnection,
  isMarketplaceSessionExpired,
  isMarketplaceSignedIn,
  markMarketplaceSessionExpired,
  subscribeToMarketplaceSession,
  saveConnection,
} from "./connection";

const mockInvoke = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => mockInvoke(...args),
}));

describe("connection caching", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.restoreAllMocks();
    _resetConnectionCacheForTest();
    // Simulate Tauri environment
    globalThis.window = {
      __TAURI_INTERNALS__: {},
      dispatchEvent: () => true,
    } as unknown as Window & typeof globalThis;
  });

  afterEach(() => {
    globalThis.window = originalWindow;
    _resetConnectionCacheForTest();
  });

  it("queries the OS keychain only once when connection is found, then caches in memory", async () => {
    const fakeToken = {
      token: "secret-token-123",
      sellerName: "Test Shop",
      sellerIsApproved: true,
      scopes: ["read", "write"],
    };
    mockInvoke.mockResolvedValueOnce(JSON.stringify(fakeToken));

    // First load -> calls keychain
    const first = await loadConnection();
    expect(first).toEqual(fakeToken);
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(mockInvoke).toHaveBeenCalledWith("keychain_get", { key: "mytowncart.integration" });
    expect(currentToken()).toBe("secret-token-123");

    // Second load -> cached, does not call keychain again
    const second = await loadConnection();
    expect(second).toEqual(fakeToken);
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    // Forced reload -> queries keychain again
    mockInvoke.mockResolvedValueOnce(JSON.stringify(fakeToken));
    const third = await loadConnection({ force: true });
    expect(third).toEqual(fakeToken);
    expect(mockInvoke).toHaveBeenCalledTimes(2);
  });

  it("caches null result when no credential exists, preventing repeated keychain prompts", async () => {
    mockInvoke.mockResolvedValueOnce(null);

    // First load when not connected
    const first = await loadConnection();
    expect(first).toBeNull();
    expect(mockInvoke).toHaveBeenCalledTimes(1);

    // Second load -> should return cached null without calling keychain again
    const second = await loadConnection();
    expect(second).toBeNull();
    expect(mockInvoke).toHaveBeenCalledTimes(1);
    expect(currentToken()).toBeNull();
  });

  it("updates cache on saveConnection and clearConnection", async () => {
    mockInvoke.mockResolvedValue(undefined);

    const newToken = {
      token: "minted-token-456",
      sellerName: "New Shop",
      sellerIsApproved: true,
      scopes: ["pos"],
    };

    const states: boolean[] = [];
    const unsubscribe = subscribeToMarketplaceSession(() => states.push(isMarketplaceSignedIn()));
    await saveConnection(newToken);
    expect(currentToken()).toBe("minted-token-456");

    // Subsequent loadConnection should return new token without keychain_get
    const loaded = await loadConnection();
    expect(loaded).toEqual(newToken);
    expect(mockInvoke).not.toHaveBeenCalledWith("keychain_get", expect.anything());

    // Clear connection
    await clearConnection();
    expect(currentToken()).toBeNull();
    const afterClear = await loadConnection();
    expect(afterClear).toBeNull();
    expect(states).toEqual([true, false]);
    unsubscribe();
  });

  it("flags an expired session until a new token is saved, keeping the shop signed in", async () => {
    mockInvoke.mockResolvedValue(undefined);
    const base = { sellerName: "Shop", sellerIsApproved: true, scopes: ["catalog"] };
    markMarketplaceSessionExpired();
    expect(isMarketplaceSessionExpired()).toBe(false);
    await saveConnection({ ...base, token: "old-token" });
    const seen: boolean[] = [];
    const unsubscribe = subscribeToMarketplaceSession(() => seen.push(isMarketplaceSessionExpired()));
    markMarketplaceSessionExpired();
    markMarketplaceSessionExpired();
    expect(isMarketplaceSessionExpired()).toBe(true);
    expect(isMarketplaceSignedIn()).toBe(true);
    await saveConnection({ ...base, token: "new-token" });
    expect(isMarketplaceSessionExpired()).toBe(false);
    expect(seen).toEqual([true, false]);
    unsubscribe();
  });

  it("does not restore a session when an OAuth refresh completes after logout", async () => {
    mockInvoke.mockResolvedValue(undefined);
    const token = { token: "old-token", sellerName: "Shop", sellerIsApproved: true, scopes: [] };
    await saveConnection(token);
    await clearConnection();
    mockInvoke.mockClear();
    mockInvoke.mockResolvedValueOnce(null);
    await expect(saveConnection({ ...token, token: "refreshed-token" }, token.token)).resolves.toBe(false);
    expect(currentToken()).toBeNull();
    expect(mockInvoke).not.toHaveBeenCalledWith("keychain_set", expect.anything());
  });

  it("never reads, saves, or clears real credentials while in hosted demo mode", async () => {
    const storage = new Map<string, string>([["mtc.hosted.demo", "1"]]);
    const originalSessionStorage = globalThis.sessionStorage;
    Object.defineProperty(globalThis, "sessionStorage", {
      configurable: true,
      value: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => void storage.set(k, v),
        removeItem: (k: string) => void storage.delete(k),
      },
    });
    try {
      mockInvoke.mockClear();
      expect(await loadConnection()).toBeNull();
      expect(currentToken()).toBeNull();
      await saveConnection({ token: "demo-should-ignore", sellerName: "Shop", sellerIsApproved: true, scopes: [] });
      expect(currentToken()).toBeNull();
      await clearConnection();
      expect(mockInvoke).not.toHaveBeenCalled();
    } finally {
      Object.defineProperty(globalThis, "sessionStorage", {
        configurable: true,
        value: originalSessionStorage,
      });
    }
  });

});
