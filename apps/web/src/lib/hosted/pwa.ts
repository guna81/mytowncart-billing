// SPDX-License-Identifier: Apache-2.0
/**
 * PWA install, service-worker update, and offline state controller for the
 * hosted web app (VITE_HOSTED=1). Desktop and LAN builds never call initPwa().
 */
import { useSyncExternalStore } from "react";

import { isAndroidApp } from "./mode";

export interface BeforeInstallPromptEvent extends Event {
  readonly platforms?: string[];
  prompt(): Promise<void>;
  readonly userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

export interface PwaState {
  canInstall: boolean;
  isInstalled: boolean;
  isIosSafari: boolean;
  installDismissed: boolean;
  updateReady: boolean;
  updateChecking: boolean;
  isOnline: boolean;
}

const DISMISS_KEY = "mtc.pwa.install_dismissed_at";
const DISMISS_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const UPDATE_CHECK_MIN_INTERVAL_MS = 30 * 60 * 1000;

let initialized = false;
let deferredPrompt: BeforeInstallPromptEvent | null = null;
let swRegistration: ServiceWorkerRegistration | null = null;
let reloadingForUpdate = false;
let lastUpdateCheckAt = 0;

const listeners = new Set<() => void>();

function detectStandalone(): boolean {
  if (typeof window === "undefined") return false;
  const mq = window.matchMedia?.("(display-mode: standalone)")?.matches ?? false;
  const iosStandalone = (window.navigator as { standalone?: boolean }).standalone === true;
  return mq || iosStandalone;
}

export function detectIosSafari(ua?: string, maxTouchPoints?: number): boolean {
  if (typeof navigator === "undefined" && ua === undefined) return false;
  const userAgent = ua ?? navigator.userAgent;
  const touchPoints = maxTouchPoints ?? navigator.maxTouchPoints ?? 0;
  const isIosDevice =
    /iPad|iPhone|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && touchPoints > 1);
  if (!isIosDevice) return false;
  // Exclude non-Safari iOS browsers (Chrome, Firefox, Edge, Opera) which have their own menus.
  return /Safari/i.test(userAgent) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(userAgent);
}

function readDismissed(): boolean {
  try {
    const raw = window.localStorage.getItem(DISMISS_KEY);
    if (!raw) return false;
    const ts = Number(raw);
    if (!Number.isFinite(ts)) return false;
    return Date.now() - ts < DISMISS_TTL_MS;
  } catch {
    return false;
  }
}

let snapshot: PwaState = {
  canInstall: false,
  isInstalled: detectStandalone(),
  isIosSafari: detectIosSafari(),
  installDismissed: readDismissed(),
  updateReady: false,
  updateChecking: false,
  isOnline: typeof navigator === "undefined" ? true : navigator.onLine,
};

function updateSnapshot(patch: Partial<PwaState>): void {
  const next: PwaState = { ...snapshot, ...patch };
  const changed = (Object.keys(next) as (keyof PwaState)[]).some((k) => next[k] !== snapshot[k]);
  if (!changed) return;
  snapshot = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function getSnapshot(): PwaState {
  return snapshot;
}

export function usePwaState(): PwaState {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function watchRegistration(reg: ServiceWorkerRegistration): void {
  swRegistration = reg;
  if (reg.waiting && navigator.serviceWorker.controller) {
    updateSnapshot({ updateReady: true });
  }
  reg.addEventListener("updatefound", () => {
    const installing = reg.installing;
    if (!installing) return;
    installing.addEventListener("statechange", () => {
      if (installing.state === "installed" && navigator.serviceWorker.controller) {
        updateSnapshot({ updateReady: true });
      }
    });
  });
}

export function initPwa(): void {
  if (initialized || typeof window === "undefined") return;
  initialized = true;

  if (isAndroidApp()) {
    updateSnapshot({
      canInstall: false,
      isInstalled: true,
      isIosSafari: false,
      installDismissed: true,
      isOnline: navigator.onLine,
    });
    window.addEventListener("online", () => updateSnapshot({ isOnline: true }));
    window.addEventListener("offline", () => updateSnapshot({ isOnline: false }));
    return;
  }

  updateSnapshot({
    isInstalled: detectStandalone(),
    isIosSafari: detectIosSafari(),
    installDismissed: readDismissed(),
    isOnline: navigator.onLine,
  });

  window.addEventListener("beforeinstallprompt", (event) => {
    event.preventDefault();
    deferredPrompt = event as BeforeInstallPromptEvent;
    updateSnapshot({ canInstall: true });
  });

  window.addEventListener("appinstalled", () => {
    deferredPrompt = null;
    updateSnapshot({ canInstall: false, isInstalled: true });
  });

  const mq = window.matchMedia?.("(display-mode: standalone)");
  mq?.addEventListener?.("change", (e) => {
    updateSnapshot({ isInstalled: e.matches || detectStandalone() });
  });

  window.addEventListener("online", () => updateSnapshot({ isOnline: true }));
  window.addEventListener("offline", () => updateSnapshot({ isOnline: false }));

  if ("serviceWorker" in navigator && window.isSecureContext) {
    navigator.serviceWorker.addEventListener("controllerchange", () => {
      if (reloadingForUpdate) {
        reloadingForUpdate = false;
        window.location.reload();
      }
    });

    const register = () => {
      void navigator.serviceWorker
        .register("./sw.js")
        .then(async (own) => {
          watchRegistration(own);
          // The app used to live at /app/; drop that old worker so it stops serving a stale copy.
          for (const reg of await navigator.serviceWorker.getRegistrations()) {
            if (reg.scope !== own.scope) await reg.unregister();
          }
        })
        .catch((err) => console.warn("service worker:", err));
    };

    if (document.readyState === "complete") {
      register();
    } else {
      window.addEventListener("load", register, { once: true });
    }

    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "visible" || !swRegistration) return;
      const now = Date.now();
      if (now - lastUpdateCheckAt < UPDATE_CHECK_MIN_INTERVAL_MS) return;
      lastUpdateCheckAt = now;
      void swRegistration.update().catch(() => {});
    });
  }
}

export async function promptInstall(): Promise<"accepted" | "dismissed" | "unavailable"> {
  if (!deferredPrompt) return "unavailable";
  const promptEvent = deferredPrompt;
  deferredPrompt = null;
  updateSnapshot({ canInstall: false });
  try {
    await promptEvent.prompt();
    const choice = await promptEvent.userChoice;
    if (choice.outcome === "accepted") {
      updateSnapshot({ isInstalled: true });
      return "accepted";
    }
    return "dismissed";
  } catch {
    return "unavailable";
  }
}

export function dismissInstallBanner(): void {
  try {
    window.localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    /* storage unavailable */
  }
  updateSnapshot({ installDismissed: true });
}

export function applyPwaUpdate(): void {
  const waiting = swRegistration?.waiting;
  if (!waiting) {
    window.location.reload();
    return;
  }
  reloadingForUpdate = true;
  waiting.postMessage({ type: "SKIP_WAITING" });
}

export async function checkForPwaUpdate(): Promise<"update_ready" | "up_to_date" | "unsupported"> {
  if (!swRegistration) return "unsupported";
  updateSnapshot({ updateChecking: true });
  try {
    lastUpdateCheckAt = Date.now();
    await swRegistration.update();
    if (swRegistration.waiting) {
      updateSnapshot({ updateReady: true });
      return "update_ready";
    }
    return "up_to_date";
  } catch {
    return "unsupported";
  } finally {
    updateSnapshot({ updateChecking: false });
  }
}

/** Test-only reset helper. */
export function _resetPwaForTest(opts?: { registration?: ServiceWorkerRegistration | null }): void {
  initialized = false;
  deferredPrompt = null;
  swRegistration = opts?.registration ?? null;
  reloadingForUpdate = false;
  lastUpdateCheckAt = 0;
  snapshot = {
    canInstall: false,
    isInstalled: detectStandalone(),
    isIosSafari: detectIosSafari(),
    installDismissed: readDismissed(),
    updateReady: Boolean(opts?.registration?.waiting),
    updateChecking: false,
    isOnline: typeof navigator === "undefined" ? true : navigator.onLine,
  };
}
