// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";

import { APP_VERSION } from "@mytowncart-billing/core";
import { t } from "../../i18n";
import { isHosted } from "../../lib/hosted/mode";
import {
  applyPwaUpdate,
  checkForPwaUpdate,
  dismissInstallBanner,
  promptInstall,
  usePwaState,
} from "../../lib/hosted/pwa";
import { Button, Modal } from "../ui";

/** 2-step iOS Safari "Add to Home Screen" guide modal. */
export function IosInstallModal({
  isOpen,
  onClose,
}: {
  isOpen: boolean;
  onClose: () => void;
}) {
  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={t("pwa.ios_modal_title")}
      maxWidth="max-w-sm"
      dataTestId="pwa-ios-modal"
    >
      <div className="space-y-4 text-sm text-gray-700">
        <p>{t("pwa.ios_modal_intro")}</p>
        <ol className="space-y-2.5 list-decimal list-inside">
          <li>{t("pwa.ios_step_1")}</li>
          <li>{t("pwa.ios_step_2")}</li>
        </ol>
        <div className="flex justify-end pt-2 border-t border-gray-100">
          <Button variant="primary" onClick={onClose}>
            {t("common.close")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

/** Compact top status strip for offline state, PWA updates, and dismissible install CTA. */
export function PwaShellBanners() {
  const pwa = usePwaState();
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (!isHosted()) return null;

  const showInstallBanner =
    !pwa.isInstalled && !pwa.installDismissed && (pwa.canInstall || pwa.isIosSafari);

  if (pwa.isOnline && !pwa.updateReady && !showInstallBanner) {
    return null;
  }

  return (
    <div className="shrink-0 space-y-0">
      {!pwa.isOnline ? (
        <div
          role="status"
          data-testid="pwa-offline-banner"
          className="flex items-center justify-center gap-2 bg-amber-50 border-b border-amber-200 px-3 py-1.5 text-xs font-medium text-amber-900"
        >
          <span aria-hidden="true" className="h-2 w-2 rounded-full bg-amber-500 shrink-0" />
          <span>{t("pwa.offline_badge")}</span>
        </div>
      ) : null}

      {pwa.updateReady ? (
        <div
          role="status"
          data-testid="pwa-update-banner"
          className="flex flex-wrap items-center justify-between gap-2 bg-blue-50 border-b border-blue-200 px-3 py-1.5 text-xs text-blue-900"
        >
          <span className="font-medium">{t("pwa.update_ready")}</span>
          <button
            type="button"
            data-testid="pwa-update-apply-btn"
            onClick={() => applyPwaUpdate()}
            className="rounded-md bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 cursor-pointer transition-colors"
          >
            {t("pwa.refresh_now")}
          </button>
        </div>
      ) : null}

      {showInstallBanner ? (
        <div
          data-testid="pwa-install-banner"
          className="flex flex-wrap items-center justify-between gap-2 bg-white border-b border-gray-200 px-3 py-2 text-xs text-gray-800"
        >
          <div className="flex items-center gap-2 min-w-0">
            <img
              src="./brand/logo-mark.svg"
              alt=""
              aria-hidden="true"
              className="h-6 w-6 rounded-md shrink-0"
            />
            <div className="min-w-0">
              <p className="font-semibold text-gray-900 truncate">{t("pwa.install_title")}</p>
              <p className="text-[11px] text-gray-600 truncate">{t("pwa.install_desc")}</p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              data-testid="pwa-install-btn"
              onClick={() => {
                if (pwa.canInstall) {
                  void promptInstall();
                } else {
                  setShowIosGuide(true);
                }
              }}
              className="rounded-md bg-[#1D4ED8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#1E40AF] cursor-pointer transition-colors"
            >
              {pwa.canInstall ? t("pwa.install_btn") : t("pwa.ios_hint_btn")}
            </button>
            <button
              type="button"
              data-testid="pwa-install-dismiss-btn"
              onClick={() => dismissInstallBanner()}
              aria-label={t("common.close")}
              className="rounded-md p-1.5 text-gray-500 hover:bg-gray-100 hover:text-gray-800 cursor-pointer transition-colors"
            >
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>
      ) : null}

      <IosInstallModal isOpen={showIosGuide} onClose={() => setShowIosGuide(false)} />
    </div>
  );
}

/** Compact install trigger for Sidebar footer and MobileNav "More" sheet. */
export function PwaInstallNavButton({ collapsed = false }: { collapsed?: boolean }) {
  const pwa = usePwaState();
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (!isHosted() || pwa.isInstalled || (!pwa.canInstall && !pwa.isIosSafari)) {
    return null;
  }

  const handleClick = () => {
    if (pwa.canInstall) {
      void promptInstall();
    } else {
      setShowIosGuide(true);
    }
  };

  return (
    <>
      {collapsed ? (
        <button
          type="button"
          data-testid="pwa-nav-install-btn"
          onClick={handleClick}
          title={t("pwa.install_btn")}
          aria-label={t("pwa.install_btn")}
          className="p-1.5 rounded text-blue-700 bg-blue-50 hover:bg-blue-100 transition-colors cursor-pointer"
        >
          <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
          </svg>
        </button>
      ) : (
        <button
          type="button"
          data-testid="pwa-nav-install-btn"
          onClick={handleClick}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 transition-colors cursor-pointer"
        >
          <svg className="h-3.5 w-3.5 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v2a2 2 0 002 2h12a2 2 0 002-2v-2M7 10l5 5 5-5M12 15V3" />
          </svg>
          <span>{t("pwa.install_btn")}</span>
        </button>
      )}
      <IosInstallModal isOpen={showIosGuide} onClose={() => setShowIosGuide(false)} />
    </>
  );
}

/** Hosted-mode Settings → Data & app card for PWA installation and app updates. */
export function PwaSettingsCard() {
  const pwa = usePwaState();
  const [showIosGuide, setShowIosGuide] = useState(false);
  const [checkResult, setCheckResult] = useState<"update_ready" | "up_to_date" | "unsupported" | null>(null);

  const handleCheck = async () => {
    const res = await checkForPwaUpdate();
    setCheckResult(res);
  };

  return (
    <div className="mt-5 space-y-5 border-t border-gray-100 pt-5" data-testid="pwa-settings-card">
      <div>
        <h2 className="font-semibold mb-1.5 text-gray-800">{t("pwa.settings_install_title")}</h2>
        <p className="text-xs text-gray-500 mb-3">{t("pwa.install_desc")}</p>
        {pwa.isInstalled ? (
          <span
            data-testid="pwa-installed-badge"
            className="inline-flex items-center gap-1.5 rounded-full bg-green-50 border border-green-200 px-3 py-1 text-xs font-semibold text-green-800"
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-green-500" />
            {t("pwa.installed")}
          </span>
        ) : pwa.canInstall ? (
          <Button
            variant="primary"
            data-testid="pwa-settings-install-btn"
            onClick={() => void promptInstall()}
          >
            {t("pwa.install_btn")}
          </Button>
        ) : pwa.isIosSafari ? (
          <Button
            variant="secondary"
            data-testid="pwa-settings-ios-btn"
            onClick={() => setShowIosGuide(true)}
          >
            {t("pwa.ios_hint_btn")}
          </Button>
        ) : (
          <p className="text-xs text-gray-500">{t("pwa.browser_menu_hint")}</p>
        )}
      </div>

      <div className="border-t border-gray-100 pt-4">
        <h2 className="font-semibold mb-2 text-gray-800">{t("settings.updates")}</h2>
        <div className="space-y-2.5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="text-xs text-gray-500 font-mono">v{APP_VERSION}</span>
            <button
              type="button"
              data-testid="pwa-check-updates-btn"
              disabled={pwa.updateChecking}
              onClick={() => void handleCheck()}
              className="rounded-md border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 shadow-xs hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer transition-colors"
            >
              {pwa.updateChecking ? t("update.checking") : t("update.check")}
            </button>
          </div>

          {pwa.updateReady ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-blue-700">{t("pwa.update_ready")}</span>
              <Button variant="primary" data-testid="pwa-settings-refresh-btn" onClick={() => applyPwaUpdate()}>
                {t("pwa.refresh_now")}
              </Button>
            </div>
          ) : checkResult === "up_to_date" ? (
            <p className="text-xs text-green-700 flex items-center gap-1.5">
              <span className="h-1.5 w-1.5 rounded-full bg-green-500" />
              {t("update.up_to_date", { version: `v${APP_VERSION}` })}
            </p>
          ) : null}
        </div>
      </div>

      <IosInstallModal isOpen={showIosGuide} onClose={() => setShowIosGuide(false)} />
    </div>
  );
}
