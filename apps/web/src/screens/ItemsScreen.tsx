// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { Link, useNavigate } from "react-router-dom";

import {
  formatPaise,
  formatQty,
  isLowStock,
  itemsToCsv,
  parseItemsCsv,
  type CsvRowError,
} from "@mytowncart-billing/core";
import type { Category, Item } from "@mytowncart-billing/storage";
import { PublishCategoryModal } from "../components/PublishCategoryModal";
import { EmptyState, PageHeader } from "../components/ui";
import { t } from "../i18n";
import { SYNC_LAST_KEY, triggerImmediateSync } from "../lib/autoSync";
import { loadBillingEdits, markBillingEdit, type BillingEdits } from "../lib/billingEdits";
import { isMarketplaceSignedIn, subscribeToMarketplaceSession } from "../lib/connection";
import { downloadTextFile } from "../lib/downloadFile";
import { getRepository, isLanServer } from "../lib/repository";
import { useIsOwner } from "../lib/roles";
import { confirmAction } from "../lib/shell";
import { effectiveLowStockThreshold } from "../lib/stockAlerts";
import { localIsoDate } from "../print/printTitle";
import { useIsPhone } from "../lib/phone";
import { useAppStore } from "../store/appStore";
import { ScanButton } from "../components/ScanButton";

/** Small lazy-loaded item photo; a neutral placeholder when there is none. */
function ItemThumb({ itemId, hasPhoto, version }: { itemId: number; hasPhoto: boolean; version: string }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!hasPhoto) {
      setUrl(null);
      return;
    }
    let cancelled = false;
    let objectUrl: string | null = null;
    void getRepository()
      .readItemPhoto(itemId)
      .then((photo) => {
        if (cancelled || !photo) return;
        objectUrl = URL.createObjectURL(new Blob([photo.bytes as BlobPart], { type: "image/*" }));
        setUrl(objectUrl);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [itemId, hasPhoto, version]);
  return url ? (
    <img
      src={url}
      alt=""
      className="h-10 w-10 rounded object-cover border border-gray-200"
      data-testid={`item-thumb-${itemId}`}
    />
  ) : (
    <div className="h-10 w-10 rounded bg-gray-100 border border-gray-200" aria-hidden="true" />
  );
}

function downloadText(filename: string, text: string): void {
  downloadTextFile(filename, text, "text/csv;charset=utf-8");
}

export function ItemsScreen() {
  const navigate = useNavigate();
  const phone = useIsPhone();
  const profile = useAppStore((s) => s.profile);
  const dataVersion = useAppStore((s) => s.dataVersion);
  const bumpDataVersion = useAppStore((s) => s.bumpDataVersion);

  const [items, setItems] = useState<Item[]>([]);
  const [statusFilter, setStatusFilter] = useState<"active" | "archived" | "all">("active");

  const [search, setSearch] = useState("");
  const [scan, setScan] = useState("");
  const [scanNotice, setScanNotice] = useState<string | null>(null);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  const [importErrors, setImportErrors] = useState<CsvRowError[]>([]);
  const fileRef = useRef<HTMLInputElement>(null);

  const isConnected = useSyncExternalStore(subscribeToMarketplaceSession, isMarketplaceSignedIn);
  const canSendItem = useIsOwner() && isConnected && !isLanServer();
  const [sendingItem, setSendingItem] = useState<number | null>(null);
  const [sendError, setSendError] = useState<string | null>(null);
  const [draftProblems, setDraftProblems] = useState<Record<number, string>>({});
  const [billingEdits, setBillingEdits] = useState<BillingEdits>({});
  const [categories, setCategories] = useState<Category[]>([]);
  // The item whose MyTownCart category is being chosen in the popup.
  const [categoryFor, setCategoryFor] = useState<Item | null>(null);

  /** Publishing needs the item's category mapped to a MyTownCart category. */
  const hasMarketplaceCategory = (item: Item) =>
    item.categoryId !== null &&
    categories.some((c) => c.id === item.categoryId && c.marketplaceCategoryId !== null);

  // Queue the item, and mark it so the sync that creates the listing also sends
  // its photos; the first photo makes it live (no review step in MyTownCart).
  const publishItem = async (itemId: number) => {
    const repo = getRepository();
    await repo.queueLocalItem(itemId);
    await markBillingEdit(repo, [itemId], "send");
  };

  const sendLocalItem = async (item: Item) => {
    setSendError(null);
    if (!hasMarketplaceCategory(item)) {
      setCategoryFor(item);
      return;
    }
    setSendingItem(item.id);
    try {
      await publishItem(item.id);
      bumpDataVersion();
      triggerImmediateSync(true);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : String(err));
    } finally {
      setSendingItem(null);
    }
  };

  // Saves the chosen category, then publishes the item if it is not queued yet.
  // Errors propagate so the popup can show them.
  const finishCategory = async (item: Item) => {
    if (item.publishState === "local_only") await publishItem(item.id);
    setCategoryFor(null);
    bumpDataVersion();
    triggerImmediateSync(true);
  };

  const refresh = useCallback(async () => {
    const repo = getRepository();
    const filter = {
      search: search || undefined,
      activeOnly: statusFilter === "active" ? true : undefined,
      archivedOnly: statusFilter === "archived" ? true : undefined,
    };
    if (statusFilter === "all") {
      filter.activeOnly = false;
    }
    setItems(await repo.listItems(filter));
    setCategories(await repo.listCategories());
    setBillingEdits(await loadBillingEdits(repo));
    try {
      const saved = await repo.getAppSetting(SYNC_LAST_KEY);
      const issues = saved ? JSON.parse(saved).outcome?.draftProblems : undefined;
      setDraftProblems(issues && typeof issues === "object" ? issues : {});
    } catch {
      setDraftProblems({});
    }
  }, [search, statusFilter]);

  const onToggleArchive = async (item: Item) => {
    const isArchiving = item.isActive;
    const confirmMsg = isArchiving
      ? t("items.archive_confirm", { name: item.name })
      : t("items.restore_confirm", { name: item.name });

    if (!(await confirmAction(confirmMsg))) return;

    try {
      await getRepository().setItemActive(item.id, !isArchiving);
      bumpDataVersion();
      triggerImmediateSync(true);
      setScanNotice(null);
      setImportMsg(
        isArchiving
          ? t("items.archive_success", { name: item.name })
          : t("items.restore_success", { name: item.name }),
      );
      void refresh();
    } catch (err) {
      setImportErrors([{ row: 0, message: err instanceof Error ? err.message : String(err) }]);
    }
  };

  useEffect(() => {
    void refresh();
  }, [refresh, dataVersion]);

  const threshold = effectiveLowStockThreshold(profile);

  const onImportFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const file = input.files?.[0];
    if (!file) return;
    try {
      await importFile(file);
    } finally {
      input.value = "";
    }
  };

  const importFile = async (file: File) => {
    const text = await file.text();
    const parsed = parseItemsCsv(text);
    const repo = getRepository();
    // Resolve category names to ids (creating categories) before import.
    const inputs = [];
    for (const draft of parsed.items) {
      let categoryId: number | null = null;
      if (draft.category !== "") {
        categoryId = await repo.upsertCategory({ name: draft.category });
      }
      inputs.push({
        name: draft.name,
        barcode: draft.barcode,
        categoryId,
        unitKind: draft.unitKind,
        pricePaise: draft.pricePaise,
        mrpPaise: draft.mrpPaise,
        taxRateBp: draft.taxRateBp,
        openingStockMilli: draft.openingStockMilli,
        isActive: true,
      });
    }
    const outcomes = await repo.importItems(inputs);
    triggerImmediateSync(true);
    const ok = outcomes.filter((o) => o.ok).length;
    const failed = outcomes.filter((o) => !o.ok);
    const rowErrors: CsvRowError[] = [
      ...parsed.errors,
      ...failed.map((f) => ({ row: f.index + 2, message: f.error ?? "failed" })),
    ];
    setImportMsg(t("items.import_result", { ok, total: outcomes.length }));
    setImportErrors(rowErrors);
    bumpDataVersion();
  };

  const onScanLookup = async (value: string) => {
    const code = value.trim();
    if (code === "") return;
    const repo = getRepository();
    const byBarcode = await repo.findItemByBarcode(code);
    if (byBarcode) {
      setScanNotice(null);
      setScan("");
      navigate(`/items/${byBarcode.id}/edit`);
      return;
    }
    const matches = await repo.listItems({ search: code, activeOnly: false });
    const exact = matches.filter((m) => m.name.toLowerCase() === code.toLowerCase());
    if (exact.length === 1) {
      setScanNotice(null);
      setScan("");
      navigate(`/items/${exact[0]!.id}/edit`);
      return;
    }
    setScanNotice(
      matches.length > 0
        ? t("items.scan_ambiguous", { query: code })
        : t("items.scan_not_found", { query: code }),
    );
  };

  const onExport = () => {
    const csv = itemsToCsv(
      items.map((i) => ({
        name: i.name,
        barcode: i.barcode,
        category: i.categoryName ?? "",
        unitKind: i.unitKind,
        pricePaise: i.pricePaise,
        mrpPaise: i.mrpPaise,
        taxRateBp: i.taxRateBp,
        stockMilli: i.stockMilli,
      })),
    );
    downloadText(`items-${localIsoDate()}.csv`, csv);
  };

  return (
    <div>
      {sendError && <p role="alert" className="rounded border border-red-200 p-3 text-sm text-red-700">{sendError}</p>}
      <PublishCategoryModal
        item={categoryFor}
        categories={categories}
        confirmLabel={categoryFor?.publishState === "local_only" ? t("publish_cat.publish_btn") : t("publish_cat.save_btn")}
        onClose={() => setCategoryFor(null)}
        onDone={finishCategory}
      />
      <PageHeader
        title={t("items.title")}
        className="max-sm:!mb-4"
        actions={
          <>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              data-testid="items-import-file"
              onChange={(e) => void onImportFile(e)}
            />
            {phone ? (
              <div className="flex w-full flex-col gap-2">
                <div className="grid grid-cols-2 gap-2">
                  <Link
                    to="/items/new"
                    data-testid="items-new"
                    className="col-span-2 flex items-center justify-center rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white shadow-sm hover:bg-blue-700"
                  >
                    + {t("items.new")}
                  </Link>
                  <button
                    type="button"
                    className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 shadow-2xs active:bg-gray-50"
                    onClick={() => fileRef.current?.click()}
                  >
                    {t("items.import_csv")}
                  </button>
                  <button
                    type="button"
                    className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 shadow-2xs active:bg-gray-50"
                    onClick={onExport}
                  >
                    {t("items.export_csv")}
                  </button>
                  <Link
                    to="/items/labels"
                    data-testid="items-print-labels"
                    className="flex items-center justify-center rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 shadow-2xs active:bg-gray-50"
                  >
                    🏷️ {t("items.labels")}
                  </Link>
                  <Link
                    to="/categories"
                    data-testid="items-categories"
                    className="flex items-center justify-center rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-semibold text-gray-700 shadow-2xs active:bg-gray-50"
                  >
                    🏷️ {t("nav.categories")}
                  </Link>
                </div>
              </div>
            ) : (
              <>
                <button
                  type="button"
                  className="rounded-md border border-gray-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50"
                  onClick={() => fileRef.current?.click()}
                >
                  {t("items.import_csv")}
                </button>
                <button
                  type="button"
                  className="rounded-md border border-gray-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50"
                  onClick={onExport}
                >
                  {t("items.export_csv")}
                </button>
                <Link
                  to="/items/labels"
                  data-testid="items-print-labels"
                  className="rounded-md border border-gray-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50"
                >
                  🏷️ {t("items.labels")}
                </Link>
                <Link
                  to="/categories"
                  data-testid="items-categories"
                  className="rounded-md border border-gray-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50"
                >
                  🏷️ {t("nav.categories")}
                </Link>
                <Link
                  to="/items/new"
                  data-testid="items-new"
                  className="rounded-md bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700"
                >
                  {t("items.new")}
                </Link>
              </>
            )}
          </>
        }
      />

      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <input
            className="w-full max-w-sm rounded border border-gray-300 px-3 py-2 text-sm"
            placeholder={t("items.search_ph")}
            data-testid="items-search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <div className="flex w-full max-w-xs items-center gap-2">
            <input
              className="w-full min-w-0 rounded border border-gray-300 px-3 py-2 font-mono text-sm"
              placeholder={t("items.scan_ph")}
              data-testid="items-scan"
              value={scan}
              onChange={(e) => setScan(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void onScanLookup(scan);
                }
              }}
            />
            <ScanButton
              testId="items-camera"
              onCode={(code) => {
                setScan(code);
                void onScanLookup(code);
              }}
            />
          </div>
          {scanNotice ? (
            <span className="text-sm text-amber-800" data-testid="items-scan-notice">
              {scanNotice}
            </span>
          ) : null}
        </div>

        <div className="inline-flex rounded-lg border border-gray-200 bg-gray-50 p-0.5 text-xs font-medium" data-testid="items-status-tabs">
          <button
            type="button"
            className={`rounded-md px-3 py-1.5 transition-colors ${
              statusFilter === "active"
                ? "bg-white text-gray-900 shadow-xs font-semibold"
                : "text-gray-600 hover:text-gray-900"
            }`}
            onClick={() => setStatusFilter("active")}
            data-testid="items-filter-active"
          >
            {t("items.filter_active")}
          </button>
          <button
            type="button"
            className={`rounded-md px-3 py-1.5 transition-colors ${
              statusFilter === "archived"
                ? "bg-white text-gray-900 shadow-xs font-semibold"
                : "text-gray-600 hover:text-gray-900"
            }`}
            onClick={() => setStatusFilter("archived")}
            data-testid="items-filter-archived"
          >
            {t("items.filter_archived")}
          </button>
          <button
            type="button"
            className={`rounded-md px-3 py-1.5 transition-colors ${
              statusFilter === "all"
                ? "bg-white text-gray-900 shadow-xs font-semibold"
                : "text-gray-600 hover:text-gray-900"
            }`}
            onClick={() => setStatusFilter("all")}
            data-testid="items-filter-all"
          >
            {t("items.filter_all")}
          </button>
        </div>
      </div>

      {importMsg ? <p className="mb-2 text-sm text-green-700">{importMsg}</p> : null}
      {importErrors.length > 0 ? (
        <div className="mb-3 rounded border border-red-200 bg-red-50 p-3 text-sm text-red-700">
          <p className="font-semibold">{t("items.import_errors")}</p>
          <ul className="list-disc pl-5">
            {importErrors.map((e, i) => (
              <li key={i}>{t("items.row", { row: e.row, message: e.message })}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {items.length === 0 ? (
        <EmptyState
          title={statusFilter === "archived" ? t("items.empty_archived") : t("items.empty")}
          hint={statusFilter === "archived" ? "" : t("items.empty_hint")}
          action={
            statusFilter === "archived" ? null : (
              <div className="flex flex-wrap gap-3">
                <Link
                  to="/items/new"
                  className="rounded-md bg-blue-600 px-3.5 py-1.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-700"
                >
                  {t("items.add_first")}
                </Link>
                <button
                  type="button"
                  className="rounded-md border border-gray-300 bg-white px-3.5 py-1.5 text-sm font-semibold text-gray-700 shadow-sm hover:bg-gray-50"
                  onClick={() => fileRef.current?.click()}
                >
                  {t("items.import_csv")}
                </button>
              </div>
            )
          }
        />
      ) : phone ? (
        <div className="space-y-2.5">
          {items.map((item) => (
            <div
              key={item.id}
              className={`rounded-xl border border-gray-200 bg-white p-3.5 shadow-2xs ${item.isActive ? "" : "opacity-80 bg-gray-50/70"}`}
              data-testid={`item-row-${item.id}`}
            >
              <div className="flex items-start gap-3">
                <ItemThumb
                  itemId={item.id}
                  hasPhoto={!!item.photoFile}
                  version={item.imageUploadedAt ?? ""}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-start justify-between gap-2">
                    <p className={`text-sm font-semibold leading-snug ${item.isActive ? "text-gray-900" : "text-gray-500"}`}>
                      {item.name}
                    </p>
                    <span className="shrink-0 font-mono text-sm font-bold text-gray-900">
                      ₹{formatPaise(item.pricePaise)}
                    </span>
                  </div>
                  {item.brand ? (
                    <p className="text-xs text-gray-500">{item.brand}</p>
                  ) : null}
                  <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-gray-500">
                    {item.categoryName ? <span>{item.categoryName}</span> : null}
                    {item.barcode ? <span className="font-mono">{item.barcode}</span> : null}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-gray-100 px-1.5 py-0.5 text-xs font-medium text-gray-700">
                      {t("items.stock")}: <span className="font-mono font-semibold" data-testid={`item-stock-${item.id}`}>{formatQty(item.stockMilli)}</span>
                    </span>
                    {!item.isActive ? (
                      <span
                        className="rounded border border-gray-200 bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600"
                        data-testid={`item-archived-badge-${item.id}`}
                      >
                        {t("items.status_archived")}
                      </span>
                    ) : null}
                    {item.isActive && threshold > 0 && isLowStock(item.stockMilli, threshold) ? (
                      <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-800">
                        {t("items.low_stock")}
                      </span>
                    ) : null}
                    {isConnected ? (
                      <span
                        data-testid={`item-status-${item.id}`}
                        className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs font-medium text-gray-700"
                      >
                        {item.publishState === "queued" ? t("items.status.pending")
                          : item.publishState === "live" ? t("items.status.live")
                          : item.publishState === "local_only" ? t("items.status.local") : t("items.status.hidden")}
                      </span>
                    ) : null}
                  </div>
                  {isConnected && item.publishState === "queued" && typeof draftProblems[item.id] === "string" && (
                    <p className="mt-1 text-xs text-amber-800">{draftProblems[item.id]}</p>
                  )}
                  {isConnected && item.remoteProductId !== null && billingEdits[String(item.id)] === "local" && (
                    <p className="mt-1 text-xs text-gray-600" data-testid={`item-billing-only-${item.id}`}>
                      {t("items.billing_only")}
                    </p>
                  )}
                  {isConnected && item.remoteProductId !== null && billingEdits[String(item.id)] === "send" && (
                    <p className="mt-1 text-xs text-blue-700" data-testid={`item-sending-${item.id}`}>
                      {typeof draftProblems[item.id] === "string" ? draftProblems[item.id] : t("items.sending_changes")}
                    </p>
                  )}
                </div>
              </div>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-gray-100 pt-2.5">
                <Link
                  to={`/items/${item.id}/edit`}
                  className="flex-1 rounded-lg bg-blue-50 px-3 py-1.5 text-center text-xs font-semibold text-blue-700 active:bg-blue-100"
                >
                  {t("common.edit")}
                </Link>
                {canSendItem && item.isActive && item.publishState === "local_only" && !item.variantGroup && (
                  <button
                    type="button"
                    disabled={sendingItem !== null}
                    className="rounded-lg border border-blue-200 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 active:bg-blue-50"
                    title={t("items.publish_hint")}
                    onClick={() => void sendLocalItem(item)}
                    data-testid={`item-publish-${item.id}`}
                  >
                    {t("items.send_marketplace")}
                  </button>
                )}
                {canSendItem && item.isActive && item.publishState === "queued" && !hasMarketplaceCategory(item) && (
                  <button
                    type="button"
                    className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 active:bg-amber-100"
                    onClick={() => setCategoryFor(item)}
                    data-testid={`item-choose-category-${item.id}`}
                  >
                    {t("publish_cat.choose_btn")}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => void onToggleArchive(item)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold ${
                    item.isActive
                      ? "border-amber-200 text-amber-700 active:bg-amber-50"
                      : "border-green-200 text-green-700 active:bg-green-50"
                  }`}
                  data-testid={`item-toggle-archive-${item.id}`}
                >
                  {item.isActive ? t("items.action_archive") : t("items.action_restore")}
                </button>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="overflow-x-auto rounded-lg">
        <table className="w-full min-w-[56rem] bg-white rounded-lg border border-gray-200 text-sm shadow-sm overflow-hidden">
          <thead>
            <tr className="border-b border-gray-200 text-left text-gray-700 bg-gray-50 font-semibold">
              <th className="px-3 py-2 w-14"></th>
              <th className="px-3 py-2">{t("common.name")}</th>
              <th className="px-3 py-2">{t("items.barcode")}</th>
              <th className="px-3 py-2">{t("items.category")}</th>
              <th className="px-3 py-2 text-right">{t("common.price")}</th>
              <th className="px-3 py-2 text-right">{t("items.stock")}</th>
              {isConnected ? (
                <th className="px-3 py-2 text-center">{t("items.marketplace_status")}</th>
              ) : null}
              <th className="px-3 py-2">{t("common.actions")}</th>
            </tr>
          </thead>
          <tbody>
            {items.map((item) => {

              return (
                <tr
                  key={item.id}
                  className={`border-b border-gray-100 last:border-0 ${item.isActive ? "" : "bg-gray-50/60"}`}
                  data-testid={`item-row-${item.id}`}
                >
                  <td className="px-3 py-2">
                    <ItemThumb
                      itemId={item.id}
                      hasPhoto={!!item.photoFile}
                      version={item.imageUploadedAt ?? ""}
                    />
                  </td>
                  <td className="px-3 py-2 font-medium">
                    <div className="flex items-center gap-1.5">
                      <span className={item.isActive ? "" : "text-gray-500"}>{item.name}</span>
                      {!item.isActive ? (
                        <span
                          className="rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600 font-normal border border-gray-200"
                          data-testid={`item-archived-badge-${item.id}`}
                        >
                          {t("items.status_archived")}
                        </span>
                      ) : null}
                      {item.isActive && threshold > 0 && isLowStock(item.stockMilli, threshold) ? (
                        <span className="rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-800">
                          {t("items.low_stock")}
                        </span>
                      ) : null}
                    </div>
                    {item.brand ? (
                      <div className="text-xs text-gray-500 font-normal">{item.brand}</div>
                    ) : null}
                  </td>
                  <td className="px-3 py-2 font-mono text-xs">{item.barcode}</td>
                  <td className="px-3 py-2">{item.categoryName ?? "—"}</td>
                  <td className="px-3 py-2 text-right">₹{formatPaise(item.pricePaise)}</td>
                  <td className="px-3 py-2 text-right" data-testid={`item-stock-${item.id}`}>
                    {formatQty(item.stockMilli)}
                  </td>
                  {isConnected ? (
                    <td className="px-3 py-2 text-center">
                      <span
                        data-testid={`item-status-${item.id}`}
                        className="inline-flex items-center rounded-full border border-gray-200 bg-gray-50 px-2 py-0.5 text-xs font-medium text-gray-700"
                      >
                        {item.publishState === "queued" ? t("items.status.pending")
                          : item.publishState === "live" ? t("items.status.live")
                          : item.publishState === "local_only" ? t("items.status.local") : t("items.status.hidden")}
                      </span>
                      {item.publishState === "queued" && typeof draftProblems[item.id] === "string" && (
                        <p className="mt-1 text-xs text-amber-800">{draftProblems[item.id]}</p>
                      )}
                      {item.remoteProductId !== null && billingEdits[String(item.id)] === "local" && (
                        <p className="mt-1 text-xs text-gray-600" data-testid={`item-billing-only-${item.id}`}>
                          {t("items.billing_only")}
                        </p>
                      )}
                      {item.remoteProductId !== null && billingEdits[String(item.id)] === "send" && (
                        <p className="mt-1 text-xs text-blue-700" data-testid={`item-sending-${item.id}`}>
                          {typeof draftProblems[item.id] === "string" ? draftProblems[item.id] : t("items.sending_changes")}
                        </p>
                      )}
                    </td>
                  ) : null}
                  <td className="px-3 py-2">
                    <div className="flex items-center gap-3">
                      <Link
                        to={`/items/${item.id}/edit`}
                        className="text-blue-600 hover:underline text-sm font-medium"
                      >
                        {t("common.edit")}
                      </Link>
                      {canSendItem && item.isActive && item.publishState === "local_only" && !item.variantGroup && (
                        <button type="button" disabled={sendingItem !== null}
                          className="text-sm font-medium text-blue-600 hover:underline"
                          title={t("items.publish_hint")}
                          onClick={() => void sendLocalItem(item)}
                          data-testid={`item-publish-${item.id}`}>
                          {t("items.send_marketplace")}
                        </button>
                      )}
                      {canSendItem && item.isActive && item.publishState === "queued" &&
                        !hasMarketplaceCategory(item) && (
                        <button type="button"
                          className="text-sm font-medium text-amber-700 hover:underline"
                          onClick={() => setCategoryFor(item)}
                          data-testid={`item-choose-category-${item.id}`}>
                          {t("publish_cat.choose_btn")}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void onToggleArchive(item)}
                        className={`text-sm font-medium hover:underline ${
                          item.isActive ? "text-amber-700" : "text-green-700"
                        }`}
                        data-testid={`item-toggle-archive-${item.id}`}
                      >
                        {item.isActive ? t("items.action_archive") : t("items.action_restore")}
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      )}
    </div>
  );
}
