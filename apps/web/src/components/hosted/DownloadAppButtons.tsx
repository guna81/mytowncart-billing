// SPDX-License-Identifier: Apache-2.0
import { isTauri } from "@tauri-apps/api/core";

import { t } from "../../i18n";
import { DESKTOP_DOWNLOAD_URL, isAndroidApp } from "../../lib/hosted/mode";

/**
 * Always-visible Desktop & Mobile app download buttons for the web app
 * sidebar (expanded and collapsed) and mobile "More" footer.
 * Both open the MyTownCart Billing download page.
 * Hidden inside the Tauri desktop app and Capacitor Android APK.
 */
export function DownloadAppButtons({ collapsed = false }: { collapsed?: boolean }) {
  if (isTauri() || isAndroidApp()) {
    return null;
  }

  if (collapsed) {
    return (
      <div className="flex flex-col items-center gap-1.5" data-testid="sidebar-download-apps">
        <a
          href={DESKTOP_DOWNLOAD_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="sidebar-download-desktop"
          title={t("hosted.download_desktop")}
          aria-label={t("hosted.download_desktop")}
          className="p-1.5 rounded text-gray-600 hover:bg-blue-50 hover:text-blue-700 transition-colors"
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <rect x="2" y="3" width="20" height="14" rx="2" strokeWidth={1.8} />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M8 21h8M12 17v4" />
          </svg>
        </a>
        <a
          href={DESKTOP_DOWNLOAD_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="sidebar-download-mobile"
          title={t("hosted.download_mobile")}
          aria-label={t("hosted.download_mobile")}
          className="p-1.5 rounded text-gray-600 hover:bg-blue-50 hover:text-blue-700 transition-colors"
        >
          <svg
            className="h-4 w-4"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <rect x="6" y="2" width="12" height="20" rx="2" strokeWidth={1.8} />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 18h.01" />
          </svg>
        </a>
      </div>
    );
  }

  return (
    <div className="space-y-1" data-testid="sidebar-download-apps">
      <p className="text-[10px] font-semibold uppercase tracking-wider text-gray-500">
        {t("hosted.get_app")}
      </p>
      <div className="grid grid-cols-2 gap-1.5">
        <a
          href={DESKTOP_DOWNLOAD_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="sidebar-download-desktop"
          title={t("hosted.download_desktop")}
          className="flex items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-[11px] font-medium text-gray-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 transition-colors"
        >
          <svg
            className="h-3.5 w-3.5 shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <rect x="2" y="3" width="20" height="14" rx="2" strokeWidth={1.8} />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M8 21h8M12 17v4" />
          </svg>
          <span className="truncate">{t("hosted.download_desktop_short")}</span>
        </a>
        <a
          href={DESKTOP_DOWNLOAD_URL}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="sidebar-download-mobile"
          title={t("hosted.download_mobile")}
          className="flex items-center justify-center gap-1.5 rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-[11px] font-medium text-gray-700 hover:border-blue-300 hover:bg-blue-50 hover:text-blue-700 transition-colors"
        >
          <svg
            className="h-3.5 w-3.5 shrink-0"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            aria-hidden="true"
          >
            <rect x="6" y="2" width="12" height="20" rx="2" strokeWidth={1.8} />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M12 18h.01" />
          </svg>
          <span className="truncate">{t("hosted.download_mobile_short")}</span>
        </a>
      </div>
    </div>
  );
}
