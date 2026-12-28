// SPDX-License-Identifier: Apache-2.0
/**
 * Hosted web OAuth 2.1 Authorization Code + PKCE sign-in and multi-tab-safe
 * refresh-token rotation.
 *
 * Flow:
 *   1. Register a public OAuth client (cached per API origin + redirect URI).
 *   2. Generate PKCE verifier/challenge (S256) + CSRF `state`, store in
 *      `sessionStorage`, and navigate this tab to `/oauth/authorize/`.
 *   3. MyTownCart redirects back to `redirectUri?code=...&state=...` (or
 *      `?error=...`).
 *   4. Exchange the code at `/oauth/token/`, verify required scopes, save the
 *      access + refresh tokens in IndexedDB, and strip query params from the URL.
 *   5. On 401, rotate the refresh token under a short Web Lock so concurrent
 *      tabs never race on the same rotating refresh token.
 */
import { MarketplaceError, scopeNames, type Scope } from "@mytowncart-billing/connector-mytowncart";

import {
  cancelLoopbackOAuth,
  closeExternalBrowser,
  openExternalBrowser,
  startLoopbackOAuth,
  waitLoopbackOAuth,
} from "../android/bridge";
import { bindCatalogShop, loadConnection, saveConnection } from "../connection";
import { getConnector, MARKETPLACE_API_URL } from "../marketplace";
import { idbGet, idbSet } from "./idb";
import { hostedClientName } from "./mode";
import type { PersistedRepository } from "./persistedRepository";
import { dataOwner } from "./session";
import { broadcastTabEvent } from "./tabSync";

const OAUTH_SCOPES: readonly Scope[] = ["catalog", "stock", "orders", "backups"];
const PENDING_IDB_KEY = "oauth.pending";
const PENDING_LOCK_NAME = "mytowncart-billing-oauth-pending";
const CLIENT_CACHE_KEY = "oauth.client";
const REFRESH_LOCK_NAME = "mytowncart-billing-token-refresh";
const PENDING_MAX_AGE_MS = 15 * 60_000;

interface PendingOAuth {
  state: string;
  codeVerifier: string;
  clientId: string;
  redirectUri: string;
  createdAt: number;
  purpose?: "signin" | "pin_reset";
}

type PendingOAuthMap = Record<string, PendingOAuth>;

interface CachedOAuthClient {
  apiBaseUrl: string;
  redirectUri: string;
  clientId: string;
}

export type OAuthCallbackResult =
  | { ok: true; pinsReset?: boolean }
  | { ok: false; otherShop: true }
  | { ok: false; otherShop?: false; code: string; message: string };

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function generateRandomUrlSafe(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

export async function computeS256Challenge(verifier: string): Promise<string> {
  const data = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return base64UrlEncode(new Uint8Array(digest));
}

/** Clean redirect URI for the current hosted app (no query string or hash). */
export function oauthRedirectUri(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

async function getOrRegisterClientId(redirectUri: string): Promise<string> {
  const cached = await idbGet<CachedOAuthClient>(CLIENT_CACHE_KEY);
  if (
    cached &&
    cached.apiBaseUrl === MARKETPLACE_API_URL &&
    cached.redirectUri === redirectUri &&
    typeof cached.clientId === "string" &&
    cached.clientId !== ""
  ) {
    return cached.clientId;
  }
  const { clientId } = await getConnector().registerOAuthClient(hostedClientName(), redirectUri);
  await idbSet(CLIENT_CACHE_KEY, {
    apiBaseUrl: MARKETPLACE_API_URL,
    redirectUri,
    clientId,
  } satisfies CachedOAuthClient);
  return clientId;
}

async function withPendingLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks?.request) {
    return locks.request(PENDING_LOCK_NAME, () => fn()) as unknown as Promise<T>;
  }
  return fn();
}

async function savePendingOAuth(pending: PendingOAuth): Promise<void> {
  await withPendingLock(async () => {
    const now = Date.now();
    const existing = (await idbGet<PendingOAuthMap>(PENDING_IDB_KEY)) ?? {};
    const next: PendingOAuthMap = {};
    for (const [key, entry] of Object.entries(existing)) {
      if (entry && typeof entry.createdAt === "number" && now - entry.createdAt <= PENDING_MAX_AGE_MS) {
        next[key] = entry;
      }
    }
    next[pending.state] = pending;
    await idbSet(PENDING_IDB_KEY, next);
  });
}

/**
 * Start the OAuth Authorization Code + PKCE sign-in by redirecting the current
 * tab to MyTownCart's `/oauth/authorize/` endpoint.
 */
export async function startHostedOAuthSignIn(opts?: { purpose?: "signin" | "pin_reset" }): Promise<void> {
  const redirectUri = oauthRedirectUri();
  const clientId = await getOrRegisterClientId(redirectUri);
  const state = generateRandomUrlSafe(24);
  const codeVerifier = generateRandomUrlSafe(32);
  const codeChallenge = await computeS256Challenge(codeVerifier);

  const pending: PendingOAuth = {
    state,
    codeVerifier,
    clientId,
    redirectUri,
    createdAt: Date.now(),
    ...(opts?.purpose ? { purpose: opts.purpose } : {}),
  };
  await savePendingOAuth(pending);

  const authorizeUrl = getConnector().buildOAuthAuthorizeUrl({
    clientId,
    redirectUri,
    scopes: OAUTH_SCOPES,
    state,
    codeChallenge,
  });
  window.location.assign(authorizeUrl);
}

let inflightCallback: Promise<OAuthCallbackResult> | null = null;

/** True when the current URL carries an OAuth callback response (or one is in flight). */
export function hasOAuthCallback(): boolean {
  if (inflightCallback !== null) return true;
  if (typeof window === "undefined") return false;
  const params = new URLSearchParams(window.location.search);
  return params.has("code") || params.has("error");
}

function stripOAuthParamsFromUrl(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete("code");
  url.searchParams.delete("state");
  url.searchParams.delete("error");
  url.searchParams.delete("error_description");
  const clean = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState({}, "", clean);
}

async function takePendingOAuth(state: string | null): Promise<PendingOAuth | null> {
  if (!state) return null;
  return withPendingLock(async () => {
    try {
      const existing = (await idbGet<PendingOAuthMap>(PENDING_IDB_KEY)) ?? {};
      const entry = existing[state];
      const now = Date.now();
      const next: PendingOAuthMap = {};
      for (const [key, item] of Object.entries(existing)) {
        if (key !== state && item && typeof item.createdAt === "number" && now - item.createdAt <= PENDING_MAX_AGE_MS) {
          next[key] = item;
        }
      }
      await idbSet(PENDING_IDB_KEY, next);
      if (
        !entry ||
        typeof entry.state !== "string" ||
        typeof entry.codeVerifier !== "string" ||
        typeof entry.clientId !== "string" ||
        typeof entry.redirectUri !== "string" ||
        typeof entry.createdAt !== "number"
      ) {
        return null;
      }
      if (now - entry.createdAt > PENDING_MAX_AGE_MS) return null;
      return entry;
    } catch {
      return null;
    }
  });
}

/**
 * Consume the OAuth callback query parameters, exchange the code for tokens,
 * verify scopes and shop ownership, and persist the connection.
 */
export function finishHostedOAuthCallback(
  persisted: PersistedRepository | null,
): Promise<OAuthCallbackResult> {
  if (!inflightCallback) {
    inflightCallback = runFinishHostedOAuthCallback(persisted).finally(() => {
      inflightCallback = null;
    });
  }
  return inflightCallback;
}

/**
 * Run OAuth Authorization Code + PKCE inside the Capacitor Android APK using
 * an ephemeral 127.0.0.1 loopback listener + Chrome Custom Tab (RFC 8252).
 */
export async function startAndroidOAuthSignIn(
  persisted: PersistedRepository | null,
  opts?: { purpose?: "signin" | "pin_reset" },
): Promise<OAuthCallbackResult> {
  const { redirectUri } = await startLoopbackOAuth();
  try {
    const clientId = await getOrRegisterClientId(redirectUri);
    const state = generateRandomUrlSafe(24);
    const codeVerifier = generateRandomUrlSafe(32);
    const codeChallenge = await computeS256Challenge(codeVerifier);

    await savePendingOAuth({
      state,
      codeVerifier,
      clientId,
      redirectUri,
      createdAt: Date.now(),
      ...(opts?.purpose ? { purpose: opts.purpose } : {}),
    });

    const authorizeUrl = getConnector().buildOAuthAuthorizeUrl({
      clientId,
      redirectUri,
      scopes: OAUTH_SCOPES,
      state,
      codeChallenge,
    });

    const callbackPromise = waitLoopbackOAuth();
    await openExternalBrowser(authorizeUrl);
    const cb = await callbackPromise;
    await closeExternalBrowser();

    return await completeOAuthParams(
      {
        code: cb.code ?? null,
        state: cb.state ?? null,
        error: cb.error ?? null,
        errorDescription: cb.errorDescription ?? null,
      },
      persisted,
    );
  } catch (err) {
    await cancelLoopbackOAuth().catch(() => {});
    await closeExternalBrowser().catch(() => {});
    throw err;
  }
}

async function runFinishHostedOAuthCallback(
  persisted: PersistedRepository | null,
): Promise<OAuthCallbackResult> {
  const params = new URLSearchParams(window.location.search);
  const errorParam = params.get("error");
  const errorDesc = params.get("error_description");
  const code = params.get("code");
  const state = params.get("state");

  // Always clean the URL immediately so a reload never replays the code.
  stripOAuthParamsFromUrl();
  return completeOAuthParams(
    { code, state, error: errorParam, errorDescription: errorDesc },
    persisted,
  );
}

async function completeOAuthParams(
  params: {
    code: string | null;
    state: string | null;
    error: string | null;
    errorDescription: string | null;
  },
  persisted: PersistedRepository | null,
): Promise<OAuthCallbackResult> {
  const { code, state, error: errorParam, errorDescription: errorDesc } = params;
  const pending = await takePendingOAuth(state);

  if (!pending || state !== pending.state) {
    return {
      ok: false,
      code: "invalid_state",
      message: "Sign-in session expired or did not match. Please try again.",
    };
  }
  if (errorParam) {
    return {
      ok: false,
      code: errorParam,
      message: errorDesc || (errorParam === "access_denied" ? "Connection was denied." : errorParam),
    };
  }
  if (!code) {
    return {
      ok: false,
      code: "invalid_state",
      message: "Sign-in session expired or did not match. Please try again.",
    };
  }

  const connector = getConnector();
  const tokenRes = await connector.exchangeOAuthCode({
    clientId: pending.clientId,
    code,
    redirectUri: pending.redirectUri,
    codeVerifier: pending.codeVerifier,
  });

  if (!scopeNames(["backups"]).every((s) => tokenRes.scopes.includes(s))) {
    const tokenToRevoke = tokenRes.refreshToken || tokenRes.accessToken;
    if (tokenToRevoke) {
      await connector.revokeOAuthToken({ clientId: pending.clientId, token: tokenToRevoke }).catch(() => {});
    }
    return { ok: false, code: "missing_scope", message: "missing_scope" };
  }

  const expiresAt = Date.now() + tokenRes.expiresIn * 1000;
  const me = await connector.me(tokenRes.accessToken);
  const token = {
    token: tokenRes.accessToken,
    sellerId: me.sellerId,
    sellerName: me.sellerName,
    sellerIsApproved: me.sellerIsApproved,
    scopes: tokenRes.scopes,
    refreshToken: tokenRes.refreshToken,
    expiresAt,
    clientId: pending.clientId,
  };
  const owner = await dataOwner();
  const catalogOwner = await persisted?.repo.getAppSetting("catalog.seller");
  if ((owner && owner !== me.sellerId) || (catalogOwner && catalogOwner !== me.sellerId)) {
    const tokenToRevoke = tokenRes.refreshToken || tokenRes.accessToken;
    if (tokenToRevoke) {
      await connector.revokeOAuthToken({ clientId: pending.clientId, token: tokenToRevoke }).catch(() => {});
    }
    return { ok: false, otherShop: true };
  }
  await bindCatalogShop(me.sellerId);
  await saveConnection(token);
  if (pending.purpose === "pin_reset" && persisted) {
    await persisted.repo.resetAllPins();
  }
  broadcastTabEvent({ type: "signed_in" });
  return { ok: true, ...(pending.purpose === "pin_reset" ? { pinsReset: true } : {}) };
}

let inTabRefresh: Promise<boolean> | null = null;

async function runWithRefreshLock(fn: () => Promise<boolean>): Promise<boolean> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  if (locks?.request) {
    return locks.request(REFRESH_LOCK_NAME, () => fn()) as unknown as Promise<boolean>;
  }
  if (!inTabRefresh) {
    inTabRefresh = fn().finally(() => {
      inTabRefresh = null;
    });
  }
  return inTabRefresh;
}

/**
 * Rotate the OAuth refresh token safely across tabs. Returns `true` if a fresh
 * access token is now stored (either rotated by this tab or by another tab
 * while we waited for the lock), or `false` if re-authentication is required.
 */
export async function refreshHostedToken(failedToken: string | null): Promise<boolean> {
  return runWithRefreshLock(async () => {
    const stored = await loadConnection({ force: true, sameShop: true });
    if (!stored) return false;
    // Another tab already rotated the token while we were waiting.
    if (
      failedToken !== null &&
      stored.token !== failedToken &&
      (!stored.expiresAt || stored.expiresAt > Date.now() + 30_000)
    ) {
      return true;
    }
    if (!stored.refreshToken || !stored.clientId) return false;
    try {
      const next = await getConnector().refreshOAuthToken({
        clientId: stored.clientId,
        refreshToken: stored.refreshToken,
      });
      const saved = await saveConnection({
        ...stored,
        token: next.accessToken,
        refreshToken: next.refreshToken ?? stored.refreshToken,
        expiresAt: Date.now() + next.expiresIn * 1000,
        scopes: next.scopes.length > 0 ? next.scopes : stored.scopes,
      }, stored.token);
      if (saved) broadcastTabEvent({ type: "token_refreshed" });
      return saved;
    } catch (err) {
      if (isPermanentOAuthRejection(err)) return false;
      throw err;
    }
  });
}

function isPermanentOAuthRejection(err: unknown): boolean {
  if (!(err instanceof MarketplaceError)) return false;
  if (
    err.code === "invalid_grant" ||
    err.code === "unauthorized" ||
    err.code === "expired_token" ||
    err.code === "invalid_client"
  ) {
    return true;
  }
  return err.status === 400 || err.status === 401;
}
