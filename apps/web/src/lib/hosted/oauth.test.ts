// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MarketplaceError } from "@mytowncart-billing/connector-mytowncart";

const store = new Map<string, unknown>();
const mocks = vi.hoisted(() => ({
  loadConnection: vi.fn(),
  saveConnection: vi.fn(),
  bindCatalogShop: vi.fn(),
  dataOwner: vi.fn(),
  broadcastTabEvent: vi.fn(),
  connector: {
    registerOAuthClient: vi.fn(),
    buildOAuthAuthorizeUrl: vi.fn(),
    exchangeOAuthCode: vi.fn(),
    refreshOAuthToken: vi.fn(),
    revokeOAuthToken: vi.fn(),
    me: vi.fn(),
  },
}));

vi.mock("./idb", () => ({
  idbGet: async (k: string) => store.get(k),
  idbSet: async (k: string, v: unknown) => void store.set(k, v),
}));
vi.mock("../connection", () => ({
  bindCatalogShop: mocks.bindCatalogShop,
  loadConnection: mocks.loadConnection,
  saveConnection: mocks.saveConnection,
}));
vi.mock("../marketplace", () => ({
  MARKETPLACE_API_URL: "https://api.mytowncart.com/api/v1/integrations",
  getConnector: () => mocks.connector,
}));
vi.mock("./session", () => ({
  dataOwner: mocks.dataOwner,
}));
vi.mock("./tabSync", () => ({
  broadcastTabEvent: mocks.broadcastTabEvent,
}));

const { finishHostedOAuthCallback, refreshHostedToken } = await import("./oauth");

describe("hosted oauth", () => {
  const originalWindow = globalThis.window;

  function setLocation(search: string) {
    globalThis.window = {
      location: {
        href: `https://billing.mytowncart.com/${search}`,
        origin: "https://billing.mytowncart.com",
        pathname: "/",
        search,
        hash: "",
      },
      history: {
        replaceState: vi.fn(),
      },
    } as unknown as Window & typeof globalThis;
  }

  beforeEach(() => {
    store.clear();
    vi.clearAllMocks();
    mocks.connector.revokeOAuthToken.mockResolvedValue(undefined);
    mocks.dataOwner.mockResolvedValue(null);
  });

  afterEach(() => {
    globalThis.window = originalWindow;
  });

  it("ignores attacker-controlled error_description when state does not match pending", async () => {
    setLocation("?error=access_denied&error_description=Call+555-SCAM&state=forged");
    const res = await finishHostedOAuthCallback(null);
    expect(res).toEqual({
      ok: false,
      code: "invalid_state",
      message: "Sign-in session expired or did not match. Please try again.",
    });
  });

  it("honors error_description only when state matches a pending OAuth session", async () => {
    store.set("oauth.pending", {
      "valid-state": {
        state: "valid-state",
        codeVerifier: "verifier",
        clientId: "client-1",
        redirectUri: "https://billing.mytowncart.com/",
        createdAt: Date.now(),
      },
    });
    setLocation("?error=access_denied&error_description=User+denied&state=valid-state");
    const res = await finishHostedOAuthCallback(null);
    expect(res).toEqual({
      ok: false,
      code: "access_denied",
      message: "User denied",
    });
  });

  it("revokes newly issued token when required backup scope is missing", async () => {
    store.set("oauth.pending", {
      "s1": {
        state: "s1",
        codeVerifier: "v1",
        clientId: "client-1",
        redirectUri: "https://billing.mytowncart.com/",
        createdAt: Date.now(),
      },
    });
    setLocation("?code=c1&state=s1");
    mocks.connector.exchangeOAuthCode.mockResolvedValue({
      accessToken: "acc-1",
      refreshToken: "ref-1",
      expiresIn: 3600,
      scopes: ["products:write"],
    });

    const res = await finishHostedOAuthCallback(null);
    expect(res).toEqual({ ok: false, code: "missing_scope", message: "missing_scope" });
    expect(mocks.connector.revokeOAuthToken).toHaveBeenCalledWith({
      clientId: "client-1",
      token: "ref-1",
    });
  });

  it("revokes newly issued token when callback signs into a different shop", async () => {
    store.set("oauth.pending", {
      "s2": {
        state: "s2",
        codeVerifier: "v2",
        clientId: "client-1",
        redirectUri: "https://billing.mytowncart.com/",
        createdAt: Date.now(),
      },
    });
    setLocation("?code=c2&state=s2");
    mocks.connector.exchangeOAuthCode.mockResolvedValue({
      accessToken: "acc-2",
      refreshToken: "ref-2",
      expiresIn: 3600,
      scopes: ["backups:write"],
    });
    mocks.connector.me.mockResolvedValue({
      sellerId: "seller-other",
      sellerName: "Other Shop",
      sellerIsApproved: true,
    });
    mocks.dataOwner.mockResolvedValue("seller-original");

    const res = await finishHostedOAuthCallback(null);
    expect(res).toEqual({ ok: false, otherShop: true });
    expect(mocks.connector.revokeOAuthToken).toHaveBeenCalledWith({
      clientId: "client-1",
      token: "ref-2",
    });
  });

  it("propagates transient 5xx/network refresh errors and returns false on invalid_grant", async () => {
    const stored = {
      token: "old_access",
      refreshToken: "ref_old",
      clientId: "client-1",
      expiresAt: Date.now() - 1000,
      sellerName: "Shop",
      sellerIsApproved: true,
      scopes: ["backups:write"],
    };

    mocks.loadConnection.mockResolvedValueOnce(stored);
    mocks.connector.refreshOAuthToken.mockRejectedValueOnce(new MarketplaceError("server_error", "Bad Gateway", 502));
    await expect(refreshHostedToken("old_access")).rejects.toMatchObject({ code: "server_error", status: 502 });

    mocks.loadConnection.mockResolvedValueOnce(stored);
    mocks.connector.refreshOAuthToken.mockRejectedValueOnce(new MarketplaceError("network_error", "Offline", 0));
    await expect(refreshHostedToken("old_access")).rejects.toMatchObject({ code: "network_error", status: 0 });

    mocks.loadConnection.mockResolvedValueOnce(stored);
    mocks.connector.refreshOAuthToken.mockRejectedValueOnce(new MarketplaceError("invalid_grant", "Revoked", 400));
    expect(await refreshHostedToken("old_access")).toBe(false);
  });
});
