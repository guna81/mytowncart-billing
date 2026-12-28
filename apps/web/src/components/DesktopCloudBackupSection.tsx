// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState } from "react";
import { MarketplaceError } from "@mytowncart-billing/connector-mytowncart";

import { t } from "../i18n";
import { loadConnection, subscribeToMarketplaceSession } from "../lib/connection";
import {
  disableManagedDesktopKey,
  enableManagedDesktopKey,
  getDesktopCloudSettings,
  hasBackupWriteScope,
  setDesktopCloudEnabled,
  uploadDesktopCloudBackup,
  type DesktopCloudSettings,
} from "../lib/desktopCloudBackup";

interface Props {
  keyReady: boolean;
}

export function DesktopCloudBackupSection({ keyReady }: Props) {
  const [signedIn, setSignedIn] = useState(false);
  const [hasScope, setHasScope] = useState(false);
  const [settings, setSettings] = useState<DesktopCloudSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const [switchingKeyMode, setSwitchingKeyMode] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const conn = await loadConnection().catch(() => null);
    setSignedIn(conn !== null);
    setHasScope(hasBackupWriteScope(conn?.scopes));
    if (conn) {
      setSettings(
        await getDesktopCloudSettings().catch(() => ({
          enabled: false,
          lastSuccessAt: null,
          keyMode: "private" as const,
        })),
      );
    }
  }, []);

  useEffect(() => {
    void refresh();
    return subscribeToMarketplaceSession(() => {
      void refresh();
    });
  }, [refresh]);

  if (!signedIn) return null;

  const toggle = async (enabled: boolean) => {
    setError(null);
    setMessage(null);
    try {
      const next = await setDesktopCloudEnabled(enabled);
      setSettings(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleEnableManaged = async () => {
    setSwitchingKeyMode(true);
    setError(null);
    setMessage(null);
    try {
      const next = await enableManagedDesktopKey();
      setSettings(next);
      setMessage(t("backup.cloud_managed_enabled"));
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg === "no_recovery_key" ? t("backup.key_required") : msg);
    } finally {
      setSwitchingKeyMode(false);
    }
  };

  const handleDisableManaged = async () => {
    setSwitchingKeyMode(true);
    setError(null);
    setMessage(null);
    try {
      const next = await disableManagedDesktopKey();
      setSettings(next);
      setMessage(t("backup.cloud_managed_disabled"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSwitchingKeyMode(false);
    }
  };

  const uploadNow = async () => {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      await uploadDesktopCloudBackup();
      setSettings(await getDesktopCloudSettings());
      setMessage(t("backup.cloud_done"));
    } catch (err) {
      if (err instanceof Error && err.message === "offline") {
        setError(t("backup.cloud_offline"));
      } else if (err instanceof Error && err.message === "missing_backup_scope") {
        setHasScope(false);
        setError(t("backup.cloud_reconnect"));
      } else if (err instanceof MarketplaceError && err.status === 413) {
        setError(t("hosted.size_exceeded"));
      } else {
        setError(t("backup.cloud_failed", { message: err instanceof Error ? err.message : String(err) }));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-4 border-t border-gray-100 pt-3 space-y-2" data-testid="desktop-cloud-backup">
      <h3 className="font-medium text-gray-800">{t("backup.cloud_title")}</h3>
      <p className="text-sm text-gray-500">{t("backup.cloud_intro")}</p>
      {!hasScope ? (
        <p className="rounded bg-amber-50 px-3 py-2 text-xs text-amber-800" data-testid="desktop-cloud-reconnect">
          {t("backup.cloud_reconnect")}
        </p>
      ) : (
        <>
          <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              className="h-4 w-4 rounded border-gray-300 text-blue-600 focus:ring-blue-500"
              data-testid="desktop-cloud-toggle"
              checked={settings?.enabled === true}
              onChange={(e) => void toggle(e.target.checked)}
            />
            {t("backup.cloud_enable")}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              className="rounded border border-gray-300 bg-white px-3 py-1.5 text-sm hover:bg-gray-50 disabled:opacity-50"
              data-testid="desktop-cloud-now"
              disabled={busy || !keyReady}
              onClick={() => void uploadNow()}
            >
              {busy ? t("backup.saving") : t("backup.cloud_now")}
            </button>
          </div>
          <p className="text-sm text-gray-500" data-testid="desktop-cloud-last">
            {settings?.lastSuccessAt
              ? t("backup.cloud_last", { when: new Date(settings.lastSuccessAt).toLocaleString() })
              : t("backup.cloud_never")}
          </p>

          {settings?.keyMode === "managed" ? (
            <div
              className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 space-y-2 text-xs text-blue-950"
              data-testid="desktop-cloud-managed-status"
            >
              <p>{t("backup.cloud_managed_info")}</p>
              <button
                type="button"
                className="rounded border border-blue-300 bg-white px-2.5 py-1 text-xs font-medium text-blue-800 hover:bg-blue-50 disabled:opacity-50"
                data-testid="desktop-cloud-disable-managed"
                disabled={switchingKeyMode}
                onClick={() => void handleDisableManaged()}
              >
                {switchingKeyMode ? t("common.saving") : t("backup.cloud_switch_private")}
              </button>
            </div>
          ) : (
            <div
              className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2 text-xs text-amber-900"
              data-testid="desktop-cloud-private-warning"
            >
              <p>{t("backup.cloud_private_warning")}</p>
              <button
                type="button"
                className="rounded border border-amber-300 bg-white px-2.5 py-1 text-xs font-medium text-amber-900 hover:bg-amber-100 disabled:opacity-50"
                data-testid="desktop-cloud-enable-managed"
                disabled={switchingKeyMode || !keyReady}
                onClick={() => void handleEnableManaged()}
              >
                {switchingKeyMode ? t("common.saving") : t("backup.cloud_switch_managed")}
              </button>
            </div>
          )}
        </>
      )}
      {message ? <p className="text-sm text-green-700">{message}</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
