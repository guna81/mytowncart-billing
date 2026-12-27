// SPDX-License-Identifier: Apache-2.0
/**
 * Thin typed wrappers around the desktop shell's Tauri commands.
 * The web UI never touches SQL or the keychain directly.
 */

export interface DbStatus {
  dbPath: string;
  schemaVersion: number;
  latestVersion: number;
  helloRows: number;
}

export interface HelloResult {
  helloRows: number;
}

export function isInTauri(): boolean {
  return (
    typeof window !== "undefined" &&
    (window as unknown as { __TAURI_INTERNALS__?: unknown })
      .__TAURI_INTERNALS__ !== undefined
  );
}

async function invokeCmd<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export function dbStatus(): Promise<DbStatus> {
  return invokeCmd<DbStatus>("db_status");
}

export function dbHello(): Promise<HelloResult> {
  return invokeCmd<HelloResult>("db_hello");
}

export function keychainSet(key: string, value: string): Promise<void> {
  return invokeCmd<void>("keychain_set", { key, value });
}

export function keychainGet(key: string): Promise<string | null> {
  return invokeCmd<string | null>("keychain_get", { key });
}

export function keychainDelete(key: string): Promise<void> {
  return invokeCmd<void>("keychain_delete", { key });
}

export interface LanServerStatus {
  running: boolean;
  port: number;
  urls: string[];
}

export function lanServerStatus(): Promise<LanServerStatus> {
  return invokeCmd<LanServerStatus>("lan_server_status");
}

export function lanServerStart(port: number): Promise<LanServerStatus> {
  return invokeCmd<LanServerStatus>("lan_server_start", { port });
}

export function lanServerStop(): Promise<LanServerStatus> {
  return invokeCmd<LanServerStatus>("lan_server_stop");
}

export function lanServerHasPassword(): Promise<boolean> {
  return invokeCmd<boolean>("lan_server_has_password");
}

export function lanServerSetPassword(password: string): Promise<void> {
  return invokeCmd<void>("lan_server_set_password", { password });
}

export function lanServerOpen(url: string): Promise<void> {
  return invokeCmd<void>("lan_server_open", { url });
}

export interface OAuthLoopbackStart {
  sessionId: string;
  redirectUri: string;
}

export interface OAuthLoopbackCallback {
  code: string | null;
  state: string | null;
  error: string | null;
  errorDescription: string | null;
}

export function oauthLoopbackStart(): Promise<OAuthLoopbackStart> {
  return invokeCmd<OAuthLoopbackStart>("oauth_loopback_start");
}

export function oauthLoopbackWait(sessionId: string): Promise<OAuthLoopbackCallback> {
  return invokeCmd<OAuthLoopbackCallback>("oauth_loopback_wait", { sessionId });
}

export function oauthLoopbackCancel(sessionId: string): Promise<void> {
  return invokeCmd<void>("oauth_loopback_cancel", { sessionId });
}

import { DOWNLOAD_PAGE_URL } from "./updateCheck";
export { DOWNLOAD_PAGE_URL };

export async function openReleasePage(url: string = DOWNLOAD_PAGE_URL): Promise<void> {
  if (isInTauri()) {
    const { openUrl } = await import("@tauri-apps/plugin-opener");
    await openUrl(url);
  } else if (typeof window !== "undefined") {
    window.open(url, "_blank", "noopener,noreferrer");
  }
}

export const openDownloadPage = openReleasePage;
