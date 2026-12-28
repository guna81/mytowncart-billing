// SPDX-License-Identifier: Apache-2.0
import { canShowExternalBilling, isHosted, SELLER_BILLING_URL } from "../lib/hosted/mode";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import {
  groupMarketplaceCategories,
  suggestCategories,
  suggestCategoryForItem,
} from "@mytowncart-billing/core";
import {
  CLIENT_NAME,
  CONNECT_SCOPES,
  MarketplaceError,
  type ConnectionToken,
  type MarketplaceCategory,
  type MarketplaceProfile,
  type UpsertResult,
} from "@mytowncart-billing/connector-mytowncart";
import type { Category, Item } from "@mytowncart-billing/storage";
import { CloudBackupQuotaCard } from "../components/CloudBackupQuotaCard";
import { Modal, PageHeader } from "../components/ui";
import { t } from "../i18n";
import { assignMarketplaceCategory } from "../lib/categoryAssign";
import { triggerImmediateSync } from "../lib/autoSync";
import { bindCatalogShop, clearConnection, loadConnection, saveConnection } from "../lib/connection";
import { startDesktopOAuthSignIn } from "../lib/desktopOAuth";
import { signOutKeepingData, signOutRemovingData } from "../lib/hosted/session";
import { createAbortableConnector, getConnector } from "../lib/marketplace";
import { isInTauri, openReleasePage } from "../lib/tauri";
import { getRepository } from "../lib/repository";
import { useAppStore } from "../store/appStore";

type Phase = "boot" | "disconnected" | "connecting" | "connected";

const btnPrimary =
  "rounded bg-blue-600 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-700 disabled:bg-blue-300";
const btnSecondary = "rounded border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-50";

function errorText(err: unknown): string {
  if (err instanceof MarketplaceError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

/** Honest state for one upsert result, given where the item ended up. */
export function stateForResult(result: UpsertResult, storeApproved: boolean): string {
  if (result.status === "error") return "error";
  if (!storeApproved) return "pending_store_approval";
  // A billing-managed item with no image is published hidden (D9); the server
  // reports it as not visible, so mirror that rather than claiming "live".
  return result.visible ? "live" : "hidden";
}

function ConnectPanel({
  onConnected,
  onWaiting,
  onFailed,
  error,
  setError,
}: {
  onConnected(token: ConnectionToken): void;
  onWaiting(): void;
  onFailed(): void;
  error: string | null;
  setError(message: string | null): void;
}) {
  const [session, setSession] = useState<{ userCode: string; verificationUrl: string } | null>(null);
  const [ssoUrl, setSsoUrl] = useState<string | null>(null);
  const [ssoWaiting, setSsoWaiting] = useState(false);
  const [starting, setStarting] = useState(false);
  const cancelled = useRef(false);
  const ssoAbort = useRef<AbortController | null>(null);
  const deviceAbort = useRef<AbortController | null>(null);
  const desktopSso = isInTauri();

  // StrictMode mounts, unmounts, then remounts, so reset on mount or the flag stays true.
  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
      ssoAbort.current?.abort();
      deviceAbort.current?.abort();
    };
  }, []);

  const startSso = async () => {
    setError(null);
    setStarting(true);
    setSsoWaiting(true);
    setSsoUrl(null);
    onWaiting();
    const controller = new AbortController();
    ssoAbort.current = controller;
    const isActive = () => !cancelled.current && ssoAbort.current === controller && !controller.signal.aborted;
    try {
      const minted = await startDesktopOAuthSignIn({
        signal: controller.signal,
        onAuthorizeUrl: (url) => {
          if (isActive()) setSsoUrl(url);
        },
      });
      if (isActive()) onConnected(minted);
    } catch (err) {
      if (!isActive()) return;
      setStarting(false);
      setSsoWaiting(false);
      setSsoUrl(null);
      onFailed();
      const code = err instanceof MarketplaceError ? err.code : "";
      if (code === "access_denied") setError(t("mtc.denied"));
      else if (code === "expired_token") setError(t("mtc.expired"));
      else setError(t("mtc.connect_failed", { message: errorText(err) }));
    } finally {
      if (ssoAbort.current === controller) ssoAbort.current = null;
    }
  };

  const cancelSso = () => {
    ssoAbort.current?.abort();
    ssoAbort.current = null;
    setStarting(false);
    setSsoWaiting(false);
    setSsoUrl(null);
    onFailed();
  };

  const startDeviceCode = async () => {
    setError(null);
    setStarting(true);
    onWaiting();
    const controller = new AbortController();
    deviceAbort.current = controller;
    const isActive = () => !cancelled.current && deviceAbort.current === controller && !controller.signal.aborted;
    try {
      const connector = createAbortableConnector(controller.signal);
      const next = await connector.connect(CLIENT_NAME, [...CONNECT_SCOPES]);
      if (!isActive()) return;
      setSession({ userCode: next.userCode, verificationUrl: next.verificationUrl });
      await next.waitForApproval();
      const minted = connector.takeMintedToken();
      if (!minted) throw new Error("The marketplace did not issue a token.");
      if (!isActive()) return;
      const me = await connector.me(minted.token);
      if (!isActive()) return;
      await bindCatalogShop(me.sellerId);
      if (!isActive()) return;
      await saveConnection({ ...minted, sellerId: me.sellerId, sellerName: me.sellerName, sellerIsApproved: me.sellerIsApproved });
      if (isActive()) onConnected(minted);
    } catch (err) {
      if (!isActive()) return;
      setSession(null);
      setStarting(false);
      onFailed();
      const code = err instanceof MarketplaceError ? err.code : "";
      if (code === "access_denied") setError(t("mtc.denied"));
      else if (code === "expired_token") setError(t("mtc.expired"));
      else setError(t("mtc.connect_failed", { message: errorText(err) }));
    } finally {
      if (deviceAbort.current === controller) deviceAbort.current = null;
    }
  };

  return (
    <section className="rounded border border-gray-200 bg-white p-4" data-testid="mtc-connect">
      <p className="text-sm text-gray-700">{t("mtc.placeholder")}</p>
      <p className="mt-1 text-sm text-gray-500">{t("mtc.connect_intro")}</p>

      {ssoWaiting ? (
        <div className="mt-4 rounded bg-blue-50 p-3 space-y-2" data-testid="mtc-sso-waiting">
          <p className="text-sm text-gray-700">{t("mtc.sso_waiting")}</p>
          <div className="flex flex-wrap items-center gap-3">
            {ssoUrl ? (
              <a
                className="text-sm text-blue-700 underline"
                data-testid="mtc-sso-reopen"
                href={ssoUrl}
                target="_blank"
                rel="noreferrer"
                onClick={(e) => {
                  e.preventDefault();
                  void openReleasePage(ssoUrl).catch(() => {});
                }}
              >
                {t("mtc.sso_reopen")}
              </a>
            ) : null}
            <button
              type="button"
              className={btnSecondary}
              data-testid="mtc-sso-cancel"
              onClick={cancelSso}
            >
              {t("mtc.sso_cancel")}
            </button>
          </div>
        </div>
      ) : null}

      {session ? (
        <div className="mt-4 rounded bg-blue-50 p-3" data-testid="mtc-code-panel">
          <p className="text-sm text-gray-700">{t("mtc.connect_step")}</p>
          <p className="my-2 font-mono text-2xl font-bold tracking-widest" data-testid="mtc-user-code">
            {session.userCode}
          </p>
          <a
            className="text-sm text-blue-700 underline"
            data-testid="mtc-open-link"
            href={session.verificationUrl}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => {
              e.preventDefault();
              void openReleasePage(session.verificationUrl).catch(() => {});
            }}
          >
            {t("mtc.open_link")}
          </a>
          <p className="mt-2 text-sm text-gray-600">{t("mtc.waiting")}</p>
        </div>
      ) : null}

      {error ? (
        <p className="mt-3 text-sm text-red-600" data-testid="mtc-connect-error">
          {error}
        </p>
      ) : null}

      {!session && !ssoWaiting ? (
        desktopSso ? (
          <div className="mt-3 flex flex-col items-start gap-2">
            <button
              type="button"
              className={btnPrimary}
              data-testid="mtc-sso-start"
              disabled={starting}
              onClick={() => void startSso()}
            >
              {t("mtc.sso_signin")}
            </button>
            <button
              type="button"
              className="text-sm text-gray-600 underline hover:text-gray-900 disabled:opacity-50"
              data-testid="mtc-connect-code-fallback"
              disabled={starting}
              onClick={() => void startDeviceCode()}
            >
              {t("mtc.use_code_instead")}
            </button>
          </div>
        ) : (
          <button
            type="button"
            className={`${btnPrimary} mt-3`}
            data-testid="mtc-connect-start"
            disabled={starting}
            onClick={() => void startDeviceCode()}
          >
            {t("mtc.connect")}
          </button>
        )
      ) : null}
    </section>
  );
}

function CategoryMapping({
  categories,
  marketplace,
  onSave,
}: {
  categories: Category[];
  marketplace: MarketplaceCategory[];
  onSave(): void;
}) {
  const [draft, setDraft] = useState<Record<number, string>>(() =>
    Object.fromEntries(
      categories
        .filter((c) => c.marketplaceCategoryId !== null)
        .map((c) => [c.id, c.marketplaceCategoryId as string]),
    ),
  );
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // Add category modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [newCatName, setNewCatName] = useState("");
  const [newCatMarketplaceId, setNewCatMarketplaceId] = useState("");
  const [addError, setAddError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const newSuggestions = useMemo(() => {
    if (!newCatName.trim() || marketplace.length === 0) return [];
    return suggestCategories(newCatName.trim(), marketplace, 3);
  }, [newCatName, marketplace]);

  const save = async () => {
    setSaving(true);
    setSaved(false);
    const repo = getRepository();
    for (const category of categories) {
      const next = draft[category.id] || null;
      if (next !== category.marketplaceCategoryId) {
        await repo.setCategoryMarketplaceId(category.id, next);
      }
    }
    setSaving(false);
    setSaved(true);
    onSave();
  };

  const handleAddCategory = async () => {
    const trimmed = newCatName.trim();
    if (!trimmed) {
      setAddError(t("categories.name_required"));
      return;
    }
    if (categories.some((c) => c.name.toLowerCase() === trimmed.toLowerCase())) {
      setAddError(t("categories.name_exists"));
      return;
    }

    setAdding(true);
    setAddError(null);
    try {
      const repo = getRepository();
      const id = await repo.upsertCategory({ name: trimmed });
      if (newCatMarketplaceId) {
        await repo.setCategoryMarketplaceId(id, newCatMarketplaceId);
      }
      setShowAddModal(false);
      setNewCatName("");
      setNewCatMarketplaceId("");
      onSave();
    } catch (err) {
      setAddError(err instanceof Error ? err.message : String(err));
    } finally {
      setAdding(false);
    }
  };

  return (
    <section className="rounded-xl border border-gray-200 bg-white p-4" data-testid="mtc-mapping">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="font-semibold">{t("mtc.mapping")}</h2>
          <p className="mt-1 text-sm text-gray-500">{t("mtc.mapping_intro")}</p>
        </div>
        <button
          type="button"
          className="rounded border border-gray-300 bg-white px-3 py-1.5 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50"
          data-testid="mtc-mapping-add-btn"
          onClick={() => {
            setNewCatName("");
            setNewCatMarketplaceId("");
            setAddError(null);
            setShowAddModal(true);
          }}
        >
          + {t("mtc.mapping_add_category")}
        </button>
      </div>

      {categories.length === 0 ? (
        <div className="mt-4 rounded-lg border border-dashed border-gray-300 p-6 text-center">
          <p className="text-sm text-gray-500">{t("mtc.mapping_none")}</p>
          <button
            type="button"
            className={`${btnPrimary} mt-3`}
            data-testid="mtc-mapping-add-first-btn"
            onClick={() => {
              setNewCatName("");
              setNewCatMarketplaceId("");
              setAddError(null);
              setShowAddModal(true);
            }}
          >
            + {t("mtc.mapping_add_category")}
          </button>
        </div>
      ) : (
        <table className="mt-3 w-full text-sm">
          <tbody>
            {categories.map((category) => {
              const suggestions = suggestCategories(category.name, marketplace, 3);
              return (
                <tr key={category.id} className="border-t border-gray-100">
                  <td className="py-2 pr-4 font-medium">{category.name}</td>
                  <td className="py-2">
                    <select
                      className="w-full rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-900 shadow-2xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                      data-testid={`mtc-map-${category.id}`}
                      value={draft[category.id] ?? ""}
                      onChange={(e) => {
                        setSaved(false);
                        setDraft((d) => ({ ...d, [category.id]: e.target.value }));
                      }}
                    >
                      <option value="">{t("mtc.mapping_unmapped")}</option>
                      {marketplace.map((m) => (
                        <option key={m.id} value={m.id}>
                          {suggestions.some((s) => s.id === m.id)
                            ? `${m.name} (${t("mtc.mapping_suggested")})`
                            : m.name}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="mt-3 flex items-center gap-3">
        <button
          type="button"
          className={btnPrimary}
          data-testid="mtc-mapping-save"
          disabled={saving || categories.length === 0}
          onClick={() => void save()}
        >
          {t("mtc.mapping_save")}
        </button>
        {saved ? (
          <span className="text-sm text-green-700" data-testid="mtc-mapping-saved">
            {t("mtc.mapping_saved")}
          </span>
        ) : null}
      </div>

      {/* Add Category Modal */}
      <Modal
        isOpen={showAddModal}
        onClose={() => setShowAddModal(false)}
        title={t("categories.new_dialog_title")}
        dataTestId="mtc-add-category-modal"
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void handleAddCategory();
          }}
          className="space-y-4"
        >
          <div>
            <label className="block text-sm font-semibold text-gray-800 mb-1">
              {t("categories.name")} *
            </label>
            <input
              autoFocus
              className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm text-gray-900 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
              placeholder="e.g. Snacks, Beverages, Dairy"
              data-testid="mtc-new-cat-name"
              value={newCatName}
              onChange={(e) => {
                setNewCatName(e.target.value);
                setAddError(null);
              }}
            />
            {addError ? (
              <p className="mt-1 text-xs text-red-600 font-medium" data-testid="mtc-new-cat-error">
                {addError}
              </p>
            ) : null}
          </div>

          {marketplace.length > 0 ? (
            <div>
              <label className="block text-sm font-semibold text-gray-800 mb-1">
                {t("categories.marketplace_category")}
              </label>
              <select
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 shadow-2xs focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500"
                data-testid="mtc-new-cat-marketplace"
                value={newCatMarketplaceId}
                onChange={(e) => setNewCatMarketplaceId(e.target.value)}
              >
                <option value="">{t("categories.select_marketplace")}</option>
                {marketplace.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name}
                  </option>
                ))}
              </select>

              {newSuggestions.length > 0 && !newCatMarketplaceId ? (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs text-gray-600">
                  <span>Suggested:</span>
                  {newSuggestions.map((s) => (
                    <button
                      key={s.id}
                      type="button"
                      className="rounded bg-blue-50 px-2 py-0.5 text-blue-700 hover:bg-blue-100"
                      onClick={() => setNewCatMarketplaceId(s.id)}
                    >
                      + {s.name}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="mt-5 flex items-center justify-end gap-2 pt-2 border-t border-gray-100">
            <button
              type="button"
              className={btnSecondary}
              onClick={() => setShowAddModal(false)}
            >
              {t("common.cancel")}
            </button>
            <button
              type="submit"
              className={btnPrimary}
              disabled={adding}
              data-testid="mtc-new-cat-save"
            >
              {adding ? t("common.saving") : t("categories.add")}
            </button>
          </div>
        </form>
      </Modal>
    </section>
  );
}

export function MyTownCartScreen() {
  const dataVersion = useAppStore((s) => s.dataVersion);
  const bumpDataVersion = useAppStore((s) => s.bumpDataVersion);
  const sellerIsApproved = useAppStore((s) => s.sellerIsApproved);
  const setSellerIsApproved = useAppStore((s) => s.setSellerIsApproved);
  const applyMarketplaceAccount = useAppStore((s) => s.applyMarketplaceAccount);

  const [boundShop, setBoundShop] = useState(false);
  const [phase, setPhase] = useState<Phase>("boot");
  const [connectError, setConnectError] = useState<string | null>(null);
  const [profile, setProfile] = useState<MarketplaceProfile | null>(null);
  const [profileError, setProfileError] = useState<string | null>(null);
  const [marketplace, setMarketplace] = useState<MarketplaceCategory[] | null>(null);
  const [categories, setCategories] = useState<Category[]>([]);
  const [items, setItems] = useState<Item[]>([]);
  const [signingOut, setSigningOut] = useState<"keep" | "remove" | null>(null);
  const [signOutModalOpen, setSignOutModalOpen] = useState(false);
  const [signOutBackupFailed, setSignOutBackupFailed] = useState(false);
  const [signOutError, setSignOutError] = useState<string | null>(null);

  const loadLocal = useCallback(async () => {
    const repo = getRepository();
    setCategories(await repo.listCategories());
    setItems(await repo.listItems({ activeOnly: true }));
    setBoundShop(Boolean(await repo.getAppSetting("catalog.seller")));
  }, []);

  const loadRemote = useCallback(async (token: ConnectionToken) => {
    void token;
    const connector = getConnector();
    setProfileError(null);
    try {
      const me = await connector.me();
      setProfile(me);
      setSellerIsApproved(me.sellerIsApproved);
      applyMarketplaceAccount(me);
      setMarketplace(await connector.listCategories());
    } catch (err) {
      if (err instanceof MarketplaceError && (err.code === "unauthorized" || err.code === "expired_token")) {
        await clearConnection();
        setPhase("disconnected");
        setConnectError(t("mtc.expired"));
        return;
      }
      setProfileError(t("mtc.mapping_failed", { message: errorText(err) }));
    }
  }, [setSellerIsApproved, applyMarketplaceAccount]);

  useEffect(() => {
    void (async () => {
      try {
        const token = await loadConnection();
        await loadLocal();
        if (token) {
          setPhase("connected");
          await loadRemote(token);
        } else {
          setPhase("disconnected");
        }
      } catch (err) {
        setConnectError(t("mtc.connect_failed", { message: errorText(err) }));
        setPhase("disconnected");
      }
    })();
  }, [loadLocal, loadRemote]);

  useEffect(() => {
    void loadLocal();
  }, [dataVersion, loadLocal]);

  useEffect(() => {
    function updateOnline() {
      if (navigator.onLine && phase === "connected") {
        void loadConnection().then((token) => token && loadRemote(token));
      }
    }
    window.addEventListener("online", updateOnline);
    return () => {
      window.removeEventListener("online", updateOnline);
    };
  }, [loadRemote, phase]);


  const onConnected = async (token: ConnectionToken) => {
    setPhase("connected");
    await loadRemote(token);
    bumpDataVersion();
  };

  const disconnect = async () => {
    const conn = await loadConnection().catch(() => null);
    if (conn?.clientId) {
      const tokenToRevoke = conn.refreshToken || conn.token;
      if (tokenToRevoke) {
        await getConnector().revokeOAuthToken({ clientId: conn.clientId, token: tokenToRevoke }).catch(() => {});
      }
    }
    await clearConnection();
    setConnectError(null);
    bumpDataVersion();
    setProfile(null);
    applyMarketplaceAccount(null);
    setMarketplace(null);
    setPhase("disconnected");
  };

  // Hosted web app: revokes the token and reloads into the sign-in gate; shop data stays.
  const signOutKeep = async () => {
    setSigningOut("keep");
    setSignOutError(null);
    setSignOutBackupFailed(false);
    try {
      await signOutKeepingData();
    } catch (err) {
      setSignOutError(errorText(err));
      setSigningOut(null);
    }
  };

  // Hosted web app: backs up first (unless skipped), revokes token, and wipes browser data.
  const signOutRemove = async (skipBackup = false) => {
    setSigningOut("remove");
    setSignOutError(null);
    try {
      const res = await signOutRemovingData({ skipBackup });
      if (!res.ok && res.reason === "backup_failed") {
        setSignOutBackupFailed(true);
        setSigningOut(null);
      }
    } catch (err) {
      setSignOutError(errorText(err));
      setSigningOut(null);
    }
  };

  if (phase === "boot") {
    return <p className="text-sm text-gray-500">{t("common.loading")}</p>;
  }

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-24" data-testid="mtc-screen">
      <PageHeader title={t("mtc.title")} />

      {phase !== "connected" ? (
        <>
          {boundShop && <p role="status" className="text-sm">{t("mtc.signin_to_resume")}</p>}
          <ConnectPanel
            error={connectError}
            setError={setConnectError}
            onWaiting={() => setPhase("connecting")}
            onFailed={() => setPhase("disconnected")}
            onConnected={(token) => void onConnected(token)}
          />
        </>
      ) : (
        <>
          <section className="rounded border border-gray-200 bg-white p-4" data-testid="mtc-account">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold" data-testid="mtc-connected-as">
                  {t("mtc.connected_as", { name: profile?.sellerName ?? "" })}
                </p>
                <p
                  className={`mt-1 text-sm ${sellerIsApproved ? "text-green-700" : "text-amber-800"}`}
                  data-testid="mtc-store-status"
                >
                  {sellerIsApproved ? t("mtc.store_approved") : t("mtc.store_pending")}
                </p>
                {profile?.subscription ? (
                  <p
                    className="mt-1 flex flex-wrap items-center gap-2 text-xs text-gray-600"
                    data-testid="mtc-plus-status"
                  >
                    <span
                      className={
                        profile.subscription.active
                          ? "rounded-full bg-emerald-600 px-2 py-0.5 font-semibold text-white"
                          : "rounded-full bg-gray-100 px-2 py-0.5 font-medium text-gray-700"
                      }
                    >
                      {profile.subscription.active ? "Plus" : "Free plan"}
                    </span>
                    {profile.subscription.active && profile.subscription.expiresAt ? (
                      <span>
                        Valid until{" "}
                        {new Date(profile.subscription.expiresAt).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                        {profile.subscription.autoRenew ? " · Auto-renew ON" : ""}
                      </span>
                    ) : null}
                    {typeof profile.limits.backupDailyDays === "number" ? (
                      <span>
                        · Cloud backups: {profile.limits.backupDailyDays} daily copies
                      </span>
                    ) : null}
                  </p>
                ) : null}
              </div>
              {isHosted() ? (
                <button
                  type="button"
                  className={btnSecondary}
                  data-testid="hosted-sign-out"
                  disabled={signingOut !== null}
                  onClick={() => {
                    setSignOutError(null);
                    setSignOutBackupFailed(false);
                    setSignOutModalOpen(true);
                  }}
                >
                  {t("hosted.sign_out")}
                </button>
              ) : (
                <button
                  type="button"
                  className={btnSecondary}
                  data-testid="mtc-disconnect"
                  onClick={() => void disconnect()}
                >
                  {t("mtc.disconnect")}
                </button>
              )}
            </div>
            {signOutError ? <p className="mt-2 text-sm text-red-600">{signOutError}</p> : null}
            {profileError ? (
              <p className="mt-2 text-sm text-red-600" data-testid="mtc-profile-error">
                {profileError}
              </p>
            ) : null}
          </section>

          <CloudBackupQuotaCard />

          {profile?.subscription ? (
            <section
              className={`rounded border p-4 space-y-3 ${
                profile.subscription.active
                  ? "border-emerald-200 bg-emerald-50/40"
                  : "border-gray-200 bg-white"
              }`}
              data-testid="mtc-plan-card"
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold text-gray-900">Plan &amp; Billing</h2>
                    <span
                      className={
                        profile.subscription.active
                          ? "rounded-full bg-emerald-600 px-2 py-0.5 text-xs font-semibold text-white"
                          : "rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-700"
                      }
                    >
                      {profile.subscription.active ? "Plus" : "Free plan"}
                    </span>
                  </div>
                  <p className="text-xs text-gray-600">
                    {profile.subscription.active && profile.subscription.expiresAt
                      ? `Active until ${new Date(profile.subscription.expiresAt).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })} · ${profile.subscription.daysRemaining} ${
                          profile.subscription.daysRemaining === 1 ? "day" : "days"
                        } left${profile.subscription.autoRenew ? " · Auto-renew ON" : ""}`
                      : "Everyday POS billing, GST invoicing, and local backups stay free forever."}
                  </p>
                </div>

                {canShowExternalBilling() ? (
                  <a
                    href={SELLER_BILLING_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      if (isInTauri()) {
                        e.preventDefault();
                        void openReleasePage(SELLER_BILLING_URL);
                      }
                    }}
                    className={
                      profile.subscription.active
                        ? "rounded-lg border border-emerald-600 bg-white px-3.5 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-50 transition-colors"
                        : "rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 transition-colors"
                    }
                    data-testid="mtc-plan-billing-link"
                  >
                    {profile.subscription.active ? "Manage Plan & Billing →" : "Upgrade to Plus →"}
                  </a>
                ) : null}
              </div>

              {profile.subscription.expiringSoon ? (
                <p
                  className="rounded-md bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900"
                  data-testid="mtc-plan-expiring"
                >
                  Your Plus plan expires in {profile.subscription.daysRemaining}{" "}
                  {profile.subscription.daysRemaining === 1 ? "day" : "days"}. Renew on MyTownCart
                  to keep extended cloud backups and store insights active.
                </p>
              ) : null}

              <ul className="grid gap-1.5 text-xs text-gray-700 sm:grid-cols-3">
                <li className="flex items-start gap-1.5">
                  <span className="text-emerald-600 font-bold">✓</span>
                  <span>
                    {profile.limits.plusBackupDailyDays ?? 30} daily cloud restore points &amp;{" "}
                    {Math.round(
                      (profile.limits.plusBackupMaxTotalBytes ?? 100 * 1024 * 1024) /
                        (1024 * 1024),
                    )}{" "}
                    MB encrypted storage
                  </span>
                </li>
                <li className="flex items-start gap-1.5">
                  <span className="text-emerald-600 font-bold">✓</span>
                  <span>Store, product &amp; service views + buyer callback leads on MyTownCart</span>
                </li>
                <li className="flex items-start gap-1.5">
                  <span className="text-emerald-600 font-bold">✓</span>
                  <span>Sponsored placement in your local area directory &amp; search</span>
                </li>
              </ul>
            </section>
          ) : null}

          {marketplace !== null && (
            <>
              <CategoryMapping categories={categories} marketplace={marketplace}
                onSave={() => { bumpDataVersion(); triggerImmediateSync(true); }} />
              <DraftCategories items={items} categories={categories} marketplace={marketplace}
                onChanged={() => { bumpDataVersion(); triggerImmediateSync(true); }} />
            </>
          )}
        </>
      )}

      {isHosted() ? (
        <Modal
          isOpen={signOutModalOpen}
          onClose={() => {
            if (signingOut === null) setSignOutModalOpen(false);
          }}
          title={t("hosted.sign_out_title")}
          dataTestId="hosted-sign-out-modal"
        >
          <div className="space-y-4 text-sm text-gray-700">
            <p>{t("hosted.sign_out_intro")}</p>

            {signOutBackupFailed ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-950 space-y-2" data-testid="hosted-sign-out-backup-failed">
                <p className="font-semibold">{t("hosted.sign_out_backup_failed_title")}</p>
                <p>{t("hosted.sign_out_backup_failed_desc")}</p>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    className="rounded bg-red-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                    data-testid="hosted-sign-out-remove-anyway"
                    disabled={signingOut !== null}
                    onClick={() => void signOutRemove(true)}
                  >
                    {signingOut === "remove" ? t("hosted.sign_out_removing") : t("hosted.sign_out_remove_anyway")}
                  </button>
                  <button
                    type="button"
                    className={btnSecondary}
                    disabled={signingOut !== null}
                    onClick={() => setSignOutBackupFailed(false)}
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-2.5">
                <button
                  type="button"
                  className="w-full rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-left hover:bg-gray-50 disabled:opacity-50"
                  data-testid="hosted-sign-out-keep"
                  disabled={signingOut !== null}
                  onClick={() => void signOutKeep()}
                >
                  <div className="font-semibold text-gray-900">
                    {signingOut === "keep" ? t("hosted.signing_out") : t("hosted.sign_out_keep_btn")}
                  </div>
                  <div className="text-xs text-gray-500 mt-0.5">{t("hosted.sign_out_keep_desc")}</div>
                </button>

                <button
                  type="button"
                  className="w-full rounded-lg border border-red-200 bg-red-50/40 px-4 py-2.5 text-left hover:bg-red-50 disabled:opacity-50"
                  data-testid="hosted-sign-out-remove"
                  disabled={signingOut !== null}
                  onClick={() => void signOutRemove(false)}
                >
                  <div className="font-semibold text-red-700">
                    {signingOut === "remove" ? t("hosted.sign_out_removing") : t("hosted.sign_out_remove_btn")}
                  </div>
                  <div className="text-xs text-red-700/80 mt-0.5">{t("hosted.sign_out_remove_desc")}</div>
                </button>
              </div>
            )}

            {signOutError ? <p className="text-xs text-red-600">{signOutError}</p> : null}

            {!signOutBackupFailed ? (
              <div className="flex justify-end pt-1">
                <button
                  type="button"
                  className={btnSecondary}
                  disabled={signingOut !== null}
                  onClick={() => setSignOutModalOpen(false)}
                >
                  {t("common.cancel")}
                </button>
              </div>
            ) : null}
          </div>
        </Modal>
      ) : null}
    </div>
  );
}

function DraftCategories({ items, categories, marketplace, onChanged }: {
  items: readonly Item[];
  categories: readonly Category[];
  marketplace: readonly MarketplaceCategory[];
  onChanged(): void;
}) {
  const queue = items.filter((item) => item.publishState === "queued" &&
    !categories.some((category) => category.id === item.categoryId &&
      (marketplace.some((remote) => category.marketplaceCategoryId
        ? remote.id === category.marketplaceCategoryId
        : remote.name.toLowerCase().trim() === category.name.toLowerCase().trim()))));
  if (!queue.length) return null;
  const groups = groupMarketplaceCategories(marketplace);
  return (
    <section className="rounded border border-gray-200 bg-white p-4">
      <h2 className="font-semibold">{t("mtc.draft_categories")}</h2>
      <ul className="mt-2 space-y-3">
        {queue.map((item) => (
          <li key={item.id} className="flex flex-wrap items-center justify-between gap-2">
            <span>{item.name}</span>
            <CategoryPicker itemId={item.id} groups={groups}
              suggestion={suggestCategoryForItem(item.name, marketplace, [])}
              onPick={async (choice) => {
                await assignMarketplaceCategory(getRepository(), item, categories, choice);
                onChanged();
              }} />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Inline MyTownCart category choice for one item, with a one-click suggestion. */
function CategoryPicker({
  itemId,
  groups,
  suggestion,
  onPick,
}: {
  itemId: number;
  groups: ReturnType<typeof groupMarketplaceCategories>;
  suggestion: { id: string; name: string } | null;
  onPick(choice: { id: string; name: string }): void;
}) {
  const names = new Map(groups.flatMap((g) => g.options).map((o) => [o.id, o.name]));
  const pick = (id: string) => {
    const name = names.get(id);
    if (name !== undefined) onPick({ id, name });
  };
  return (
    <span className="inline-flex flex-wrap items-center justify-end gap-2">
      {suggestion ? (
        <button
          type="button"
          className="rounded border border-blue-200 bg-blue-50 px-2 py-0.5 text-xs text-blue-800 hover:bg-blue-100"
          data-testid={`mtc-suggest-${itemId}`}
          onClick={() => onPick(suggestion)}
        >
          {t("mtc.use_suggestion", { name: suggestion.name })}
        </button>
      ) : null}
      <select
        className="rounded-lg border border-amber-300 bg-white px-2 py-1 text-sm text-gray-900"
        data-testid={`mtc-pick-category-${itemId}`}
        value=""
        aria-label={t("mtc.pick_category")}
        onChange={(e) => pick(e.target.value)}
      >
        <option value="">{t("mtc.pick_category")}</option>
        {groups.map((g) => {
          const opts = g.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name}
            </option>
          ));
          return g.label === null ? opts : (
            <optgroup key={g.label} label={g.label}>
              {opts}
            </optgroup>
          );
        })}
      </select>
    </span>
  );
}
