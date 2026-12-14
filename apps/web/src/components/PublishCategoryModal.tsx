// SPDX-License-Identifier: Apache-2.0
/**
 * Choose an item's MyTownCart category in place, so publishing never has to
 * leave the Items screen for the MyTownCart page.
 */
import { useEffect, useMemo, useState } from "react";

import { groupMarketplaceCategories, suggestCategoryForItem } from "@mytowncart-billing/core";
import { MarketplaceError, type MarketplaceCategory } from "@mytowncart-billing/connector-mytowncart";
import type { Category, Item } from "@mytowncart-billing/storage";
import { t } from "../i18n";
import { assignMarketplaceCategory } from "../lib/categoryAssign";
import { getConnector } from "../lib/marketplace";
import { getRepository } from "../lib/repository";
import { Modal } from "./ui";

// Marketplace categories change rarely; reuse them for every popup this session.
let cachedMarketplace: MarketplaceCategory[] | null = null;

/** For tests. */
export function clearMarketplaceCategoryCache(): void {
  cachedMarketplace = null;
}

function errorText(err: unknown): string {
  if (err instanceof MarketplaceError) return err.message;
  return err instanceof Error ? err.message : String(err);
}

export function PublishCategoryModal({
  item,
  categories,
  confirmLabel,
  onClose,
  onDone,
}: {
  /** The item to categorise; null keeps the popup closed. */
  item: Item | null;
  categories: readonly Category[];
  confirmLabel: string;
  onClose(): void;
  /** Runs after the category is saved; publish the item here if needed. */
  onDone(item: Item): Promise<void> | void;
}) {
  const [marketplace, setMarketplace] = useState<MarketplaceCategory[] | null>(cachedMarketplace);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [choice, setChoice] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const itemId = item?.id ?? null;
  useEffect(() => {
    if (itemId === null) return;
    setError(null);
    setBusy(false);
    if (cachedMarketplace) return;
    let cancelled = false;
    setLoadError(null);
    getConnector()
      .listCategories()
      .then((list) => {
        cachedMarketplace = list;
        if (!cancelled) setMarketplace(list);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLoadError(t("mtc.mapping_failed", { message: errorText(err) }));
      });
    return () => {
      cancelled = true;
    };
  }, [itemId]);

  const groups = useMemo(() => (marketplace ? groupMarketplaceCategories(marketplace) : []), [marketplace]);
  const suggestion = useMemo(
    () => (item && marketplace ? suggestCategoryForItem(item.name, marketplace, []) : null),
    [item, marketplace],
  );

  // Start on the suggestion so a single click publishes.
  useEffect(() => {
    setChoice(suggestion?.id ?? "");
  }, [itemId, suggestion]);

  const localCategory = item?.categoryId != null ? categories.find((c) => c.id === item.categoryId) : undefined;
  const otherItemsShare = localCategory !== undefined;

  const confirm = async () => {
    if (!item || !marketplace) return;
    const picked = marketplace.find((c) => c.id === choice);
    if (!picked) return;
    setBusy(true);
    setError(null);
    try {
      await assignMarketplaceCategory(getRepository(), item, categories, { id: picked.id, name: picked.name });
      await onDone(item);
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={item !== null}
      onClose={() => {
        if (!busy) onClose();
      }}
      closable={!busy}
      title={t("publish_cat.title")}
      testId="publish-category-modal"
    >
      {item ? (
        <div className="space-y-4 text-sm">
          <p className="text-gray-700">{t("publish_cat.desc", { name: item.name })}</p>

          {loadError ? (
            <p role="alert" className="text-red-600" data-testid="publish-category-load-error">
              {loadError}
            </p>
          ) : marketplace === null ? (
            <p className="text-gray-500">{t("common.loading")}</p>
          ) : (
            <>
              {suggestion ? (
                <button
                  type="button"
                  className={`rounded border px-2 py-1 text-xs ${
                    choice === suggestion.id
                      ? "border-blue-400 bg-blue-100 text-blue-900"
                      : "border-blue-200 bg-blue-50 text-blue-800 hover:bg-blue-100"
                  }`}
                  data-testid="publish-category-suggest"
                  onClick={() => setChoice(suggestion.id)}
                >
                  {t("mtc.use_suggestion", { name: suggestion.name })}
                </button>
              ) : null}
              <label className="block">
                <span className="font-medium text-gray-800">{t("item_form.mtc_category")}</span>
                <select
                  className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-gray-900"
                  data-testid="publish-category-select"
                  value={choice}
                  onChange={(e) => setChoice(e.target.value)}
                >
                  <option value="">{t("mtc.pick_category")}</option>
                  {groups.map((g) => {
                    const opts = g.options.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ));
                    return g.label === null ? (
                      opts
                    ) : (
                      <optgroup key={g.label} label={g.label}>
                        {opts}
                      </optgroup>
                    );
                  })}
                </select>
              </label>
              {otherItemsShare ? (
                <p className="text-xs text-gray-600" data-testid="publish-category-shared-note">
                  {t("publish_cat.shared_note", { category: localCategory.name })}
                </p>
              ) : null}
            </>
          )}

          {error ? (
            <p role="alert" className="text-red-600" data-testid="publish-category-error">
              {error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              className="rounded border border-gray-300 bg-white px-3 py-1.5 hover:bg-gray-50 disabled:opacity-50"
              disabled={busy}
              onClick={onClose}
            >
              {t("common.cancel")}
            </button>
            <button
              type="button"
              className="rounded bg-blue-600 px-4 py-1.5 font-semibold text-white hover:bg-blue-700 disabled:bg-blue-300"
              disabled={busy || marketplace === null || choice === ""}
              data-testid="publish-category-confirm"
              onClick={() => void confirm()}
            >
              {busy ? t("common.saving") : confirmLabel}
            </button>
          </div>
        </div>
      ) : null}
    </Modal>
  );
}
