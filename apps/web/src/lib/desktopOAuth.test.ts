// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarketplaceError } from "@mytowncart-billing/connector-mytowncart";

const mocks = vi.hoisted(() => ({
  oauthLoopbackStart: vi.fn(),
  oauthLoopbackWait: vi.fn(),
  oauthLoopbackCancel: vi.fn(),
  openReleasePage: vi.fn(),
  loadConnection: vi.fn(),
  clearConnection: vi.fn(),
  bindCatalogShop: vi.fn(),
  saveConnection: vi.fn(),
  connector: {
    registerOAuthClient: vi.fn(),
    buildOAuthAuthorizeUrl: vi.fn(),
    exchangeOAuthCode: vi.fn(),
    refreshOAuthToken: vi.fn(),
    me: vi.fn(),
  },
}));

vi.mock("./tauri", () => ({
  oauthLoopbackStart: mocks.oauthLoopbackStart,
  oauthLoopbackWait: mocks.oauthLoopbackWait,
  oauthLoopbackCancel: mocks.oauthLoopbackCancel,
  openReleasePage: mocks.openReleasePage,
}));

vi.mock("./connection", () => ({
  loadConnection: mocks.loadConnection,
  clearConnection: mocks.clearConnection,
  bindCatalogShop: mocks.bindCatalogShop,
  saveConnection: mocks.saveConnection,
}));

vi.mock("./marketplace", () => ({
  getConnector: () => mocks.connector,
}));

import { refreshDesktopToken, startDesktopOAuthSignIn } from "./desktopOAuth";

describe("desktopOAuth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.oauthLoopbackCancel.mockResolvedValue(undefined);
    mocks.openReleasePage.mockResolvedValue(undefined);
    mocks.loadConnection.mockResolvedValue(null);
    mocks.saveConnection.mockResolvedValue(undefined);
  });

  it("completes PKCE SSO via loopback and persists hydrated token", async () => {
    let capturedState = "";
    mocks.oauthLoopbackStart.mockResolvedValue({
      sessionId: "oauth_1",
      redirectUri: "http://127.0.0.1:51234/callback",
    });
    mocks.connector.registerOAuthClient.mockResolvedValue({ clientId: "client-1" });
    mocks.connector.buildOAuthAuthorizeUrl.mockImplementation((args: { state: string }) => {
      capturedState = args.state;
      return `https://api.mytowncart.com/oauth/authorize?state=${args.state}`;
    });
    mocks.oauthLoopbackWait.mockImplementation(async () => ({
      code: "auth-code-1",
      state: capturedState,
      error: null,
      errorDescription: null,
    }));
    mocks.connector.exchangeOAuthCode.mockResolvedValue({
      accessToken: "mtc_access",
      refreshToken: "mtr_refresh",
      expiresIn: 3600,
      scopes: ["products:write", "stock:write", "stock:read", "orders:read"],
    });
    mocks.connector.me.mockResolvedValue({
      sellerId: "s-1",
      sellerName: "GKS Mart",
      sellerIsApproved: true,
    });

    const urls: string[] = [];
    const token = await startDesktopOAuthSignIn({ onAuthorizeUrl: (u) => urls.push(u) });

    expect(urls).toHaveLength(1);
    expect(mocks.openReleasePage).toHaveBeenCalledWith(urls[0]);
    expect(token).toMatchObject({
      token: "mtc_access",
      refreshToken: "mtr_refresh",
      clientId: "client-1",
      sellerName: "GKS Mart",
      sellerIsApproved: true,
    });
    expect(mocks.saveConnection).toHaveBeenCalledOnce();
    expect(mocks.connector.me).toHaveBeenCalledWith("mtc_access");
  });

  it("does not save credentials when cancellation happens during the token exchange", async () => {
    const controller = new AbortController();
    let state = "";
    mocks.oauthLoopbackStart.mockResolvedValue({ sessionId: "oauth_3", redirectUri: "http://127.0.0.1:51236/callback" });
    mocks.connector.registerOAuthClient.mockResolvedValue({ clientId: "client-1" });
    mocks.connector.buildOAuthAuthorizeUrl.mockImplementation((args: { state: string }) => {
      state = args.state;
      return "https://api.mytowncart.com/oauth/authorize";
    });
    mocks.oauthLoopbackWait.mockImplementation(async () => ({ code: "code", state }));
    mocks.connector.exchangeOAuthCode.mockImplementationOnce(async () => {
      controller.abort();
      return { accessToken: "late_token", expiresIn: 3600, scopes: [] };
    });

    await expect(startDesktopOAuthSignIn({ signal: controller.signal })).rejects.toThrow("cancelled");
    expect(mocks.saveConnection).not.toHaveBeenCalled();
    expect(mocks.oauthLoopbackCancel).toHaveBeenCalledWith("oauth_3");
  });

  it("restores the previous connection if cancellation happens during the keychain write", async () => {
    const controller = new AbortController();
    let state = "";
    const previous = { token: "previous", sellerName: "Shop", sellerIsApproved: true, scopes: [] };
    mocks.loadConnection.mockResolvedValueOnce(previous);
    mocks.oauthLoopbackStart.mockResolvedValue({ sessionId: "oauth_4", redirectUri: "http://127.0.0.1:51237/callback" });
    mocks.connector.registerOAuthClient.mockResolvedValue({ clientId: "client-1" });
    mocks.connector.buildOAuthAuthorizeUrl.mockImplementation((args: { state: string }) => {
      state = args.state;
      return "https://api.mytowncart.com/oauth/authorize";
    });
    mocks.oauthLoopbackWait.mockImplementation(async () => ({ code: "code", state }));
    mocks.connector.exchangeOAuthCode.mockResolvedValueOnce({ accessToken: "next", expiresIn: 3600, scopes: [] });
    mocks.saveConnection.mockImplementationOnce(async () => { controller.abort(); });

    await expect(startDesktopOAuthSignIn({ signal: controller.signal })).rejects.toThrow("cancelled");
    expect(mocks.saveConnection).toHaveBeenLastCalledWith(previous);
  });

  it("rejects mismatched state and cancels loopback", async () => {
    mocks.oauthLoopbackStart.mockResolvedValue({
      sessionId: "oauth_2",
      redirectUri: "http://127.0.0.1:51235/callback",
    });
    mocks.connector.registerOAuthClient.mockResolvedValue({ clientId: "client-1" });
    mocks.connector.buildOAuthAuthorizeUrl.mockReturnValue("https://api.mytowncart.com/oauth/authorize");
    mocks.oauthLoopbackWait.mockResolvedValue({
      code: "auth-code-1",
      state: "wrong-state",
      error: null,
      errorDescription: null,
    });

    await expect(startDesktopOAuthSignIn()).rejects.toBeInstanceOf(MarketplaceError);
    expect(mocks.oauthLoopbackCancel).toHaveBeenCalledWith("oauth_2");
  });

  it("rotates refresh token on 401 and returns false for static device-code tokens", async () => {
    mocks.loadConnection.mockResolvedValueOnce({
      token: "static_token",
      sellerName: "Shop",
      sellerIsApproved: true,
      scopes: ["stock:write"],
    });
    expect(await refreshDesktopToken("static_token")).toBe(false);

    mocks.loadConnection.mockResolvedValueOnce({
      token: "old_access",
      refreshToken: "mtr_old",
      clientId: "client-1",
      expiresAt: Date.now() - 1000,
      sellerName: "Shop",
      sellerIsApproved: true,
      scopes: ["stock:write"],
    });
    mocks.connector.refreshOAuthToken.mockResolvedValue({
      accessToken: "new_access",
      refreshToken: "mtr_new",
      expiresIn: 3600,
      scopes: ["stock:write"],
    });
    mocks.saveConnection.mockResolvedValueOnce(true);
    expect(await refreshDesktopToken("old_access")).toBe(true);
    expect(mocks.saveConnection).toHaveBeenCalledWith(
      expect.objectContaining({ token: "new_access", refreshToken: "mtr_new" }),
      "old_access",
    );
  });

  it("propagates transient 5xx/network refresh errors and returns false on permanent 400 invalid_grant", async () => {
    const stored = {
      token: "old_access",
      refreshToken: "mtr_old",
      clientId: "client-1",
      expiresAt: Date.now() - 1000,
      sellerName: "Shop",
      sellerIsApproved: true,
      scopes: ["stock:write"],
    };

    mocks.loadConnection.mockResolvedValueOnce(stored);
    mocks.connector.refreshOAuthToken.mockRejectedValueOnce(new MarketplaceError("server_error", "Service Unavailable", 503));
    await expect(refreshDesktopToken("old_access")).rejects.toMatchObject({ code: "server_error", status: 503 });

    mocks.loadConnection.mockResolvedValueOnce(stored);
    mocks.connector.refreshOAuthToken.mockRejectedValueOnce(new MarketplaceError("network_error", "Offline", 0));
    await expect(refreshDesktopToken("old_access")).rejects.toMatchObject({ code: "network_error", status: 0 });

    mocks.loadConnection.mockResolvedValueOnce(stored);
    mocks.connector.refreshOAuthToken.mockRejectedValueOnce(new MarketplaceError("invalid_grant", "Revoked", 400));
    expect(await refreshDesktopToken("old_access")).toBe(false);
  });
});
