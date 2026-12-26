// SPDX-License-Identifier: Apache-2.0
/**
 * B5 two-way sync (roadmap §8.6), driven from MyTownCart → Sync.
 *
 * - push: durable, ordered, immutable source deliveries are claimed before
 *   network I/O and settled with the exact claim token. Retries reuse payloads.
 * - catalog: stock-neutral metadata upserts use the per-item content hash.
 * - pull: the remote stock feed advances `stock_cursor` in the same
 *   transaction as the applied moves, so a crash can neither replay nor
 *   skip a page.
 * - snapshot: the marketplace's current values are cached for the reconcile
 *   view. (Online orders are handled in the MyTownCart seller app.)
 */
import { isHosted } from "./hosted/mode";
import {
  MarketplaceError,
  type MarketplaceConnector,
  type RemoteItem,
  type PublishItem,
  type StockPush,
} from "@mytowncart-billing/connector-mytowncart";
import {
  externalIdOf,
  IMAGE_MIME,
  localIsoTimestamp,
  planPublish,
  reconcile,
  remoteHashOf,
  sniffImage,
  stockUnitsOf,
  type PublishItemInput,
  type ReconcileInput,
  type ReconcileRow,
  type RemoteItemRef,
} from "@mytowncart-billing/core";
import type {
  BillingRepository,
  Category,
  Item,
  ReconcileFix,
  RemoteItemLink,
} from "@mytowncart-billing/storage";

import { isInTauri, isLanServer } from "./repository";
import { pullMissingRemoteItems, pullPlatformProducts } from "./pullService";
import { loadPlatformOnly, removeFromPlatformOnly, savePlatformOnly } from "./platformOnly";
import { groupOf } from "./variantSync";
import { syncPhotos, uploadUnsentPhotos } from "./photoSync";
import { loadRemoteSeen, saveRemoteSeen } from "./remoteSeen";
import { descriptionFingerprint, toWireHtml } from "./richText";
import { bootstrapStock, recoverStockReconciliations } from "./reconcileFixes";
import { clearBillingEdits, loadBillingEdits } from "./billingEdits";

/** Server cap from `me/`; never ask for more. */
export const DEFAULT_BULK_MAX = 100;
const PULL_PAGE_CAP = 50;
const MAX_ATTEMPTS_WITH_BACKOFF = 10;

export interface SyncOutcome {
  at: string;
  pushedMoves: number;
  pulledMoves: number;
  restocked: number;
  catalogSent: number;
  catalogFailed: number;
  /** Items created here from MyTownCart-only products, and prices taken from MyTownCart. */
  pulledItems?: number;
  pulledPrices?: number;
  /** Names taken from MyTownCart. */
  pulledNames?: number;
  /** Descriptions (rich text) brought in from MyTownCart. */
  pulledDescriptions?: number;
  /** Main photos taken from MyTownCart (the later change wins). */
  pulledPhotos?: number;
  /** Items whose listing was deleted on MyTownCart, now back to Billing-only. */
  unlinkedItems?: number;
  /** Seconds until a throttled or paginated stock pull can be retried. */
  retryAfterSeconds?: number;
  /** Why individual hidden drafts are still waiting. */
  draftProblems?: Record<number, string>;
  /** Problems phrased for the seller, one line per failed step. */
  problems: string[];
}

export interface SyncDeps {
  repo: BillingRepository;
  connector: MarketplaceConnector;
  now(): Date;
  isApproved(): boolean;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function toPlanInputs(items: readonly Item[], categories: readonly Category[]): PublishItemInput[] {
  const mapped = new Map(categories.map((c) => [c.id, c.marketplaceCategoryId ?? null]));
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    barcode: item.barcode,
    categoryId: item.categoryId,
    unitKind: item.unitKind,
    pricePaise: item.pricePaise,
    mrpPaise: item.mrpPaise,
    stockMilli: item.stockMilli,
    isActive: item.isActive,
    photoPath: item.photoPath,
    marketplaceCategoryId: item.categoryId === null ? null : (mapped.get(item.categoryId) ?? null),
    lastPublishedHash: item.contentHash,
    marketplaceExternalId: item.marketplaceExternalId ?? null,
    description: toWireHtml(item.description ?? ""),
    brand: item.brand,
    customAttributes: item.customAttributes,
    catalogEntryId: item.catalogEntryId,
  }));
}


export async function runSync(
  deps: SyncDeps,
  options: {
    bulkMax?: number;
    serverCatalog?: boolean;
    force?: boolean;
    platformOnly?: boolean;
    /** Run the lightweight stock path without a catalog or photo scan. */
    stockOnly?: boolean;
    /** Whether this run should poll the stock feed (default true). */
    pullStock?: boolean;
    /** Keep items already on MyTownCart up to date: name, description, price, stock. Default on. */
    details?: boolean;
    /** Import listings from MyTownCart. Default on. */
    list?: boolean;
  } = {},
): Promise<SyncOutcome> {
  const { repo, connector } = deps;
  const now = deps.now();
  const outcome: SyncOutcome = {
    at: now.toISOString(),
    pushedMoves: 0,
    pulledMoves: 0,
    restocked: 0,
    catalogSent: 0,
    catalogFailed: 0,
    problems: [],
  };

  // Links as they stand before this run sends anything: only these can be
  // judged deleted on MyTownCart. An item linked during the run (a draft sent
  // or an item published meanwhile) is never mistaken for a deleted listing.
  const linkedAtStart = options.stockOnly ? [] :
    (await repo.listItems({ activeOnly: false }))
      .filter((item) => item.remoteProductId !== null)
      .map((item) => ({ ...item })); // a copy: a repository may hand out live objects
  const bulkMax = Math.min(Math.max(1, options.bulkMax ?? DEFAULT_BULK_MAX), DEFAULT_BULK_MAX);
  const details = options.details !== false;
  const list = options.list !== false;
  // Each claim persists its immutable request before any network I/O.
  // Pull stock (and activate any rotated epoch) before pushing so valid POS
  // sales are never sent against a stale fence.
  if (details) {
    try { await recoverStockReconciliations(repo, connector); }
    catch (err) { outcome.problems.push(`stock reconciliation: ${message(err)}`); }
    if (options.pullStock !== false) await pullStock(repo, connector, outcome, options.force);
    await pushStock(repo, connector, now, outcome, bulkMax);
  }
  // Items whose Billing edits were sent this run: the listing read below may
  // still show the old values, so the pull leaves them alone until next time.
  const justSent = new Set<number>();
  if (!options.stockOnly && details) {
    try {
      if (options.serverCatalog) {
        await sendHiddenDrafts(repo, connector, outcome);
        await sendBillingEdits(repo, connector, outcome, justSent);
      } else await pushCatalog(repo, connector, outcome);
    } catch (err) {
      outcome.problems.push(`catalog: ${message(err)}`);
    }
  }
  if (!options.stockOnly) await recordSnapshot(repo, connector, now, outcome, details, list, options.serverCatalog, justSent, linkedAtStart);
  if (!options.stockOnly && options.platformOnly) {
    await recordPlatformOnly(connector, now, outcome);
    if (list) await autoPullPlatformItems(repo, connector, outcome);
  }
  return outcome;
}

/** Ordered source deliveries; no netting, fresh retry keys or broad acknowledgement. */
async function pushStock(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  now: Date,
  outcome: SyncOutcome,
  bulkMax: number,
): Promise<void> {
  // A fixed cap prevents continuously arriving sales from extending this run.
  // Within each round we claim up to the remaining budget of eligible deliveries
  // and send them in one batch. Because `claimStockDelivery` never returns a
  // second pending move for an item whose earlier move isn't done yet, per-item
  // ordering is strictly preserved while distinct items are batched together.
  const nowIso = now.toISOString();
  const leaseUntilIso = new Date(now.getTime() + 120_000).toISOString();
  let totalProcessed = 0;
  while (totalProcessed < bulkMax) {
    const batch: { claim: Awaited<ReturnType<BillingRepository["claimStockDelivery"]>> & {}; move: StockPush }[] = [];
    let claimedAny = false;
    while (totalProcessed < bulkMax) {
      const claim = await repo.claimStockDelivery(nowIso, leaseUntilIso);
      if (!claim) break;
      claimedAny = true;
      totalProcessed++;
      let move: StockPush;
      try {
        move = JSON.parse(claim.payloadJson) as StockPush;
        if (!move || move.idempotencyKey !== claim.idempotencyKey ||
            typeof move.externalId !== "string" || !Number.isSafeInteger(move.deltaUnits) ||
            !["sale", "adjustment", "order_cancel"].includes(move.reason)) {
          throw new Error("Invalid immutable stock delivery");
        }
      } catch (err) {
        await repo.settleStockDelivery(claim.id, claim.claimToken, "quarantined", undefined, message(err));
        outcome.problems.push(`stock push: ${message(err)}`);
        continue;
      }
      batch.push({ claim, move });
    }
    if (batch.length === 0) {
      if (!claimedAny) break;
      continue;
    }
    let results;
    try {
      results = await connector.pushStock(batch.map((entry) => entry.move));
    } catch (err) {
      const errMsg = message(err);
      for (const { claim } of batch) {
        const attempts = Math.min(claim.attempts + 1, MAX_ATTEMPTS_WITH_BACKOFF);
        const delay = Math.min(30_000 * 2 ** attempts, 30 * 60_000);
        await repo.settleStockDelivery(claim.id, claim.claimToken, "retry", new Date(now.getTime() + delay).toISOString(), errMsg);
      }
      outcome.problems.push(`stock push: ${errMsg}`);
      break;
    }
    const byKey = new Map(results.map((entry) => [entry.idempotencyKey, entry]));
    let hitFenceError = false;
    for (const { claim, move } of batch) {
      const result = byKey.get(move.idempotencyKey);
      const definitive = result && (result.status === "applied" || result.status === "duplicate") && result.clamped === false;
      const fenceError = !definitive && result?.status === "error" && (
        result.error === "stale_generation_or_identity" ||
        (result.error !== null && /stale_generation|epoch|bootstrap_required/i.test(result.error))
      ) ? result.error : null;
      if (fenceError !== null) {
        const attempts = Math.min(claim.attempts + 1, MAX_ATTEMPTS_WITH_BACKOFF);
        const delay = Math.min(30_000 * 2 ** attempts, 30 * 60_000);
        await repo.setAppSetting("sync.stock_bootstrap_required", "true");
        await repo.settleStockDelivery(claim.id, claim.claimToken, "retry", new Date(now.getTime() + delay).toISOString(), fenceError);
        outcome.problems.push(`${move.externalId}: ${fenceError}`);
        hitFenceError = true;
        continue;
      }
      const detail = definitive ? undefined : result?.error ?? "Stock result is missing, rejected, clamped or unknown; review stock reconciliation";
      // A local settlement error is not a network retry: leave the exact claim
      // recoverable and do not acknowledge any other source for this item.
      await repo.settleStockDelivery(claim.id, claim.claimToken, definitive ? "done" : "quarantined", undefined, detail);
      if (definitive) outcome.pushedMoves++;
      else outcome.problems.push(`${move.externalId}: ${detail}`);
    }
    if (hitFenceError) break;
  }
}

interface FrozenDraft {
  openingStockMilli: number;
  payload?: PublishItem;
}

async function sendHiddenDrafts(repo: BillingRepository, connector: MarketplaceConnector, outcome: SyncOutcome): Promise<void> {
  const drafts = (await repo.listItems({ activeOnly: false })).filter(
    (item) => item.publishState === "queued" && item.remoteProductId === null,
  );
  if (drafts.length === 0) return;
  const report = (item: Item, error: string) => {
    (outcome.draftProblems ??= {})[item.id] = error;
    outcome.problems.push(`draft ${item.name}: ${error}`);
  };
  const ready: { item: Item; key: string; openingStockMilli: number; payload: PublishItem }[] = [];
  const unplanned: { item: Item; key: string; openingStockMilli: number }[] = [];
  for (const item of drafts) {
    const externalId = externalIdOf(item.id, item.marketplaceExternalId);
    const key = `catalog.draft.${externalId}`;
    const saved = await repo.getAppSetting(key);
    if (!item.isActive) {
      if (saved !== null) await repo.setAppSetting(key, null);
      continue;
    }
    if (item.variantGroup && saved === null) {
      report(item, "Create grouped variants in MyTownCart.");
      continue;
    }
    try {
      const parsed = saved === null ? null : JSON.parse(saved) as FrozenDraft | number;
      const openingStockMilli = typeof parsed === "number" ? parsed : parsed?.openingStockMilli ?? item.stockMilli;
      if (parsed !== null && stockUnitsOf(openingStockMilli) === null) throw new Error("Invalid saved opening stock.");
      unplanned.push({ item, key, openingStockMilli });
    } catch (err) {
      report(item, message(err));
    }
  }

  if (unplanned.length > 0) {
    try {
      const [categories, marketplace] = await Promise.all([repo.listCategories(), connector.listCategories()]);
      const mappings = categories.map((category) => ({
        ...category,
        marketplaceCategoryId: category.marketplaceCategoryId ??
          marketplace.find((entry) => entry.name.trim().toLowerCase() === category.name.trim().toLowerCase())?.id ?? null,
      }));
      const candidates = new Map(unplanned.map((entry) => [entry.item.id, entry]));
      const plan = planPublish(toPlanInputs(unplanned.map(({ item, openingStockMilli }) => ({
        ...item, stockMilli: openingStockMilli,
      })), mappings), marketplace);
      for (const blocked of plan.blocked) {
        const candidate = candidates.get(blocked.id);
        if (candidate) report(candidate.item, blocked.reason.message);
      }
      for (const { input, externalId, hash } of plan.ready) {
        const candidate = candidates.get(input.id);
        if (!candidate) continue;
        const { openingStockMilli, key } = candidate;
        const payload: PublishItem = {
          externalId, name: input.name.trim(), pricePaise: input.pricePaise,
          mrpPaise: input.mrpPaise, stockUnits: openingStockMilli / 1000,
          barcode: input.barcode || null, categoryId: input.marketplaceCategoryId!,
          contentHash: hash, description: input.description, brand: input.brand,
          customAttributes: input.customAttributes, catalogEntryId: input.catalogEntryId,
          createHidden: true, isActive: false,
        };
        try {
          // Freeze only openingStockMilli so sales made while offline replay cleanly
          // via the outbox, while edits to mutable fields (name/price/etc.) stay fresh.
          await repo.setAppSetting(key, JSON.stringify({ openingStockMilli } satisfies FrozenDraft));
          ready.push({ ...candidate, payload });
        } catch (err) {
          report(candidate.item, message(err));
        }
      }
    } catch (err) {
      for (const { item } of unplanned) report(item, message(err));
    }
  }
  if (ready.length === 0) return;
  const results = await connector.upsertItems(ready.map(({ payload }) => payload));
  const byId = new Map(results.map((result) => [result.externalId, result]));
  const accepted = [];
  for (const { item, key, payload, openingStockMilli } of ready) {
    const result = byId.get(payload.externalId);
    if (result?.status === "error") {
      // The server rejected this item explicitly. Allow corrections while
      // preserving the opening balance used by any earlier attempt.
      try {
        await repo.setAppSetting(key, JSON.stringify({ openingStockMilli } satisfies FrozenDraft));
      } catch (err) {
        report(item, message(err));
        continue;
      }
    }
    if (!result?.productId || !result.variantId || result.status === "error") {
      report(item, result?.error ?? "Marketplace did not confirm creation");
      continue;
    }
    accepted.push({ item, externalId: payload.externalId, result, hash: payload.contentHash, openingStockMilli });
  }
  for (let i = 0; i < accepted.length; i += 200) {
    const batch = accepted.slice(i, i + 200);
    let snapshot;
    try {
      snapshot = await connector.stockSnapshot(batch.map((entry) => entry.externalId));
    } catch (err) {
      for (const { item } of batch) report(item, message(err));
      continue;
    }
    const stock = new Map(snapshot.items.map((entry) => [entry.externalId, entry]));
    for (const entry of batch) {
      const baseline = stock.get(entry.externalId);
      if (!baseline || baseline.variantId !== entry.result.variantId) {
        report(entry.item, "Marketplace variant changed.");
        continue;
      }
      try {
        await repo.recordPublish([{
          itemId: entry.item.id,
          state: entry.result.visible ? "live" : "hidden",
          remoteProductId: entry.result.productId,
          remoteVariantId: entry.result.variantId,
          contentHash: entry.hash,
          draft: { openingStockMilli: entry.openingStockMilli, baseline: {
            ...baseline, epoch: snapshot.epoch, sequence: snapshot.watermark,
          } },
        }], new Map());
        outcome.catalogSent++;
      } catch (err) {
        report(entry.item, message(err));
      }
    }
  }
}

/**
 * Items the seller saved with "Save in Billing & MyTownCart" (see billingEdits).
 * Sends their name, price, MRP, barcode and description to the existing
 * MyTownCart listing. Catalog writes are stock-neutral on the server, so stock
 * is untouched. An item that fails stays marked and is sent again next sync.
 */
async function sendBillingEdits(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  outcome: SyncOutcome,
  justSent: Set<number>,
): Promise<void> {
  const edits = await loadBillingEdits(repo);
  const ids = new Set(Object.entries(edits).flatMap(([id, mode]) => (mode === "send" ? [Number(id)] : [])));
  if (ids.size === 0) return;
  const report = (item: Item, error: string) => {
    (outcome.draftProblems ??= {})[item.id] = error;
    outcome.problems.push(`update ${item.name}: ${error}`);
    outcome.catalogFailed += 1;
  };
  const all = (await repo.listItems({ activeOnly: false })).map((item) => ({
    ...item,
    customAttributes: item.customAttributes ? { ...item.customAttributes } : {},
  }));
  const items = all.filter((item) => ids.has(item.id));
  // Deleted items, and items neither linked nor waiting to be created, have
  // nothing to update; forget them. A queued item keeps its mark until
  // MyTownCart creates it, then its photos go up in the same way.
  const gone = [...ids].filter((id) => !items.some((item) =>
    item.id === id && (item.remoteProductId || item.publishState === "queued")));
  if (gone.length > 0) await clearBillingEdits(repo, gone, "send");
  const linked = items.filter((item) => item.remoteProductId);
  if (linked.length === 0) return;

  const [categories, marketplace] = await Promise.all([repo.listCategories(), connector.listCategories()]);
  const plan = planPublish(toPlanInputs(linked, categories), marketplace);
  const byId = new Map(linked.map((item) => [item.id, item]));
  for (const blocked of plan.blocked) {
    const item = byId.get(blocked.id);
    if (item) report(item, blocked.reason.message);
  }
  if (plan.ready.length === 0) return;
  const sent = plan.ready.map((entry) => ({ entry, item: byId.get(entry.input.id)! }));
  const results = await connector.upsertItems(sent.map(({ entry, item }) => ({
    externalId: entry.externalId,
    name: entry.input.name.trim(),
    pricePaise: entry.input.pricePaise,
    mrpPaise: entry.input.mrpPaise,
    stockUnits: stockUnitsOf(entry.input.stockMilli) ?? 0,
    barcode: entry.input.barcode === "" ? null : entry.input.barcode,
    categoryId: entry.input.marketplaceCategoryId as string,
    existingLink: { productId: item.remoteProductId!, variantId: item.remoteVariantId },
    contentHash: entry.hash,
    description: entry.input.description,
    clearDescription: entry.input.description === "",
    brand: entry.input.brand,
    customAttributes: entry.input.customAttributes,
    catalogEntryId: entry.input.catalogEntryId,
    ...groupOf(item),
  })));
  const byExternal = new Map(results.map((r) => [r.externalId, r]));
  const done: { item: Item; result: (typeof results)[number]; hash: string; externalId: string }[] = [];
  for (const { entry, item } of sent) {
    const result = byExternal.get(entry.externalId);
    if (!result || result.status === "error" || result.productId !== item.remoteProductId) {
      report(item, result?.error ?? "MyTownCart listing changed");
      continue;
    }
    done.push({ item, result, hash: entry.hash, externalId: entry.externalId });
  }
  if (done.length === 0) return;
  // Photos MyTownCart doesn't have yet go too. A failed upload keeps the item
  // marked, so it is sent again next sync.
  const visibleAfterPhotos = new Set<number>();
  const photoFailed = new Set<number>();
  for (const { item, externalId } of done) {
    try {
      const photos = await uploadUnsentPhotos(repo, connector, item, externalId);
      if (photos.visible) visibleAfterPhotos.add(item.id);
    } catch (err) {
      photoFailed.add(item.id);
      (outcome.draftProblems ??= {})[item.id] = `Photo not sent: ${message(err)}`;
      outcome.problems.push(`photo ${item.name}: ${message(err)}`);
    }
  }
  await repo.recordPublish(
    done.map(({ item, result, hash }) => ({
      itemId: item.id,
      state: result.visible || visibleAfterPhotos.has(item.id) ? "live" : "hidden",
      remoteProductId: result.productId,
      remoteVariantId: result.variantId,
      contentHash: hash,
    })),
    new Map(categories.flatMap((c) =>
      c.marketplaceCategoryId === null ? [] : [[c.id, c.marketplaceCategoryId] as const])),
  );
  outcome.catalogSent += done.length;
  for (const { item } of done) justSent.add(item.id);
  // Forget only items not edited again while this send was running.
  const now = new Map((await repo.listItems({ activeOnly: false })).map((item) => [item.id, item]));
  const unchanged = done.filter(({ item }) => {
    const current = now.get(item.id);
    return current !== undefined && !photoFailed.has(item.id) &&
      current.name === item.name &&
      current.pricePaise === item.pricePaise &&
      current.mrpPaise === item.mrpPaise &&
      current.barcode === item.barcode &&
      (current.description ?? "") === (item.description ?? "") &&
      current.categoryId === item.categoryId &&
      (current.brand ?? "") === (item.brand ?? "") &&
      JSON.stringify(current.customAttributes ?? {}) === JSON.stringify(item.customAttributes ?? {}) &&
      (current.catalogEntryId ?? null) === (item.catalogEntryId ?? null);
  });
  await clearBillingEdits(repo, unchanged.map(({ item }) => item.id), "send");
}

async function pushCatalog(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  outcome: SyncOutcome,
): Promise<void> {
  const [items, categories, marketplace] = await Promise.all([
    repo.listItems({ activeOnly: false }),
    repo.listCategories(),
    connector.listCategories(),
  ]);
  if (marketplace.length === 0) return;

  const linked = new Map(items.flatMap((item) => item.remoteProductId
    ? [[item.id, { item, productId: item.remoteProductId, variantId: item.remoteVariantId }] as const]
    : []));
  const plan = planPublish(toPlanInputs(items, categories), marketplace);
  const changed = plan.ready.flatMap((entry) => {
    const link = linked.get(entry.input.id);
    return link && entry.input.lastPublishedHash !== entry.hash ? [{ ...entry, ...link }] : [];
  });
  if (changed.length === 0) return;

  // The seller emptied a description that had text at the last look → say so
  // explicitly. An empty value is otherwise never sent, so a description written
  // on MyTownCart is never blanked by accident.
  const descBaseline = await loadDescBaseline(repo);
  const emptyFp = descriptionFingerprint("");
  try {
    const results = await connector.upsertItems(
      changed.map((r) => ({
        externalId: r.externalId,
        name: r.input.name.trim(),
        pricePaise: r.input.pricePaise,
        mrpPaise: r.input.mrpPaise,
        stockUnits: stockUnitsOf(r.input.stockMilli) ?? 0,
        barcode: r.input.barcode === "" ? null : r.input.barcode,
        categoryId: r.input.marketplaceCategoryId as string,
        existingLink: { productId: r.productId, variantId: r.variantId },
        contentHash: r.hash,
        description: r.input.description,
        clearDescription:
          descriptionFingerprint(r.input.description ?? "") === emptyFp &&
          descBaseline[r.externalId] !== undefined &&
          descBaseline[r.externalId]!.l !== emptyFp,
        brand: r.input.brand,
        customAttributes: r.input.customAttributes,
        catalogEntryId: r.input.catalogEntryId,
        ...groupOf(r.item),
      })),
    );
    const byExternal = new Map(results.map((r) => [r.externalId, r]));

    // Upload pending photos only for listings the marketplace reports as live.
    for (const r of changed) {
      const result = byExternal.get(r.externalId);
      if (!result?.visible || result.status === "error" || result.productId !== r.productId) continue;
      const { item } = r;
      try {
        const images = await repo.listItemImages(item.id);
        if (images.length > 0) {
          const sorted = [...images].sort(
            (a, b) => (b.isMain ? 1 : 0) - (a.isMain ? 1 : 0) || a.position - b.position,
          );
          for (const img of sorted) {
            if (img.imageUploadedAt === null) {
              try {
                const photo = await repo.readItemImage(img.id);
                if (photo && photo.imageHash === img.imageHash) {
                  const blob = new Blob([photo.bytes as BlobPart], {
                    type: IMAGE_MIME[sniffImage(photo.bytes) ?? "jpeg"],
                  });
                  await connector.uploadImage(r.externalId, blob, img.isMain, { preserveVisibility: true });
                  await repo.recordImageUploads([
                    {
                      itemId: item.id,
                      imageHash: img.imageHash,
                      uploadedAt: localIsoTimestamp(new Date()),
                    },
                  ]);
                }
              } catch {
                // Failure to upload a photo must not abort catalog sync
              }
            }
          }
        } else if (
          item.photoFile !== "" &&
          item.imageHash !== null &&
          item.imageUploadedAt === null
        ) {
          const photo = await repo.readItemPhoto(item.id);
          if (photo && photo.imageHash === item.imageHash) {
            const blob = new Blob([photo.bytes as BlobPart], {
              type: IMAGE_MIME[sniffImage(photo.bytes) ?? "jpeg"],
            });
            await connector.uploadImage(r.externalId, blob, true, { preserveVisibility: true });
            await repo.recordImageUploads([
              {
                itemId: item.id,
                imageHash: item.imageHash,
                uploadedAt: localIsoTimestamp(new Date()),
              },
            ]);
          }
        }
      } catch {
        // Failure to inspect or upload photos must not abort catalog sync
      }
    }

    await repo.recordPublish(
      changed.flatMap((r) => {
        const result = byExternal.get(r.externalId);
        if (!result || result.status === "error" || result.productId !== r.productId) {
          outcome.catalogFailed += 1;
          outcome.problems.push(`catalog ${r.input.name}: ${result?.error ?? "marketplace link changed"}`);
          return [];
        }
        outcome.catalogSent += 1;
        return [{
          itemId: r.input.id,
          state: result.visible ? "live" : "hidden",
          remoteProductId: result.productId,
          remoteVariantId: result.variantId,
          contentHash: r.hash,
        }];
      }),
      new Map(
        categories.flatMap((c) =>
          c.marketplaceCategoryId === null ? [] : [[c.id, c.marketplaceCategoryId] as const],
        ),
      ),
    );
  } catch (err) {
    outcome.problems.push(`catalog: ${message(err)}`);
  }
}

async function pullStock(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  outcome: SyncOutcome,
  force = false,
): Promise<void> {
  let expectedCursor = await repo.getSyncCursor("stock");
  const stored = Number(expectedCursor ?? "0");
  let cursor = Number.isSafeInteger(stored) && stored >= 0 ? stored : 0;
  let attemptedBootstrap = false;

  const autoBootstrap = async (): Promise<string | null> => {
    attemptedBootstrap = true;
    // Never silently overwrite local stock or discard unsent POS sales when
    // pending or quarantined outbox rows exist for linked items.
    const linkedExternalIds = new Set(
      (await repo.listItems({ activeOnly: false }))
        .filter((item) => item.remoteProductId !== null || item.remoteVariantId !== null)
        .map((item) => externalIdOf(item.id, item.marketplaceExternalId)),
    );
    const blockedOutbox = [
      ...(await repo.listOutbox("pending")),
      ...(await repo.listOutbox("quarantined")),
    ].filter((row) => linkedExternalIds.has(row.externalId));
    if (blockedOutbox.length > 0) {
      await repo.setAppSetting("sync.stock_bootstrap_required", "true");
      throw new Error("Stock bootstrap required; reconcile pending local stock changes first.");
    }
    await bootstrapStock(repo, connector, true);
    expectedCursor = await repo.getSyncCursor("stock");
    const nextStored = Number(expectedCursor ?? "0");
    cursor = Number.isSafeInteger(nextStored) && nextStored >= 0 ? nextStored : 0;
    return repo.getAppSetting("sync.stock_epoch");
  };

  try {
    const hasLinked = (await repo.listItems({ activeOnly: false })).some(
      (item) => item.remoteProductId !== null || item.remoteVariantId !== null,
    );
    if (!hasLinked) return;

    let epoch = await repo.getAppSetting("sync.stock_epoch");
    const needsBootstrap = !epoch || (await repo.getAppSetting("sync.stock_bootstrap_required")) === "true";
    if (needsBootstrap) {
      epoch = await autoBootstrap();
    }
    if (!epoch) return;
    let activeEpoch: string = epoch;

    let continuation: string | undefined;
    for (let page = 0; page < PULL_PAGE_CAP; page++) {
      let feed;
      try {
        feed = await connector.pullStock(cursor, { force, continuation, epoch: activeEpoch });
        if (feed.epoch !== activeEpoch) {
          throw new MarketplaceError("bootstrap_required", "Stock feed epoch changed; bootstrap required", 409);
        }
      } catch (err) {
        const isBootstrapErr =
          (err instanceof MarketplaceError && (err.status === 409 || err.code === "bootstrap_required")) ||
          (err instanceof Error && err.message.toLowerCase().includes("bootstrap required"));
        if (isBootstrapErr && !attemptedBootstrap) {
          const nextEpoch = await autoBootstrap();
          if (!nextEpoch) return;
          activeEpoch = nextEpoch;
          continuation = undefined;
          feed = await connector.pullStock(cursor, { force, continuation, epoch: activeEpoch });
          if (feed.epoch !== activeEpoch) {
            throw new MarketplaceError("bootstrap_required", "Stock feed epoch changed; bootstrap required", 409);
          }
        } else {
          throw err;
        }
      }
      if (feed.nextCursor === cursor && feed.moves.length === 0) {
        if (feed.hasMore) throw new Error("stock feed did not advance its cursor");
        break;
      }
      if (!Number.isSafeInteger(feed.nextCursor) || feed.nextCursor <= cursor) {
        throw new Error("stock feed returned an invalid cursor");
      }
      const applied = await repo.applyStockPull(
        expectedCursor,
        String(feed.nextCursor),
        feed.moves.map((m) => ({
          externalId: m.externalId,
          deltaUnits: m.deltaUnits,
          reason: m.reason,
          createdAt: m.createdAt,
          epoch: m.epoch ?? feed.epoch,
          sequence: m.sequence,
        })),
      );
      outcome.pulledMoves += applied.filter((a) => a.itemId !== null).length;
      cursor = feed.nextCursor;
      expectedCursor = String(cursor);
      if (feed.hasMore === false) break;
      continuation = feed.continuation ?? undefined;
      // No continuation token: resume from the committed cursor after the
      // polling interval instead of repeatedly hitting 429.
      if (!force && !continuation) {
        outcome.retryAfterSeconds = 120;
        break;
      }
      if (page === PULL_PAGE_CAP - 1) outcome.retryAfterSeconds = 120;
    }
  } catch (err) {
    if (err instanceof MarketplaceError && err.status === 429) {
      outcome.retryAfterSeconds = Math.max(1, err.retryAfterSeconds ?? 120);
    } else {
      if (
        (err instanceof MarketplaceError && (err.status === 409 || err.code === "bootstrap_required")) ||
        (err instanceof Error && err.message.toLowerCase().includes("bootstrap required"))
      ) {
        await repo.setAppSetting("sync.stock_bootstrap_required", "true");
      }
      outcome.problems.push(`stock pull: ${message(err)}`);
    }
  }
}

function remoteItemHash(r: RemoteItem): string {
  // The name goes last: it may itself contain ":".
  const base = `${r.pricePaise}:${r.stockUnits}:${r.isActive ? 1 : 0}`;
  return r.name === undefined ? base : `${base}:${r.name}`;
}

function toLinks(remote: readonly RemoteItem[]): RemoteItemLink[] {
  return remote.map((r) => ({
    externalId: r.externalId,
    productId: r.productId,
    variantId: r.variantId,
    stockUnits: r.stockUnits,
    pricePaise: r.pricePaise,
    remoteHash: remoteItemHash(r),
  }));
}

async function recordSnapshot(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  now: Date,
  outcome: SyncOutcome,
  details = false,
  importListings = false,
  serverCatalog = false,
  justSent: ReadonlySet<number> = new Set(),
  linkedBefore: readonly Item[] = [],
): Promise<void> {
  try {
    const remoteItems = await connector.listRemoteItems();
    await unlinkDeletedListings(repo, linkedBefore, remoteItems, outcome, justSent);
    if (importListings) {
      try {
        const imported = await pullMissingRemoteItems(repo, connector, remoteItems);
        if (imported.pulled.length > 0) outcome.pulledItems = imported.pulled.length;
        for (const f of imported.failed) outcome.problems.push(`pull ${f.name}: ${f.error}`);
      } catch (err) {
        outcome.problems.push(`pull: ${message(err)}`);
      }
    }
    if (details) {
      await pullFromRemote(repo, remoteItems, outcome, serverCatalog, justSent);
      try {
        const items = await repo.listItems({ activeOnly: false });
        const byExternal = new Map(items.map((i) => [externalIdOf(i.id, i.marketplaceExternalId), i]));
        const photos = await syncPhotos(
          repo,
          connector,
          remoteItems,
          (externalId, productId) => {
            const item = byExternal.get(externalId);
            return item?.remoteProductId === productId && !justSent.has(item.id) ? item.id : null;
          },
        );
        if (photos.pulled > 0) outcome.pulledPhotos = photos.pulled;
        outcome.problems.push(...photos.problems);
      } catch (err) {
        outcome.problems.push(`photos: ${message(err)}`);
      }
    }
    const links = toLinks(remoteItems);
    await saveRemoteSeen(links, now, repo);
    await repo.recordRemoteCatalog(links);
  } catch (err) {
    outcome.problems.push(`catalog read: ${message(err)}`);
  }
}

/**
 * A listing deleted on MyTownCart (the seller app or admin) leaves the local
 * item linked to a product that no longer exists, so it kept showing "Live".
 * The listing read is complete (it throws rather than stop early) and includes
 * hidden products, so a linked item missing from it was deleted: unlink it and
 * put it back to Billing-only. Publishing it again creates a fresh listing.
 */
async function unlinkDeletedListings(
  repo: BillingRepository,
  linkedBefore: readonly Item[],
  remote: readonly RemoteItem[],
  outcome: SyncOutcome,
  justSent: ReadonlySet<number>,
): Promise<void> {
  const externalIds = new Set(remote.map((r) => r.externalId));
  const productIds = new Set(remote.map((r) => r.productId));
  const variantIds = new Set(remote.map((r) => r.variantId).filter(Boolean));
  const gone = linkedBefore.filter((item) => {
    if (justSent.has(item.id)) return false;
    const externalId = externalIdOf(item.id, item.marketplaceExternalId);
    if (item.remoteVariantId) {
      return !externalIds.has(externalId) && !variantIds.has(item.remoteVariantId);
    }
    return !externalIds.has(externalId) && !productIds.has(item.remoteProductId!) &&
      !externalIds.has(item.remoteProductId!);
  });
  if (gone.length === 0) return;
  const current = new Map((await repo.listItems({ activeOnly: false })).map((item) => [item.id, item]));
  const unlinkedIds: number[] = [];
  for (const item of gone) {
    // Re-linked or re-published since the listing was read: leave it alone.
    if (current.get(item.id)?.remoteProductId !== item.remoteProductId) continue;
    try {
      await repo.applyReconcileFixes([{
        itemId: item.id,
        externalId: externalIdOf(item.id, item.marketplaceExternalId),
        kind: "missing_remote",
        pullToLocal: false,
      }]);
      unlinkedIds.push(item.id);
    } catch (err) {
      outcome.problems.push(`unlink ${item.name}: ${message(err)}`);
    }
  }
  if (unlinkedIds.length > 0) {
    await clearBillingEdits(repo, unlinkedIds);
    outcome.unlinkedItems = unlinkedIds.length;
  }
}

/**
 * A price or name edited on MyTownCart comes here, but only when this app has
 * not changed it since the last look (so a local edit is never overwritten; it
 * is pushed instead by the catalog step). The last look is `item.remoteHash`
 * ("price:stock:active:name"); with no recorded name there is nothing to compare.
 */
async function pullFromRemote(
  repo: BillingRepository,
  remote: readonly RemoteItem[],
  outcome: SyncOutcome,
  serverCatalog = false,
  justSent: ReadonlySet<number> = new Set(),
): Promise<void> {
  const byExternal = new Map(remote.map((r) => [r.externalId, r]));
  const priceFixes: ReconcileFix[] = [];
  const renames: Item[] = [];
  const renamedTo = new Map<number, string>();
  const descBaseline = await loadDescBaseline(repo);
  const nextBaseline: DescBaseline = {};
  const describedAs = new Map<number, string>();
  // Billing-only or not-yet-sent edits keep Billing's name, price and description.
  const billingEdits = await loadBillingEdits(repo);
  const snapshotById = new Map<number, Item>();
  for (const item of await repo.listItems({ activeOnly: false })) {
    snapshotById.set(item.id, item);
    const r =
      byExternal.get(externalIdOf(item.id, item.marketplaceExternalId)) ??
      (item.remoteProductId === null ? undefined : byExternal.get(item.remoteProductId));
    if (!r || item.remoteProductId !== r.productId ||
        (item.remoteVariantId && item.remoteVariantId !== r.variantId)) continue;
    if (billingEdits[String(item.id)] !== undefined || justSent.has(item.id)) {
      const seen = descBaseline[r.externalId];
      if (seen !== undefined) nextBaseline[r.externalId] = seen;
      continue;
    }
    const remoteDesc = r.description;
    if (remoteDesc !== undefined) {
      const localFp = descriptionFingerprint(item.description ?? "");
      const remoteFp = descriptionFingerprint(remoteDesc);
      const seen = descBaseline[r.externalId];
      // Changed on MyTownCart since the last look, untouched here → take theirs.
      // Changed in both places → this app wins and pushes (the content hash differs).
      if ((serverCatalog && remoteFp !== localFp) || (seen !== undefined && seen.r !== remoteFp && seen.l === localFp)) {
        describedAs.set(item.id, remoteDesc);
        nextBaseline[r.externalId] = { l: remoteFp, r: remoteFp };
      } else if (seen !== undefined && seen.l !== localFp && localFp === descriptionFingerprint("") && seen.r === remoteFp) {
        // Cleared here and not yet pushed: keep the baseline so the clear is retried.
        nextBaseline[r.externalId] = seen;
      } else {
        nextBaseline[r.externalId] = { l: localFp, r: remoteFp };
      }
    }
    if (!serverCatalog && item.remoteHash === null) continue;
    const parts = item.remoteHash?.split(":") ?? [];
    const before = Number(parts[0]);
    // Remote changed since last look; local unchanged since then → take the remote value.
    if (r.pricePaise > 0 && r.pricePaise !== item.pricePaise &&
        (serverCatalog || (Number.isFinite(before) && item.pricePaise === before))) {
      priceFixes.push({
        itemId: item.id,
        externalId: r.externalId,
        kind: "price",
        pricePaise: r.pricePaise,
        pullToLocal: true,
      });
    }
    const nameBefore = parts.length >= 4 ? parts.slice(3).join(":") : null;
    const nameNow = (serverCatalog && r.variantGroup ? "" : (r.name ?? "")).trim();
    if (nameNow !== "" && nameNow !== item.name && (serverCatalog || item.name === nameBefore)) {
      renames.push(item);
      renamedTo.set(item.id, nameNow);
    }
  }
  if (renames.length > 0 || priceFixes.length > 0) {
    const latestEdits = await loadBillingEdits(repo);
    const latestById = new Map((await repo.listItems({ activeOnly: false })).map((i) => [i.id, i]));
    let appliedRenames = 0;
    for (const item of renames) {
      if (latestEdits[String(item.id)] !== undefined) continue;
      const latest = latestById.get(item.id);
      // Skip if the item was deleted or edited locally while remote sync was in flight.
      if (!latest || latest.name !== item.name) continue;
      await repo.upsertItem({
        id: latest.id,
        name: renamedTo.get(item.id) ?? latest.name,
        barcode: latest.barcode,
        categoryId: latest.categoryId,
        unitKind: latest.unitKind,
        pricePaise: latest.pricePaise,
        mrpPaise: latest.mrpPaise,
        taxRateBp: latest.taxRateBp,
        openingStockMilli: 0,
        isActive: latest.isActive,
        hsnCode: latest.hsnCode,
        costPricePaise: latest.costPricePaise,
        description: latest.description,
        brand: latest.brand,
        customAttributes: latest.customAttributes,
        catalogEntryId: latest.catalogEntryId,
        variantGroup: latest.variantGroup,
        variantOptions: latest.variantOptions,
      });
      appliedRenames++;
    }
    const safePriceFixes = priceFixes.filter((fix) => {
      if (latestEdits[String(fix.itemId)] !== undefined) return false;
      const snapshot = snapshotById.get(fix.itemId);
      const latest = latestById.get(fix.itemId);
      return Boolean(latest && snapshot && latest.pricePaise === snapshot.pricePaise);
    });
    if (safePriceFixes.length > 0) {
      await repo.applyReconcileFixes(safePriceFixes);
      outcome.pulledPrices = safePriceFixes.length;
    }
    if (appliedRenames > 0) outcome.pulledNames = appliedRenames;
  }

  // Pull descriptions (rich-text HTML, as stored on MyTownCart). Re-read both
  // items and billingEdits so a concurrent local edit is never overwritten.
  if (describedAs.size > 0) {
    const latestEdits = await loadBillingEdits(repo);
    let appliedDescriptions = 0;
    for (const item of await repo.listItems({ activeOnly: false })) {
      const html = describedAs.get(item.id);
      if (html === undefined) continue;
      if (latestEdits[String(item.id)] !== undefined) continue;
      const snapshot = snapshotById.get(item.id);
      if (snapshot && (item.description ?? "") !== (snapshot.description ?? "")) continue;
      await repo.upsertItem({
        id: item.id,
        name: item.name,
        barcode: item.barcode,
        categoryId: item.categoryId,
        unitKind: item.unitKind,
        pricePaise: item.pricePaise,
        mrpPaise: item.mrpPaise,
        taxRateBp: item.taxRateBp,
        openingStockMilli: 0,
        isActive: item.isActive,
        hsnCode: item.hsnCode,
        costPricePaise: item.costPricePaise,
        description: html,
        brand: item.brand,
        customAttributes: item.customAttributes,
        catalogEntryId: item.catalogEntryId,
        variantGroup: item.variantGroup,
        variantOptions: item.variantOptions,
      });
      appliedDescriptions++;
    }
    if (appliedDescriptions > 0) outcome.pulledDescriptions = appliedDescriptions;
  }
  if (remote.some((r) => r.description !== undefined)) await saveDescBaseline(repo, nextBaseline);
}

/** What each side's description looked like at the last look: fingerprints, never the text. */
type DescBaseline = Record<string, { l: string; r: string }>;
const DESC_BASELINE_KEY = "sync.desc_baseline";

async function loadDescBaseline(repo: BillingRepository): Promise<DescBaseline> {
  try {
    return JSON.parse((await repo.getAppSetting(DESC_BASELINE_KEY)) ?? "{}") as DescBaseline;
  } catch {
    return {};
  }
}

async function saveDescBaseline(repo: BillingRepository, baseline: DescBaseline): Promise<void> {
  await repo.setAppSetting(DESC_BASELINE_KEY, JSON.stringify(baseline));
}


/**
 * Products made on MyTownCart become local items, linked so later syncs update
 * them. A product whose link failed is remembered and left for the manual Pull
 * button, so one bad product cannot create a new local item on every run.
 */
async function autoPullPlatformItems(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  outcome: SyncOutcome,
): Promise<void> {
  try {
    const snapshot = await loadPlatformOnly();
    if (snapshot === null) return;
    const todo = snapshot.items.filter((p) => p.variantId !== null);
    if (todo.length === 0) return;
    const result = await pullPlatformProducts(repo, connector, todo, await connector.listCategories());
    if (result.pulled.length > 0) {
      await removeFromPlatformOnly(result.pulled);
      outcome.pulledItems = (outcome.pulledItems ?? 0) + result.pulled.length;
    }
    for (const f of result.failed) outcome.problems.push(`pull ${f.name}: ${f.error}`);
  } catch (err) {
    outcome.problems.push(`pull: ${message(err)}`);
  }
}

async function recordPlatformOnly(
  connector: MarketplaceConnector,
  now: Date,
  outcome: SyncOutcome,
): Promise<void> {
  try {
    await savePlatformOnly(await connector.listPlatformProducts(), now);
  } catch (err) {
    outcome.problems.push(`platform read: ${message(err)}`);
  }
}

/** Refresh reconciliation evidence without pushing any catalog or stock changes. */
export async function refreshReconcileEvidence(repo: BillingRepository, connector: MarketplaceConnector): Promise<void> {
  await saveRemoteSeen(toLinks(await connector.listRemoteItems()), new Date(), repo);
}

/** Differences from the last usable snapshot, or null when no snapshot is available. */
export async function getReconcileSnapshot(
  repo: BillingRepository,
  now: Date = new Date(),
): Promise<ReconcileRow[] | null> {
  return (await getReconcileReview(repo, now))?.rows ?? null;
}

export async function getReconcileReview(repo: BillingRepository, now: Date = new Date()) {
  const seen = await loadRemoteSeen(now, repo);
  if (seen === null) return null;
  const items = await repo.listItems({ activeOnly: false });
  const remote = new Map<string, RemoteItemRef>();
  // remoteHash is "price:stock:active:name"; a snapshot without it counts as active.
  for (const link of seen.values()) {
    remote.set(link.externalId, { ...link, isActive: link.remoteHash.split(":")[2] !== "0" });
  }
  const seenProductIds = new Set([...seen.values()].map((link) => link.productId));
  const conflicts = items.filter((item) => {
    if (!item.remoteProductId) return false;
    const link = seen.get(externalIdOf(item.id, item.marketplaceExternalId));
    return link ? Boolean(link.productId && (link.productId !== item.remoteProductId ||
      (item.remoteVariantId && link.variantId && link.variantId !== item.remoteVariantId)))
      : seenProductIds.has(item.remoteProductId);
  });
  const conflictsById = new Set(conflicts.map((item) => item.id));
  const eligible = items.filter((item) => !conflictsById.has(item.id));
  const rows = reconcile(
    eligible.map(
      (item): ReconcileInput => ({
        itemId: item.id,
        name: item.name,
        stockMilli: item.stockMilli,
        pricePaise: item.pricePaise,
        remoteProductId: item.remoteProductId,
        marketplaceExternalId: item.marketplaceExternalId ?? null,
        isActive: item.isActive,
      }),
    ),
    remote,
  );
  // A clamped/rejected delivery still needs an explicit decision when the two
  // displayed quantities happen to match. Do not hide it as already synced.
  const blocked = new Set((await repo.listOutbox("quarantined")).map((entry) => entry.externalId).filter(Boolean));
  for (const intent of await repo.listStockReconciliations()) {
    if (intent.status === "conflict") blocked.add(intent.externalId);
  }
  for (const item of eligible) {
    const externalId = externalIdOf(item.id, item.marketplaceExternalId);
    const seenItem = remote.get(externalId);
    if (!blocked.has(externalId) || !seenItem || rows.some((row) => row.itemId === item.id && row.kind === "stock")) continue;
    rows.push({ itemId: item.id, externalId, name: item.name, kind: "stock", localValue: stockUnitsOf(item.stockMilli) ?? 0, remoteValue: seenItem.stockUnits });
  }
  return { rows, conflicts: conflicts.map((item) => item.name) };
}

/** Compatibility for callers that do not yet display the unavailable state. */
export async function listReconcileRows(
  repo: BillingRepository,
  now: Date = new Date(),
): Promise<ReconcileRow[]> {
  return (await getReconcileSnapshot(repo, now)) ?? [];
}

/** Background sync: desktop app, its LAN browsers, and the hosted web app (one tab, D13). */
export function syncAvailable(): boolean {
  return isInTauri() || isLanServer() || isHosted();
}

export { remoteHashOf };
