// SPDX-License-Identifier: Apache-2.0
/**
 * Hosted web app mode (roadmap D2, D13): the same UI served as static files,
 * data in the browser's IndexedDB, MyTownCart sign-in mandatory, and an
 * automatic client-side-encrypted cloud backup. Chosen at build time with
 * `VITE_HOSTED=1` (`pnpm --filter @mytowncart-billing/web build:hosted` builds
 * with `--mode hosted`, which sets it in vite.config.ts), so
 * the desktop build, the LAN browser and the dev server are unchanged.
 */

const env = (import.meta as unknown as { env?: Record<string, string | boolean | undefined> }).env ?? {};

export function isHosted(): boolean {
  if (env.VITE_HOSTED !== "1") return false;
  // Never inside the desktop shell, even if a build flag leaked.
  return typeof window === "undefined" ||
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ === undefined;
}

interface CapacitorWindow {
  Capacitor?: {
    isNativePlatform?: () => boolean;
    getPlatform?: () => string;
  };
}

/** True when running inside the Capacitor Android APK (bundled `dist-android`). */
export function isAndroidApp(): boolean {
  if (typeof window !== "undefined") {
    const cap = (window as unknown as CapacitorWindow).Capacitor;
    if (cap?.isNativePlatform?.() && (cap.getPlatform?.() ?? "android") === "android") {
      return true;
    }
  }
  return env.VITE_ANDROID_APP === "1";
}

/** Client name the seller sees in MyTownCart's connected-apps list. */
export const HOSTED_CLIENT_NAME = "MyTownCart Billing (web)";

/** Dynamic client name matching backend `is_first_party_billing` prefix rules. */
export function hostedClientName(): string {
  return isAndroidApp() ? "MyTownCart Billing (android)" : HOSTED_CLIENT_NAME;
}

/** Marketing and download page on billing.mytowncart.com. */
export const BILLING_LANDING_URL = "https://billing.mytowncart.com/download/";

/** Plan & Billing management page on MyTownCart web. */
export const SELLER_BILLING_URL = "https://www.mytowncart.com/seller/billing";

/**
 * External web billing / upgrade links are allowed on Web and Desktop builds.
 * If a Play Store Android build flag (`VITE_PLAY_STORE=1`) is ever set, hide
 * external upgrade CTAs to stay compliant with Google Play Payments Policy.
 */
export function canShowExternalBilling(): boolean {
  return env.VITE_PLAY_STORE !== "1";
}

/** Where the "Download desktop & mobile app" buttons point. */
export const DESKTOP_DOWNLOAD_URL = "https://billing.mytowncart.com/download/#download";

/** MyTownCart's legal pages; they cover the billing app too. */
export const LEGAL_LINKS = {
  privacy: "https://www.mytowncart.com/privacy-policy",
  terms: "https://www.mytowncart.com/terms-of-service",
  grievance: "https://www.mytowncart.com/grievance-officer",
} as const;
