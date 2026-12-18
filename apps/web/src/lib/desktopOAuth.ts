// SPDX-License-Identifier: Apache-2.0
/**
 * Desktop OAuth 2.1 Authorization Code + PKCE SSO flow (RFC 8252 loopback).
 *
 * Opens the seller's default browser to MyTownCart's `/oauth/authorize/` page,
 * receives the authorization code on an ephemeral `127.0.0.1` callback server
 * owned by Tauri, exchanges it for access + rotating refresh tokens, and stores
 * them in the OS keychain.
 */
import {
  CLIENT_NAME,
  CONNECT_SCOPES,
  MarketplaceError,
  type ConnectionToken,
  type MarketplaceProfile,
} from "@mytowncart-billing/connector-mytowncart";
import { bindCatalogShop, clearConnection, loadConnection, saveConnection } from "./connection";
import { computeS256Challenge, generateRandomUrlSafe } from "./hosted/oauth";
import { getConnector } from "./marketplace";
import {
  oauthLoopbackCancel,
  oauthLoopbackStart,
  oauthLoopbackWait,
  openReleasePage,
} from "./tauri";

export interface DesktopOAuthOptions {
  signal?: AbortSignal;
  /** Called once the browser sign-in URL is ready (so the UI can offer a manual re-open link). */
  onAuthorizeUrl?: (url: string) => void;
}

function checkCancellation(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new Error("Sign-in was cancelled.");
}

// Finish (or roll back) a keychain write before another attempt can commit.
let connectionCommit: Promise<void> = Promise.resolve();

function commitSignIn(token: ConnectionToken, sellerId: string, signal: AbortSignal | undefined): Promise<void> {
  const commit = connectionCommit.then(async () => {
    checkCancellation(signal);
    const previous = await loadConnection();
    checkCancellation(signal);
    await bindCatalogShop(sellerId);
    checkCancellation(signal);
    await saveConnection(token);
    if (signal?.aborted) {
      if (previous) await saveConnection(previous);
      else await clearConnection();
      checkCancellation(signal);
    }
  });
  connectionCommit = commit.catch(() => {});
  return commit;
}

export async function startDesktopOAuthSignIn(
  options: DesktopOAuthOptions = {},
): Promise<ConnectionToken> {
  const { token, shop } = await verifyDesktopOAuthShop(options);
  await commitSignIn(token, shop.sellerId, options.signal);
  return token;
}

/** Verify a prospective shop without changing the active shop or session. */
async function verifyDesktopOAuthShop(
  options: DesktopOAuthOptions = {},
): Promise<{ token: ConnectionToken; shop: MarketplaceProfile }> {
  const { signal, onAuthorizeUrl } = options;
  checkCancellation(signal);

  const connector = getConnector();
  const { sessionId, redirectUri } = await oauthLoopbackStart();

  const onAbort = () => {
    void oauthLoopbackCancel(sessionId).catch(() => {});
  };
  signal?.addEventListener("abort", onAbort, { once: true });

  try {
    checkCancellation(signal);
    const { clientId } = await connector.registerOAuthClient(CLIENT_NAME, redirectUri);
    checkCancellation(signal);

    const state = generateRandomUrlSafe(24);
    const codeVerifier = generateRandomUrlSafe(32);
    const codeChallenge = await computeS256Challenge(codeVerifier);

    const authorizeUrl = connector.buildOAuthAuthorizeUrl({
      clientId,
      redirectUri,
      scopes: [...CONNECT_SCOPES, "backups"],
      state,
      codeChallenge,
    });
    checkCancellation(signal);
    onAuthorizeUrl?.(authorizeUrl);

    const [callback] = await Promise.all([
      oauthLoopbackWait(sessionId),
      openReleasePage(authorizeUrl),
    ]);
    checkCancellation(signal);

    if (callback.state === state && callback.error) {
      throw new MarketplaceError(
        callback.error,
        callback.errorDescription || callback.error,
        400,
      );
    }
    if (!callback.code || callback.state !== state) {
      throw new MarketplaceError(
        "invalid_state",
        "Sign-in session expired or did not match. Please try again.",
        400,
      );
    }

    const tokenRes = await connector.exchangeOAuthCode({
      clientId,
      code: callback.code,
      redirectUri,
      codeVerifier,
    });
    checkCancellation(signal);
    const expiresAt = Date.now() + tokenRes.expiresIn * 1000;
    const token: ConnectionToken = {
      token: tokenRes.accessToken,
      sellerName: "",
      sellerIsApproved: false,
      scopes: tokenRes.scopes,
      ...(tokenRes.refreshToken ? { refreshToken: tokenRes.refreshToken } : {}),
      expiresAt,
      clientId,
    };
    const me = await connector.me(token.token);
    token.sellerName = me.sellerName;
    token.sellerIsApproved = me.sellerIsApproved;
    token.sellerId = me.sellerId;
    checkCancellation(signal);
    return { token, shop: me };
  } catch (err) {
    void oauthLoopbackCancel(sessionId).catch(() => {});
    throw err;
  } finally {
    signal?.removeEventListener("abort", onAbort);
  }
}

let inflightRefresh: Promise<boolean> | null = null;

/**
 * Rotate the desktop OAuth refresh token safely on 401.
 * Static device-code tokens (no refreshToken) return `false` unchanged.
 */
export function refreshDesktopToken(failedToken: string | null): Promise<boolean> {
  if (!inflightRefresh) {
    inflightRefresh = runRefreshDesktopToken(failedToken).finally(() => {
      inflightRefresh = null;
    });
  }
  return inflightRefresh;
}

async function runRefreshDesktopToken(failedToken: string | null): Promise<boolean> {
  const stored = await loadConnection({ force: true });
  if (!stored) return false;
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
    return saved === true;
  } catch (err) {
    if (isPermanentOAuthRejection(err)) return false;
    throw err;
  }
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
