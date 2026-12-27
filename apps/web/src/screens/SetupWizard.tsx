// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";

import { MarketplaceError } from "@mytowncart-billing/connector-mytowncart";
import { t } from "../i18n";
import { startDesktopOAuthSignIn } from "../lib/desktopOAuth";
import { isHosted } from "../lib/hosted/mode";
import { getConnector } from "../lib/marketplace";
import { getRepository, isInTauri } from "../lib/repository";
import { processLogoFile, SHOP_LOGO_KEY } from "../lib/shopLogo";
import { lanServerSetPassword, lanServerStart } from "../lib/tauri";
import { useAppStore } from "../store/appStore";

/** First-run wizard (roadmap §8.8): on desktop, choose MyTownCart SSO or local-only setup. */
export function SetupWizard() {
  const setProfile = useAppStore((s) => s.setProfile);
  const setShopLogo = useAppStore((s) => s.setShopLogo);
  const setSellerIsApproved = useAppStore((s) => s.setSellerIsApproved);
  const desktop = isInTauri();

  const [mode, setMode] = useState<"choose" | "local">(() => (desktop ? "choose" : "local"));
  const [ssoState, setSsoState] = useState<"idle" | "waiting" | "importing">("idle");
  const [ssoUrl, setSsoUrl] = useState<string | null>(null);
  const [ssoError, setSsoError] = useState<string | null>(null);
  const ssoAbort = useRef<AbortController | null>(null);
  const cancelled = useRef(false);

  const [name, setName] = useState("");
  const [logo, setLogo] = useState<string | null>(null);
  const [gst, setGst] = useState(false);
  const [includeTax, setIncludeTax] = useState(true);
  const [prefix, setPrefix] = useState("INV-");
  const [enableLan, setEnableLan] = useState(false);
  const [lanPassword, setLanPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
      ssoAbort.current?.abort();
    };
  }, []);

  const continueWithMyTownCart = async () => {
    setSsoError(null);
    setSsoUrl(null);
    setSsoState("waiting");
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
      if (!isActive()) return;

      setSsoState("importing");
      const connector = getConnector();
      const repo = getRepository();

      let shopName = minted.sellerName.trim() || "My Shop";
      let shopPhone = "";
      let shopAddress = "";
      try {
        const me = await connector.me();
        if (!isActive()) return;
        if (me.sellerName.trim()) shopName = me.sellerName.trim();
        shopPhone = me.sellerPhone?.trim() ?? "";
        shopAddress = me.sellerAddress?.trim() ?? "";
        setSellerIsApproved(me.sellerIsApproved);
        useAppStore.getState().applyMarketplaceAccount(me);
      } catch {
        // Fall back to sellerName from OAuth token if /me/ is temporarily unreachable.
      }

      const profile = {
        name: shopName,
        gstEnabled: false,
        pricesIncludeTax: false,
        invoicePrefix: "INV-",
        address: shopAddress,
        phone: shopPhone,
        gstin: "",
        receiptFooter: "",
        lowStockThresholdMilli: 5000,
      };
      if (!isActive()) return;
      await repo.saveShopProfile(profile);
      if (!isActive()) return;
      setProfile({ ...profile, updatedAt: new Date().toISOString() });


    } catch (err) {
      if (!isActive()) return;
      setSsoState("idle");
      setSsoUrl(null);
      const code = err instanceof MarketplaceError ? err.code : "";
      if (code === "access_denied") setSsoError(t("mtc.denied"));
      else if (code === "expired_token") setSsoError(t("mtc.expired"));
      else setSsoError(t("mtc.connect_failed", { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      if (ssoAbort.current === controller) ssoAbort.current = null;
    }
  };

  const cancelSso = () => {
    ssoAbort.current?.abort();
    ssoAbort.current = null;
    setSsoState("idle");
    setSsoUrl(null);
  };

  if (mode === "choose") {
    return (
      <main className="min-h-screen bg-slate-50 bg-[radial-gradient(65%_45%_at_50%_0%,rgba(29,78,216,0.08),transparent)] flex flex-col items-center justify-center p-6 gap-7">
        <img
          src={`${import.meta.env.BASE_URL}brand/logo-full.svg`}
          alt="MyTownCart Billing"
          className="h-10 w-auto"
          data-testid="setup-brand-logo"
        />
        <div
          className="bg-white rounded-2xl shadow-xl shadow-slate-900/[0.06] ring-1 ring-slate-200/80 p-8 w-full max-w-md space-y-6"
          data-testid="setup-choose"
        >
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              {t("setup.choose_title")}
            </h1>
            <p className="text-sm text-slate-500 mt-1.5">{t("setup.choose_subtitle")}</p>
          </div>

          {ssoState !== "idle" ? (
            <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-5 space-y-3" data-testid="setup-sso-waiting">
              <div className="flex items-center gap-2.5">
                <span className="h-4 w-4 animate-spin rounded-full border-2 border-blue-600 border-t-transparent" />
                <p className="text-sm font-semibold text-blue-950">
                  {ssoState === "importing"
                    ? t("setup.continue_mtc_importing")
                    : t("setup.continue_mtc_waiting")}
                </p>
              </div>
              {ssoState === "waiting" ? (
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  {ssoUrl ? (
                    <a
                      href={ssoUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-xs font-medium text-blue-700 underline hover:text-blue-900"
                    >
                      {t("mtc.sso_reopen")}
                    </a>
                  ) : null}
                  <button
                    type="button"
                    onClick={cancelSso}
                    className="text-xs font-medium text-slate-600 hover:text-slate-900"
                  >
                    {t("common.cancel")}
                  </button>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="space-y-3">
              <button
                type="button"
                data-testid="setup-continue-mtc"
                onClick={() => void continueWithMyTownCart()}
                className="w-full rounded-xl bg-blue-600 px-4 py-3.5 text-left text-white shadow-sm hover:bg-blue-700 transition-colors"
              >
                <span className="block text-sm font-semibold">{t("setup.continue_mtc")}</span>
                <span className="mt-0.5 block text-xs text-blue-100">
                  {t("setup.continue_mtc_hint")}
                </span>
              </button>

              <button
                type="button"
                data-testid="setup-continue-local"
                onClick={() => {
                  setSsoError(null);
                  setMode("local");
                }}
                className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3.5 text-left text-slate-900 hover:bg-slate-50 transition-colors"
              >
                <span className="block text-sm font-semibold">{t("setup.continue_local")}</span>
                <span className="mt-0.5 block text-xs text-slate-500">
                  {t("setup.continue_local_hint")}
                </span>
              </button>
            </div>
          )}

          {ssoError ? (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700 break-words overflow-hidden" role="alert">
              {ssoError}
            </p>
          ) : null}

          <div className="border-t border-slate-100 pt-4 text-center">
            <Link
              to="/restore"
              className="text-xs font-medium text-blue-700 hover:underline"
              data-testid="setup-restore-link"
            >
              {t("backup.restore_from_setup")}
            </Link>
          </div>
        </div>
      </main>
    );
  }

  const onLogoChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const result = await processLogoFile(file);
    if (!result.ok) {
      if (result.error === "too_large") {
        setError(t("settings.logo_too_large"));
      } else if (result.error === "invalid_type") {
        setError(t("settings.logo_invalid_type"));
      } else {
        setError(t("common.error", { message: "Could not read logo image" }));
      }
      return;
    }
    setLogo(result.dataUrl ?? null);
    e.target.value = "";
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (name.trim() === "") {
      setError(t("setup.name_required"));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const profile = {
        name: name.trim(),
        gstEnabled: gst,
        pricesIncludeTax: gst ? includeTax : false,
        invoicePrefix: prefix.trim() || "INV-",
        address: "",
        phone: "",
        gstin: "",
        receiptFooter: "",
        lowStockThresholdMilli: 5000,
      };
      await getRepository().saveShopProfile(profile);
      if (logo) {
        await getRepository().setAppSetting(SHOP_LOGO_KEY, logo);
        setShopLogo(logo);
      }
      if (enableLan) {
        await getRepository().setAppSetting("lan.autostart", "true");
        await getRepository().setAppSetting("lan.port", "8080");
        // Without a password the server stays off; it can be set later in Settings.
        if (isInTauri() && lanPassword !== "") {
          await lanServerSetPassword(lanPassword);
          try {
            await lanServerStart(8080);
          } catch (e) {
            console.error("Failed to start LAN server on setup", e);
          }
        }
      }
      setProfile({ ...profile, updatedAt: new Date().toISOString() });
    } catch (err) {
      setError(t("common.error", { message: err instanceof Error ? err.message : String(err) }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <main className="min-h-screen bg-slate-50 bg-[radial-gradient(65%_45%_at_50%_0%,rgba(29,78,216,0.08),transparent)] flex flex-col items-center justify-start py-12 px-4 gap-6">
      <img
        src={`${import.meta.env.BASE_URL}brand/logo-full.svg`}
        alt="MyTownCart Billing"
        className="h-10 w-auto"
        data-testid="setup-brand-logo"
      />
      <form
        onSubmit={(e) => void submit(e)}
        className="bg-white rounded-2xl shadow-xl shadow-slate-900/[0.06] ring-1 ring-slate-200/80 p-8 w-full max-w-md space-y-5"
      >
        <div>
          {desktop ? (
            <button
              type="button"
              onClick={() => setMode("choose")}
              className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-slate-900"
              data-testid="setup-back"
            >
              ← {t("setup.back_to_choices")}
            </button>
          ) : null}
          <h1 className="text-xl font-bold">{t("setup.title")}</h1>
          <p className="text-sm text-gray-500 mt-1">{t("setup.subtitle")}</p>
          {desktop ? (
            <Link to="/restore" className="mt-2 inline-block text-sm text-blue-700 underline" data-testid="setup-restore-link">
              {t("backup.restore_from_setup")}
            </Link>
          ) : null}
        </div>

        <label className="block">
          <span className="text-sm font-medium">{t("setup.shop_name")}</span>
          <input
            data-testid="setup-shop-name"
            className="mt-1 w-full rounded border border-gray-300 px-3 py-2"
            value={name}
            placeholder={t("setup.shop_name_ph")}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </label>

        <div>
          <span className="text-sm font-medium text-gray-700">{t("setup.shop_logo")}</span>
          <div className="mt-1.5 flex items-center gap-3">
            <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg border border-dashed border-gray-300 bg-gray-50 overflow-hidden">
              {logo ? (
                <img src={logo} alt="Logo" className="h-full w-full object-contain p-0.5" data-testid="setup-logo-preview" />
              ) : (
                <span className="text-xs font-bold text-gray-600">MTC</span>
              )}
            </div>
            <label className="cursor-pointer rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 shadow-xs">
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                className="sr-only"
                data-testid="setup-logo-input"
                onChange={(e) => void onLogoChange(e)}
              />
              {logo ? t("settings.change_logo") : t("settings.upload_logo")}
            </label>
            {logo ? (
              <button
                type="button"
                onClick={() => setLogo(null)}
                data-testid="setup-logo-remove"
                className="text-xs text-red-600 hover:underline"
              >
                {t("settings.remove_logo")}
              </button>
            ) : null}
          </div>
        </div>

        <div>
          <span className="text-sm font-medium">{t("setup.gst")}</span>
          <div className="mt-1 flex gap-4">
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="gst"
                data-testid="setup-gst-yes"
                checked={gst}
                onChange={() => setGst(true)}
              />
              {t("common.yes")}
            </label>
            <label className="flex items-center gap-2">
              <input
                type="radio"
                name="gst"
                data-testid="setup-gst-no"
                checked={!gst}
                onChange={() => setGst(false)}
              />
              {t("common.no")}
            </label>
          </div>
          <p className="text-xs text-gray-600 mt-1">{t("setup.gst_hint")}</p>
          {gst ? (
            <label className="mt-2 flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                data-testid="setup-include-tax"
                checked={includeTax}
                onChange={(e) => setIncludeTax(e.target.checked)}
              />
              {t("setup.prices_include_tax")}
            </label>
          ) : null}
        </div>

        <label className="block">
          <span className="text-sm font-medium">{t("setup.prefix")}</span>
          <input
            data-testid="setup-prefix"
            className="mt-1 w-full rounded border border-gray-300 px-3 py-2 font-mono"
            value={prefix}
            onChange={(e) => setPrefix(e.target.value)}
          />
          <span className="text-xs text-gray-600">{t("setup.prefix_hint")}</span>
        </label>

        {!isHosted() ? (
          <div className="rounded border border-gray-200 bg-gray-50/50 p-3">
            <label className="flex items-start gap-2.5 cursor-pointer">
              <input
                type="checkbox"
                data-testid="setup-enable-lan"
                checked={enableLan}
                onChange={(e) => setEnableLan(e.target.checked)}
                className="mt-0.5 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              />
              <div>
                <span className="text-sm font-medium text-gray-800">
                  {t("setup.lan_option")}
                </span>
                <p className="text-xs text-gray-500 mt-0.5">
                  {t("setup.lan_option_hint")}
                </p>
              </div>
            </label>
            {enableLan ? (
              <label className="mt-2 block text-sm font-medium text-gray-800">
                {t("settings.lan_password")}
                <input
                  type="password"
                  autoComplete="new-password"
                  data-testid="setup-lan-password"
                  className="mt-1 w-full rounded border border-gray-300 px-2 py-1 text-sm"
                  value={lanPassword}
                  onChange={(e) => setLanPassword(e.target.value)}
                />
                <span className="mt-0.5 block text-xs font-normal text-gray-500">{t("settings.lan_password_hint")}</span>
              </label>
            ) : null}
          </div>
        ) : null}

        {error ? <p className="text-sm text-red-600">{error}</p> : null}

        <button
          type="submit"
          data-testid="setup-start"
          disabled={busy}
          className="w-full rounded bg-blue-600 py-2 text-white font-semibold hover:bg-blue-700 disabled:opacity-50"
        >
          {t("setup.start")}
        </button>
      </form>
    </main>
  );
}
