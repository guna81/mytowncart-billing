// SPDX-License-Identifier: Apache-2.0
import { useEffect } from "react";

import { isMarketplaceSignedIn } from "../lib/connection";
import { canShowExternalBilling, SELLER_BILLING_URL } from "../lib/hosted/mode";
import { getConnector } from "../lib/marketplace";
import { isInTauri, openReleasePage } from "../lib/tauri";
import { useAppStore } from "../store/appStore";

function formatBytes(bytes: number): string {
  if (bytes <= 0) return "0 MB";
  const mb = bytes / (1024 * 1024);
  if (mb < 0.1) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${mb.toFixed(1)} MB`;
}

function formatLimitMb(bytes: number): string {
  const mb = Math.round(bytes / (1024 * 1024));
  return `${mb} MB`;
}

interface Props {
  /** Changes after a backup finishes so the quota usage refreshes live. */
  refreshSignal?: string | null;
}

export function CloudBackupQuotaCard({ refreshSignal }: Props) {
  const backupQuota = useAppStore((s) => s.backupQuota);
  const subscriptionActive = useAppStore((s) => s.subscriptionActive);
  const applyMarketplaceAccount = useAppStore((s) => s.applyMarketplaceAccount);

  useEffect(() => {
    if (!isMarketplaceSignedIn()) return;
    let cancelled = false;
    void getConnector()
      .me()
      .then((me) => {
        if (!cancelled) applyMarketplaceAccount(me);
      })
      .catch(() => {
        // Offline or transient error — keep last known quota silently.
      });
    return () => {
      cancelled = true;
    };
  }, [refreshSignal, applyMarketplaceAccount]);

  if (!backupQuota) return null;

  const pct =
    backupQuota.maxTotalBytes > 0
      ? Math.min(100, Math.round((backupQuota.usedBytes / backupQuota.maxTotalBytes) * 100))
      : 0;
  const barColor =
    pct >= 95 ? "bg-red-600" : pct >= 80 ? "bg-amber-500" : "bg-emerald-600";

  const showUpgrade =
    subscriptionActive === false &&
    canShowExternalBilling() &&
    (backupQuota.plusDailyDays > backupQuota.dailyDays ||
      backupQuota.plusMaxTotalBytes > backupQuota.maxTotalBytes);

  const openBilling = (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (isInTauri()) {
      e.preventDefault();
      void openReleasePage(SELLER_BILLING_URL);
    }
  };

  return (
    <div
      className="rounded-lg border border-gray-200 bg-gray-50/70 p-3 space-y-2"
      data-testid="cloud-backup-quota"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-medium text-gray-800">
          Cloud storage: {formatBytes(backupQuota.usedBytes)} of{" "}
          {formatLimitMb(backupQuota.maxTotalBytes)} used
        </span>
        <span className="text-gray-500">
          {backupQuota.snapshotCount}{" "}
          {backupQuota.snapshotCount === 1 ? "backup" : "backups"} ·{" "}
          {backupQuota.dailyDays} daily restore points
        </span>
      </div>

      <div
        className="h-2 w-full overflow-hidden rounded-full bg-gray-200"
        role="progressbar"
        aria-valuenow={pct}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-label="Cloud backup storage used"
      >
        <div
          className={`h-full rounded-full transition-all ${barColor}`}
          style={{ width: `${Math.max(pct, backupQuota.usedBytes > 0 ? 3 : 0)}%` }}
        />
      </div>

      {showUpgrade ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-emerald-200 bg-emerald-50/80 px-3 py-2 text-xs text-emerald-900"
          data-testid="cloud-backup-plus-callout"
        >
          <span>
            Need longer history? <strong>Plus</strong> unlocks{" "}
            {backupQuota.plusDailyDays} daily restore points and{" "}
            {formatLimitMb(backupQuota.plusMaxTotalBytes)} of encrypted cloud storage.
          </span>
          <a
            href={SELLER_BILLING_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={openBilling}
            className="shrink-0 font-semibold text-emerald-800 underline hover:text-emerald-950"
            data-testid="cloud-backup-upgrade-link"
          >
            Upgrade to Plus →
          </a>
        </div>
      ) : null}
    </div>
  );
}
