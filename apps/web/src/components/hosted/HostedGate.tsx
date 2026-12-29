// SPDX-License-Identifier: Apache-2.0
/**
 * Startup gate for the hosted web app (D13). Before the billing UI renders:
 * MyTownCart sign-in (mandatory) → when this browser is empty and the shop
 * has backups, restore the latest automatically with the key MyTownCart keeps
 * (or ask for the recovery key in private mode) → make sure a backup key
 * exists → app, with the automatic encrypted cloud backup running. Multiple
 * tabs are supported via record-level IndexedDB storage. A no-login demo
 * keeps nothing.
 */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { parseRecoveryKey } from "@mytowncart-billing/backup";
import { MarketplaceError, type CloudBackup } from "@mytowncart-billing/connector-mytowncart";
import { DEMO_OWNER_PIN, MemoryRepository, seedDemoData } from "@mytowncart-billing/storage";

import { t } from "../../i18n";
import {
  clearConnection,
  HOSTED_SIGNED_OUT_EVENT,
  loadConnection,
  markMarketplaceSessionExpired,
} from "../../lib/connection";
import { setRepository } from "../../lib/repository";
import { getConnector } from "../../lib/marketplace";
import {
  backupNow,
  downloadAndOpen,
  listWebBackups,
  requestPersistentStorage,
  startCloudBackupScheduler,
  useCloudBackupStatus,
} from "../../lib/hosted/cloudBackup";
import { ensureBackupKey, rememberRestoredKey, serverKeySetting, type KeyMode } from "../../lib/hosted/backupKey";
import { DESKTOP_DOWNLOAD_URL, isAndroidApp } from "../../lib/hosted/mode";
import {
  finishHostedOAuthCallback,
  hasOAuthCallback,
  startAndroidOAuthSignIn,
  startHostedOAuthSignIn,
} from "../../lib/hosted/oauth";
import { openPersistedRepository, writeRepositoryState, type PersistedRepository } from "../../lib/hosted/persistedRepository";
import {
  clearHostedBrowserData,
  getHostedRepository,
  isDemo,
  setDemo,
  setHostedRepository,
} from "../../lib/hosted/session";
import { broadcastTabEvent, subscribeTabEvents } from "../../lib/hosted/tabSync";
import { useAppStore } from "../../store/appStore";
import { LegalLinks } from "./LegalLinks";
import { RecoveryKeyConfirm } from "./RecoveryKeyConfirm";

const card =
  "bg-white rounded-2xl shadow-xl shadow-slate-900/[0.06] ring-1 ring-slate-200/80 p-7 sm:p-9 w-full max-w-[440px] space-y-5";
const btnPrimary =
  "w-full inline-flex items-center justify-center gap-2 rounded-xl bg-[#1D4ED8] px-4 py-3 text-sm font-semibold text-white shadow-sm shadow-blue-700/20 hover:bg-[#1E40AF] active:scale-[0.99] transition cursor-pointer disabled:bg-blue-300 disabled:shadow-none disabled:cursor-not-allowed";
const btnSecondary =
  "w-full inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 hover:border-slate-300 active:scale-[0.99] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed";
const inputCls =
  "mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-sm text-slate-900 placeholder:text-slate-400 focus:border-[#1D4ED8] focus:ring-2 focus:ring-blue-500/20 focus:outline-none transition";
const errorBox =
  "flex items-start gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-3 text-sm text-red-700";

type Phase =
  | { kind: "checking" }
  | { kind: "storage_failed" }
  | { kind: "signin"; error?: string }
  | { kind: "other_shop"; existingShopName?: string }
  | { kind: "backups_failed"; message: string }
  | { kind: "restoring" }
  | { kind: "restore"; backups: CloudBackup[]; mode: KeyMode | null; serverKey: Uint8Array | null }
  | { kind: "key_setup" }
  | { kind: "ready" }
  | { kind: "demo" };

function isAuthError(err: unknown): boolean {
  return err instanceof MarketplaceError && (err.code === "unauthorized" || err.code === "expired_token");
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function Spinner({ className = "h-4 w-4" }: { className?: string }) {
  return (
    <svg className={`${className} animate-spin`} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="3.5" />
      <path className="opacity-90" fill="currentColor" d="M4 12a8 8 0 018-8v3a5 5 0 00-5 5H4z" />
    </svg>
  );
}

function AlertIcon() {
  return (
    <svg className="h-4 w-4 shrink-0 mt-0.5 text-red-600" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
      <path
        fillRule="evenodd"
        d="M18 10a8 8 0 11-16 0 8 8 0 0116 0zm-8-5a.75.75 0 01.75.75v4.5a.75.75 0 01-1.5 0v-4.5A.75.75 0 0110 5zm0 10a1 1 0 100-2 1 1 0 000 2z"
        clipRule="evenodd"
      />
    </svg>
  );
}

function Screen({ children }: { children: ReactNode }) {
  return (
    <main className="min-h-screen bg-slate-50 bg-[radial-gradient(65%_45%_at_50%_0%,rgba(29,78,216,0.08),transparent)] flex flex-col items-center justify-center pt-[calc(3rem+env(safe-area-inset-top))] pb-[calc(3rem+env(safe-area-inset-bottom))] px-4 gap-7">
      <img
        src={`${import.meta.env.BASE_URL}brand/logo-full.svg`}
        alt="MyTownCart Billing"
        className="h-10 w-auto"
        data-testid="hosted-brand-logo"
      />
      <div className={card}>{children}</div>
    </main>
  );
}

function DownloadLink() {
  return (
    <div className="rounded-xl border border-slate-200/80 bg-slate-50/90 p-4 text-sm text-slate-600">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-white text-slate-600 ring-1 ring-slate-200/80">
          <svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <rect x="2" y="3" width="20" height="14" rx="2" />
            <path d="M8 21h8M12 17v4" />
          </svg>
        </span>
        <div className="min-w-0">
          <p className="text-xs leading-relaxed text-slate-600">{t("hosted.download_hint")}</p>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs">
            <a
              href={DESKTOP_DOWNLOAD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 font-semibold text-[#1D4ED8] hover:text-[#1E40AF] underline underline-offset-2 decoration-blue-200 hover:decoration-[#1D4ED8] transition-colors"
              data-testid="hosted-download-desktop"
            >
              {t("hosted.download_apps")}
            </a>
          </div>
        </div>
      </div>
    </div>
  );
}

export function HostedGate({ children }: { children: ReactNode }) {
  const [phase, setPhase] = useState<Phase>({ kind: "checking" });
  const phaseRef = useRef<Phase>(phase);
  phaseRef.current = phase;
  const persistedRef = useRef<PersistedRepository | null>(null);
  const freshRef = useRef(false);
  const autoRestoreTriedRef = useRef(false);
  const stopSchedulerRef = useRef<(() => void) | null>(null);
  const bootRunIdRef = useRef(0);

  const openOtherShop = useCallback(async () => {
    let existingShopName: string | undefined;
    try {
      const profile = await persistedRef.current?.repo.getShopProfile();
      if (profile?.name?.trim()) existingShopName = profile.name.trim();
    } catch {
      // Fall back to generic message if profile cannot be read.
    }
    setPhase({ kind: "other_shop", existingShopName });
  }, []);

  const boot = useCallback(async () => {
    const runId = ++bootRunIdRef.current;
    const isStale = () => bootRunIdRef.current !== runId;
    setPhase({ kind: "checking" });
    if (isDemo()) {
      const demo = new MemoryRepository();
      await seedDemoData(demo);
      const demoOwner = await demo.verifyPin(DEMO_OWNER_PIN);
      if (isStale()) return;
      setRepository(demo);
      if (demoOwner) {
        const store = useAppStore.getState();
        store.setCurrentUser(demoOwner);
        store.setLoginRequired(true);
        store.setIsLocked(false);
      }
      setPhase({ kind: "demo" });
      return;
    }
    // Ask the browser not to evict our data under storage pressure.
    void navigator.storage?.persist?.().catch(() => false);
    try {
      persistedRef.current ??= await openPersistedRepository();
    } catch {
      if (!isStale()) setPhase({ kind: "storage_failed" });
      return;
    }
    if (isStale()) return;
    const persisted = persistedRef.current;
    setRepository(persisted.repo);
    setHostedRepository(persisted);

    if (hasOAuthCallback()) {
      try {
        const result = await finishHostedOAuthCallback(persisted);
        if (isStale()) return;
        if (!result.ok) {
          if (result.otherShop) {
            await openOtherShop();
            return;
          }
          const msg =
            result.code === "missing_scope"
              ? t("hosted.signin_missing_scope")
              : t("hosted.signin_failed", { message: result.message });
          setPhase({ kind: "signin", error: msg });
          return;
        }
      } catch (err) {
        if (!isStale()) setPhase({ kind: "signin", error: t("hosted.signin_failed", { message: errorText(err) }) });
        return;
      }
    }

    const conn = await loadConnection({ force: true });
    if (!conn) {
      if (!isStale()) setPhase({ kind: "signin" });
      return;
    }
    if (isStale()) return;
    if ((await persisted.isEmpty()) && !freshRef.current) {
      if (isStale()) return;
      try {
        const backups = await listWebBackups();
        if (isStale()) return;
        if (backups.length > 0) {
          const server = await serverKeySetting();
          if (isStale()) return;
          const newest = backups[0]!;
          if (server?.key && !autoRestoreTriedRef.current) {
            // Managed key: bring the shop back with nothing to type.
            autoRestoreTriedRef.current = true;
            setPhase({ kind: "restoring" });
            const opened = await downloadAndOpen(newest.id, server.key);
            if (isStale()) return;
            if (opened.ok) {
              await writeRepositoryState(opened.state);
              await rememberRestoredKey(opened.key, "managed", true);
              window.location.reload();
              return;
            }
          }
          // Only prompt for a recovery key when the seller opted into private
          // mode (or a managed auto-restore failed). If no key was ever
          // escrowed on the server, continue cleanly with their MyTownCart
          // profile instead of trapping them on a key they never saw.
          if (server !== null) {
            setPhase({ kind: "restore", backups, mode: server.mode, serverKey: server.key });
            return;
          }
        }
      } catch (err) {
        if (isStale()) return;
        if (isAuthError(err)) {
          await clearConnection();
          broadcastTabEvent({ type: "signed_out" });
          return;
        }
        setPhase({ kind: "backups_failed", message: errorText(err) });
        return;
      }
    }
    try {
      if ((await ensureBackupKey()) === "private_setup") {
        if (!isStale()) setPhase({ kind: "key_setup" });
        return;
      }
    } catch (err) {
      if (isStale()) return;
      if (isAuthError(err)) {
        await clearConnection();
        broadcastTabEvent({ type: "signed_out" });
        return;
      }
      setPhase({ kind: "backups_failed", message: errorText(err) });
      return;
    }
    if (isStale()) return;
    // Hosted sign-in already knows the seller's shop profile from MyTownCart;
    // seed it directly so sellers land straight on the POS screen instead of
    // re-entering their shop name in the desktop SetupWizard.
    if (!(await persisted.repo.getShopProfile())) {
      let name = conn.sellerName.trim();
      let phone = "";
      let address = "";
      try {
        const me = await getConnector().me();
        if (isStale()) return;
        if (me.sellerName.trim()) name = me.sellerName.trim();
        if (me.sellerPhone) phone = me.sellerPhone.trim();
        if (me.sellerAddress) address = me.sellerAddress.trim();
      } catch {
        // Fall back to the signed-in seller name if /me/ is temporarily unreachable.
      }
      if (name) {
        await persisted.repo.saveShopProfile({
          name,
          gstEnabled: false,
          pricesIncludeTax: false,
          invoicePrefix: "INV-",
          address,
          phone,
          gstin: "",
          receiptFooter: "",
          lowStockThresholdMilli: 5000,
        });

      }
    }
    if (isStale()) return;
    if (!stopSchedulerRef.current) {
      stopSchedulerRef.current = await startCloudBackupScheduler(persisted, () => {
        // Mark the session expired instead of clearing & force-reloading all
        // tabs so an active POS checkout is never interrupted.
        markMarketplaceSessionExpired();
      });
    }
    void requestPersistentStorage();
    if (isStale()) return;
    setPhase({ kind: "ready" });
  }, [openOtherShop]);

  useEffect(() => {
    void boot();
    const onSignedOut = () => {
      bootRunIdRef.current++;
      stopSchedulerRef.current?.();
      stopSchedulerRef.current = null;
      setPhase({ kind: "signin" });
    };
    const stopTabEvents = subscribeTabEvents((msg) => {
      if (msg.type === "signed_out" || msg.type === "restored") {
        window.location.reload();
      } else if (msg.type === "signed_in" && phaseRef.current.kind === "signin") {
        void boot();
      } else if (msg.type === "token_refreshed") {
        void loadConnection({ force: true, sameShop: true });
      }
    });
    window.addEventListener(HOSTED_SIGNED_OUT_EVENT, onSignedOut);
    return () => {
      bootRunIdRef.current++;
      window.removeEventListener(HOSTED_SIGNED_OUT_EVENT, onSignedOut);
      stopTabEvents();
      stopSchedulerRef.current?.();
    };
  }, [boot]);

  switch (phase.kind) {
    case "checking":
      return (
        <main className="min-h-screen bg-slate-50 flex flex-col items-center justify-center gap-3 p-8 text-sm text-slate-600">
          <Spinner className="h-6 w-6 text-[#1D4ED8]" />
          <span>{t("common.loading")}</span>
        </main>
      );
    case "restoring":
      return (
        <Screen>
          <div className="flex items-center gap-3 text-sm text-slate-700" data-testid="hosted-auto-restoring">
            <Spinner className="h-5 w-5 shrink-0 text-[#1D4ED8]" />
            <span>{t("hosted.restoring_auto")}</span>
          </div>
        </Screen>
      );
    case "storage_failed":
      return (
        <Screen>
          <div className={errorBox} data-testid="hosted-storage-failed">
            <AlertIcon />
            <p>{t("hosted.storage_failed")}</p>
          </div>
        </Screen>
      );
    case "signin":
      return (
        <SignIn
          initialError={phase.error}
          persisted={persistedRef.current}
          onSignedIn={() => void boot()}
          onOtherShop={() => void openOtherShop()}
          onDemo={() => {
            setDemo(true);
            window.location.reload();
          }}
        />
      );
    case "other_shop":
      return (
        <OtherShopScreen
          existingShopName={phase.existingShopName}
          onRetry={() => setPhase({ kind: "signin" })}
        />
      );
    case "backups_failed":
      return (
        <Screen>
          <div className={errorBox}>
            <AlertIcon />
            <p>{t("hosted.backups_failed", { message: phase.message })}</p>
          </div>
          <button type="button" className={btnPrimary} onClick={() => void boot()}>
            {t("hosted.retry")}
          </button>
        </Screen>
      );
    case "restore":
      return (
        <Restore
          backups={phase.backups}
          mode={phase.mode}
          serverKey={phase.serverKey}
          onStartFresh={() => {
            freshRef.current = true;
            void boot();
          }}
        />
      );
    case "key_setup":
      return (
        <Screen>
          <RecoveryKeyConfirm
            title={t("hosted.key_title")}
            intro={t("hosted.key_intro")}
            onConfirmed={async (raw) => {
              await rememberRestoredKey(raw, "private", false);
              void boot();
            }}
          />
        </Screen>
      );
    case "demo":
      return (
        <>
          {children}
          <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:bottom-3 left-1/2 z-50 -translate-x-1/2 max-w-[calc(100%-1.5rem)] flex items-center gap-3 rounded-full bg-amber-100 border border-amber-300 px-4 py-2 text-sm text-amber-900 shadow" data-testid="hosted-demo-banner">
            <span>{t("hosted.demo_banner")}</span>
            <button
              type="button"
              className="font-semibold underline"
              onClick={() => {
                setDemo(false);
                window.location.reload();
              }}
            >
              {t("hosted.exit_demo")}
            </button>
          </div>
        </>
      );
    case "ready":
      return (
        <>
          {children}
          <BackupOverdueNotice />
        </>
      );
  }
}

function OtherShopScreen(props: { existingShopName?: string; onRetry: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const [clearing, setClearing] = useState(false);
  const [clearError, setClearError] = useState<string | null>(null);

  const handleClear = async () => {
    setClearing(true);
    setClearError(null);
    try {
      await clearHostedBrowserData();
    } catch (err) {
      setClearError(errorText(err));
      setClearing(false);
    }
  };

  return (
    <Screen>
      <div className={errorBox} data-testid="hosted-other-shop">
        <AlertIcon />
        <p>
          {props.existingShopName
            ? t("hosted.other_shop_named", { shop: props.existingShopName })
            : t("hosted.other_shop")}
        </p>
      </div>

      {!confirming ? (
        <div className="space-y-2.5">
          <button type="button" className={btnPrimary} onClick={props.onRetry}>
            {t("hosted.retry")}
          </button>
          <button
            type="button"
            className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-red-200 bg-white px-4 py-2.5 text-sm font-medium text-red-700 hover:bg-red-50 hover:border-red-300 active:scale-[0.99] transition cursor-pointer"
            data-testid="hosted-other-shop-clear"
            onClick={() => setConfirming(true)}
          >
            {t("hosted.other_shop_clear_btn")}
          </button>
        </div>
      ) : (
        <div className="space-y-3 rounded-xl border border-amber-200 bg-amber-50/70 p-4 text-sm text-amber-950" data-testid="hosted-other-shop-confirm-box">
          <p className="font-semibold">{t("hosted.other_shop_clear_title")}</p>
          <p className="text-xs leading-relaxed text-amber-900">
            {t("hosted.other_shop_clear_warning")}
          </p>
          {clearError ? <p className="text-xs text-red-700">{clearError}</p> : null}
          <div className="flex flex-col sm:flex-row gap-2 pt-1">
            <button
              type="button"
              className="flex-1 inline-flex items-center justify-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 active:scale-[0.99] transition cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              data-testid="hosted-other-shop-confirm"
              disabled={clearing}
              onClick={() => void handleClear()}
            >
              {clearing ? <Spinner className="h-4 w-4" /> : null}
              {clearing ? t("hosted.other_shop_clearing") : t("hosted.other_shop_clear_confirm")}
            </button>
            <button
              type="button"
              className="flex-1 inline-flex items-center justify-center rounded-xl border border-slate-200 bg-white px-4 py-2.5 text-sm font-medium text-slate-700 hover:bg-slate-50 transition cursor-pointer disabled:opacity-50"
              disabled={clearing}
              onClick={() => {
                setConfirming(false);
                setClearError(null);
              }}
            >
              {t("common.cancel")}
            </button>
          </div>
        </div>
      )}
    </Screen>
  );
}

function SignIn(props: {
  initialError?: string;
  persisted: PersistedRepository | null;
  onSignedIn: () => void;
  onOtherShop: () => void;
  onDemo: () => void;
}) {
  const [error, setError] = useState<string | null>(props.initialError ?? null);
  const [busy, setBusy] = useState(false);
  const androidApp = isAndroidApp();

  useEffect(() => {
    if (props.initialError) setError(props.initialError);
  }, [props.initialError]);

  const signIn = async () => {
    setError(null);
    setBusy(true);
    try {
      if (isAndroidApp()) {
        const res = await startAndroidOAuthSignIn(props.persisted);
        if (res.ok) {
          props.onSignedIn();
          return;
        }
        if (res.otherShop) {
          props.onOtherShop();
          return;
        }
        setError(
          res.code === "missing_scope"
            ? t("hosted.signin_missing_scope")
            : t("hosted.signin_failed", { message: res.message }),
        );
        setBusy(false);
        return;
      }
      await startHostedOAuthSignIn();
    } catch (err) {
      setError(t("hosted.signin_failed", { message: errorText(err) }));
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen grid lg:grid-cols-12 bg-slate-50">
      {/* Brand showcase panel (desktop) */}
      <aside className="hidden lg:flex lg:col-span-6 xl:col-span-7 relative overflow-hidden bg-gradient-to-br from-[#0F172A] via-[#172554] to-[#1D4ED8] text-white p-12 xl:p-16 flex-col justify-between">
        {/* Soft brand glow accents */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 -right-24 h-96 w-96 rounded-full bg-[#34D399]/15 blur-3xl"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -bottom-32 -left-24 h-96 w-96 rounded-full bg-sky-400/15 blur-3xl"
        />

        <div className="relative z-10">
          <span className="inline-flex items-center gap-2 rounded-full border border-white/15 bg-white/10 px-3.5 py-1 text-xs font-semibold tracking-wide text-emerald-200 backdrop-blur-sm">
            <span className="h-1.5 w-1.5 rounded-full bg-[#34D399]" />
            {t("hosted.signin_hero_badge")}
          </span>
        </div>

        <div className="relative z-10 max-w-xl space-y-8 my-auto py-8">
          <div className="space-y-4">
            <h2 className="text-3xl xl:text-4xl font-bold tracking-tight leading-[1.15] text-white">
              {t("hosted.signin_hero_title")}
            </h2>
            <p className="text-base leading-relaxed text-blue-100/85">
              {t("hosted.signin_hero_subtitle")}
            </p>
          </div>

          <ul className="space-y-4">
            <li className="flex items-start gap-3.5">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15 text-[#34D399]">
                <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M4 2v20l2-1 2 1 2-1 2 1 2-1 2 1 2-1 2 1V2l-2 1-2-1-2 1-2-1-2 1-2-1-2 1Z" />
                  <path d="M8 7h8M8 11h8M8 15h5" />
                </svg>
              </span>
              <div>
                <p className="text-sm font-semibold text-white">{t("hosted.signin_feat_pos_title")}</p>
                <p className="mt-0.5 text-sm text-blue-100/75">{t("hosted.signin_feat_pos_desc")}</p>
              </div>
            </li>
            <li className="flex items-start gap-3.5">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15 text-[#34D399]">
                <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
                  <path d="m9 12 2 2 4-4" />
                </svg>
              </span>
              <div>
                <p className="text-sm font-semibold text-white">{t("hosted.signin_feat_backup_title")}</p>
                <p className="mt-0.5 text-sm text-blue-100/75">{t("hosted.signin_feat_backup_desc")}</p>
              </div>
            </li>
            <li className="flex items-start gap-3.5">
              <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white/10 ring-1 ring-white/15 text-[#34D399]">
                <svg className="h-4.5 w-4.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
                  <path d="M3 3v5h5" />
                  <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
                  <path d="M16 16h5v5" />
                </svg>
              </span>
              <div>
                <p className="text-sm font-semibold text-white">{t("hosted.signin_feat_sync_title")}</p>
                <p className="mt-0.5 text-sm text-blue-100/75">{t("hosted.signin_feat_sync_desc")}</p>
              </div>
            </li>
          </ul>
        </div>

        <div className="relative z-10 flex items-center gap-2 text-xs text-blue-200/70">
          <svg className="h-3.5 w-3.5 text-[#34D399]" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
            <path
              fillRule="evenodd"
              d="M10 1a4.5 4.5 0 00-4.5 4.5V9H5a2 2 0 00-2 2v6a2 2 0 002 2h10a2 2 0 002-2v-6a2 2 0 00-2-2h-.5V5.5A4.5 4.5 0 0010 1zm3 8V5.5a3 3 0 10-6 0V9h6z"
              clipRule="evenodd"
            />
          </svg>
          <span>{t("hosted.signin_trust")}</span>
        </div>
      </aside>

      {/* Sign-in column */}
      <section className="col-span-12 lg:col-span-6 xl:col-span-5 flex flex-col items-center justify-center px-5 pt-[calc(2.5rem+env(safe-area-inset-top))] pb-[calc(2.5rem+env(safe-area-inset-bottom))] sm:px-8 bg-[radial-gradient(65%_40%_at_50%_0%,rgba(29,78,216,0.07),transparent)] lg:bg-none">
        <div className="w-full max-w-[440px] space-y-6">
          <div className="bg-white rounded-2xl shadow-xl shadow-slate-900/[0.06] ring-1 ring-slate-200/80 p-7 sm:p-9">
            <div className="mb-7">
              <img
                src={`${import.meta.env.BASE_URL}brand/logo-full.svg`}
                alt="MyTownCart Billing"
                className="h-10 w-auto"
                data-testid="hosted-brand-logo"
              />
            </div>

            <div className="space-y-2">
              <h1 className="text-2xl font-bold tracking-tight text-slate-900">{t("hosted.signin_title")}</h1>
              <p className="text-sm leading-relaxed text-slate-600">
                {t(androidApp ? "hosted.signin_intro_android" : "hosted.signin_intro")}
              </p>
            </div>

            {error ? (
              <div className={`${errorBox} mt-5`} data-testid="hosted-signin-error">
                <AlertIcon />
                <p>{error}</p>
              </div>
            ) : null}

            <div className="mt-6 space-y-3">
              <button
                type="button"
                className={btnPrimary}
                disabled={busy}
                onClick={() => void signIn()}
                data-testid="hosted-signin"
              >
                {busy ? (
                  <>
                    <Spinner className="h-4 w-4 text-white" />
                    <span>{t("hosted.signin_signing_in")}</span>
                  </>
                ) : (
                  <>
                    <span>{t("hosted.signin_button")}</span>
                    <svg className="h-4 w-4" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                      <path
                        fillRule="evenodd"
                        d="M3 10a.75.75 0 01.75-.75h10.638L10.23 5.29a.75.75 0 111.04-1.08l5.5 5.25a.75.75 0 010 1.08l-5.5 5.25a.75.75 0 11-1.04-1.08l4.158-3.96H3.75A.75.75 0 013 10z"
                        clipRule="evenodd"
                      />
                    </svg>
                  </>
                )}
              </button>

              {!androidApp ? (
                <>
                  <div className="relative flex items-center py-1">
                    <div className="flex-grow border-t border-slate-200" />
                    <span className="mx-3 shrink-0 text-xs font-medium uppercase tracking-wider text-slate-400">
                      {t("hosted.signin_or")}
                    </span>
                    <div className="flex-grow border-t border-slate-200" />
                  </div>

                  <button
                    type="button"
                    className={btnSecondary}
                    disabled={busy}
                    onClick={props.onDemo}
                    data-testid="hosted-demo"
                  >
                    {t("hosted.demo_button")}
                  </button>
                </>
              ) : null}
            </div>

            <div className="mt-5 flex items-center justify-center gap-1.5 text-xs text-slate-500 lg:hidden">
              <svg className="h-3.5 w-3.5 text-emerald-600" viewBox="0 0 20 20" fill="currentColor" aria-hidden="true">
                <path
                  fillRule="evenodd"
                  d="M10 1a4.5 4.5 0 00-4.5 4.5V9H5a2 2 0 00-2 2v6a2 2 0 002 2h10a2 2 0 002-2v-6a2 2 0 00-2-2h-.5V5.5A4.5 4.5 0 0010 1zm3 8V5.5a3 3 0 10-6 0V9h6z"
                  clipRule="evenodd"
                />
              </svg>
              <span>{t("hosted.signin_trust")}</span>
            </div>

            {!androidApp ? (
              <div className="mt-6">
                <DownloadLink />
              </div>
            ) : null}
          </div>

          <div className="px-2">
            <LegalLinks note centered />
          </div>
        </div>
      </section>
    </main>
  );
}

function Restore(props: {
  backups: CloudBackup[];
  mode: KeyMode | null;
  serverKey: Uint8Array | null;
  onStartFresh: () => void;
}) {
  const [selected, setSelected] = useState(props.backups[0]?.id ?? "");
  const [key, setKey] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const restore = async () => {
    setError(null);
    // Managed shops can restore with the key MyTownCart keeps; a typed key
    // (an older one the seller saved) wins when given.
    const useServerKey = key.trim() === "" && props.serverKey !== null;
    if (!useServerKey && parseRecoveryKey(key) === null) {
      setError(t("hosted.restore_bad_key"));
      return;
    }
    setBusy(true);
    try {
      const opened = await downloadAndOpen(selected, useServerKey ? props.serverKey! : key);
      if (!opened.ok) {
        setError(
          opened.error === "wrong_key" ? t("hosted.restore_wrong_key")
            : opened.error === "bad_key" ? t("hosted.restore_bad_key")
              : t("hosted.restore_corrupt"),
        );
        return;
      }
      await writeRepositoryState(opened.state);
      // Managed shops hand the key to the server before the next backup; if
      // the server already holds a different one, that one is adopted then.
      await rememberRestoredKey(opened.key, props.mode ?? "managed", useServerKey);
      window.location.reload();
    } catch (err) {
      setError(t("hosted.backups_failed", { message: errorText(err) }));
    } finally {
      setBusy(false);
    }
  };

  const startFresh = () => {
    if (window.confirm(t("hosted.start_fresh_confirm"))) props.onStartFresh();
  };

  return (
    <Screen>
      <h1 className="text-xl font-bold tracking-tight text-slate-900">{t("hosted.restore_title")}</h1>
      <p className="text-sm leading-relaxed text-slate-600">
        {props.serverKey ? t("hosted.restore_auto_failed") : t("hosted.restore_intro")}
      </p>
      <label className="block">
        <span className="text-sm font-medium text-slate-700">{t("hosted.restore_pick")}</span>
        <select
          className="mt-1.5 w-full rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 text-sm text-slate-900 focus:border-[#1D4ED8] focus:ring-2 focus:ring-blue-500/20 focus:outline-none transition"
          value={selected}
          onChange={(e) => setSelected(e.target.value)}
          data-testid="hosted-restore-pick"
        >
          {props.backups.map((b) => (
            <option key={b.id} value={b.id}>
              {new Date(b.createdAt).toLocaleString()} · {Math.max(1, Math.round(b.sizeBytes / 1024))} KB
            </option>
          ))}
        </select>
      </label>
      <label className="block">
        <span className="text-sm font-medium text-slate-700">
          {props.serverKey ? t("hosted.restore_key_optional") : t("hosted.restore_key")}
        </span>
        <input
          className={inputCls}
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder="XXXX XXXX XXXX XXXX XXXX XXXX XXXX XXXX"
          autoComplete="off"
          spellCheck={false}
          data-testid="hosted-restore-key"
        />
      </label>
      {error ? (
        <div className={errorBox} data-testid="hosted-restore-error">
          <AlertIcon />
          <p>{error}</p>
        </div>
      ) : null}
      <div className="space-y-2.5 pt-1">
        <button type="button" className={btnPrimary} disabled={busy || !selected} onClick={() => void restore()} data-testid="hosted-restore">
          {busy ? (
            <>
              <Spinner className="h-4 w-4 text-white" />
              <span>{t("hosted.restoring")}</span>
            </>
          ) : (
            t("hosted.restore_button")
          )}
        </button>
        <button type="button" className={btnSecondary} disabled={busy} onClick={startFresh} data-testid="hosted-start-fresh">
          {t("hosted.start_fresh")}
        </button>
      </div>
    </Screen>
  );
}

/** Quiet unless the cloud copy is more than a day behind. */
function BackupOverdueNotice() {
  const status = useCloudBackupStatus();
  const [now, setNow] = useState(() => Date.now());
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 5 * 60_000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!status.pending) setDismissed(false);
  }, [status.pending]);

  if (dismissed || status.running || !status.pending || status.lastSuccessAt === null) return null;
  const hours = Math.floor((now - Date.parse(status.lastSuccessAt)) / 3_600_000);
  if (hours < 24) return null;

  const handleBackupNow = () => {
    const persisted = getHostedRepository();
    if (persisted) void backupNow(persisted);
  };

  return (
    <div
      role="alert"
      className="fixed left-3 right-3 bottom-[calc(4.25rem+env(safe-area-inset-bottom))] md:left-auto md:bottom-3 md:right-3 z-50 md:max-w-sm rounded-lg border border-red-300 bg-red-50 px-3.5 py-2.5 text-sm text-red-800 shadow-md flex items-start gap-2.5"
      data-testid="hosted-backup-overdue"
    >
      <div className="min-w-0 flex-1 space-y-1.5">
        <p>{t("hosted.backup_overdue", { hours })}</p>
        <button
          type="button"
          onClick={handleBackupNow}
          data-testid="hosted-backup-overdue-retry"
          className="text-xs font-semibold text-red-900 underline underline-offset-2 hover:text-red-950 cursor-pointer"
        >
          {t("hosted.backup_now")}
        </button>
      </div>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label={t("common.close")}
        data-testid="hosted-backup-overdue-dismiss"
        className="shrink-0 rounded p-1 text-red-700 hover:bg-red-100 hover:text-red-900 cursor-pointer"
      >
        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
        </svg>
      </button>
    </div>
  );
}
