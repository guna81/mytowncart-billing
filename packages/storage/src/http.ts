// SPDX-License-Identifier: Apache-2.0
/**
 * HTTP repository adapter for MyTownCart Billing.
 * Used when running in a web browser connected to the desktop app's embedded LAN web server.
 * Proxies all repository calls to POST /api/invoke on the server.
 */

import { getSessionToken } from "./session";
import { TauriRepository, type InvokeFn } from "./tauri";

function getDefaultBaseUrl(): string {
  const g = globalThis as { location?: { origin?: string } };
  if (g.location?.origin) {
    return g.location.origin;
  }
  return "http://localhost:8080";
}

const KEY_STORAGE = "mtc.lan.key";

/** Remember the shop's LAN password on this device. */
export function rememberAccessKey(key: string): void {
  globalThis.localStorage?.setItem(KEY_STORAGE, key);
}

/** The shop's LAN password, as remembered on this device. */
export function resolveAccessKey(): string {
  try {
    return globalThis.localStorage?.getItem(KEY_STORAGE) ?? "";
  } catch {
    return "";
  }
}

export function createHttpInvoker(baseUrl?: string): InvokeFn {
  const resolvedBase = baseUrl || getDefaultBaseUrl();
  const accessKey = resolveAccessKey();
  return async <T>(cmd: string, args?: Record<string, unknown>): Promise<T> => {
    const res = await fetch(`${resolvedBase}/api/invoke`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-MTC-Key": accessKey,
        "X-MTC-Session": getSessionToken() ?? "",
      },
      body: JSON.stringify({ cmd, args: args ?? {} }),
    });
    // The password was changed on the shop computer: reload to ask for the new one.
    if (res.status === 401) globalThis.location?.reload?.();
    if (!res.ok) {
      const errText = await res.text();
      throw new Error(errText || `Server error (${res.status})`);
    }
    return (await res.json()) as T;
  };
}

export class HttpRepository extends TauriRepository {
  override readonly kind = "http" as const;

  constructor(baseUrl?: string) {
    super(createHttpInvoker(baseUrl));
  }

  override async resetAllPins(): Promise<void> {
    throw new Error("PIN reset is only allowed on the main terminal, not over LAN.");
  }
}
