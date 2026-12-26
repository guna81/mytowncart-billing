// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import { MarketplaceError } from "@mytowncart-billing/connector-mytowncart";
import type {
  MarketplaceConnector,
  RemoteItem,
  StockPush,
  StockPushResult,
  UpsertResult,
  PublishItem,
} from "@mytowncart-billing/connector-mytowncart";
import { MemoryRepository } from "@mytowncart-billing/storage";

import { getReconcileSnapshot, listReconcileRows, runSync } from "./syncEngine";
import { invalidateRemoteSeen, loadRemoteSeen, saveRemoteSeen } from "./remoteSeen";

type ConnectorOverrides = Partial<MarketplaceConnector> & { pushes?: StockPush[][] };

function fakeConnector(overrides: ConnectorOverrides = {}): MarketplaceConnector {
  const { pushes, ...rest } = overrides;
  const ok = (items: PublishItem[]): UpsertResult[] =>
    items.map((i) => ({
      externalId: i.externalId,
      productId: i.existingLink?.productId ?? `p-${i.externalId}`,
      variantId: i.existingLink?.variantId ?? `v-${i.externalId}`,
      status: "updated",
      visible: true,
      error: null,
    }));
  const base: MarketplaceConnector = {
    connect: () => Promise.reject(new Error("unused")),
    me: () => Promise.reject(new Error("unused")),
    listCategories: () => Promise.resolve([{ id: "cat-1", name: "Snacks", parentId: null }]),
    upsertItems: (items) => Promise.resolve(ok(items)),
    uploadImage: () => Promise.resolve(),
    pushStock: (moves: StockPush[]): Promise<StockPushResult[]> => {
      pushes?.push(moves);
      return Promise.resolve(
        moves.map((m) => ({
          idempotencyKey: m.idempotencyKey,
          status: "applied",
          clamped: false,
          newStockUnits: 10,
          error: null,
        })),
      );
    },
    pullStock: () => Promise.resolve({ moves: [], nextCursor: 0, epoch: "e1", watermark: 0 }),
    listRemoteItems: (): Promise<RemoteItem[]> => Promise.resolve([]),
    listPlatformProducts: () => Promise.resolve([]),
    adoptProducts: () => Promise.resolve([]),
    stockSnapshot: () => Promise.resolve({ epoch: "e1", watermark: 0, items: [] }),
    reconcileStock: () => Promise.reject(new Error("unused")),
    stockReconciliation: () => Promise.resolve(null),
  };
  return { ...base, ...rest };
}

const now = () => new Date("2026-11-05T10:00:00.000Z");

async function fixture(): Promise<{ repo: MemoryRepository; itemId: number }> {
  const repo = new MemoryRepository();
  await repo.setAppSetting("sync.stock_epoch", "e1");
  await repo.saveShopProfile({
    name: "Test shop",
    gstEnabled: false,
    pricesIncludeTax: true,
    invoicePrefix: "INV-",
    address: "",
    phone: "",
    gstin: "",
    receiptFooter: "",
    lowStockThresholdMilli: 0,
  });
  const categoryId = await repo.upsertCategory({ name: "Snacks" });
  await repo.setCategoryMarketplaceId(categoryId, "cat-1");
  const itemId = await repo.upsertItem({
    name: "Parle-G",
    barcode: "",
    categoryId,
    unitKind: "count",
    pricePaise: 1000,
    mrpPaise: 1200,
    taxRateBp: 0,
    openingStockMilli: 10_000,
    isActive: true,
  });
  await repo.recordPublish(
    [
      {
        itemId,
        state: "live",
        remoteProductId: "p-1",
        remoteVariantId: "v-1",
        contentHash: null,
      },
    ],
    new Map([[categoryId, "cat-1"]]),
  );
  return { repo, itemId };
}

describe("remote snapshot completeness", () => {
  it("rejects older potentially truncated snapshots and invalidates after publishing", async () => {
    const repo = new MemoryRepository();
    await repo.setAppSetting("remote.seen", JSON.stringify({ at: now().toISOString(), items: [] }));
    expect(await loadRemoteSeen(now(), repo)).toBeNull();
    await saveRemoteSeen([], now(), repo);
    expect(await loadRemoteSeen(now(), repo)).toEqual(new Map());
    await invalidateRemoteSeen(repo);
    expect(await repo.getAppSetting("remote.seen")).toBeNull();
    expect(await loadRemoteSeen(now(), repo)).toBeNull();
  });
});

describe("remote snapshots", () => {
  it("distinguishes unavailable, empty, and populated snapshots", async () => {
    const { repo, itemId } = await fixture();
    expect(await getReconcileSnapshot(repo, now())).toBeNull();
    expect(await listReconcileRows(repo, now())).toEqual([]);
    const link = { externalId: `itm_${itemId}`, stockUnits: 10, pricePaise: 1000, remoteHash: "1000:10:1" };
    await saveRemoteSeen([link], now(), repo);
    expect(await getReconcileSnapshot(repo, now())).toEqual([]);
    await saveRemoteSeen([], now(), repo);
    expect(await loadRemoteSeen(now(), repo)).toEqual(new Map());
    expect(await getReconcileSnapshot(repo, now())).toEqual([
      expect.objectContaining({ itemId, kind: "missing_remote" }),
    ]);
  });

  it("treats expired, malformed, and unreadable snapshots as unavailable", async () => {
    const { repo } = await fixture();
    await saveRemoteSeen([], new Date(now().getTime() - 8 * 86_400_000), repo);
    expect(await loadRemoteSeen(now(), repo)).toBeNull();
    for (const raw of ["not json", '{"at":"invalid","items":[]}', '{"at":"2026-11-05T10:00:00.000Z","items":[{}]}']) {
      await repo.setAppSetting("remote.seen", raw);
      expect(await loadRemoteSeen(now(), repo)).toBeNull();
    }
    repo.getAppSetting = () => Promise.reject(new Error("read failed"));
    expect(await getReconcileSnapshot(repo, now())).toBeNull();
  });

  it("preserves the last snapshot on a remote read failure and replaces it on an empty read", async () => {
    const { repo, itemId } = await fixture();
    const link = { externalId: `itm_${itemId}`, stockUnits: 10, pricePaise: 1000, remoteHash: "1000:10:1" };
    await saveRemoteSeen([link], now(), repo);
    const failed = await runSync({ repo, connector: fakeConnector({ listRemoteItems: () => Promise.reject(new Error("offline")) }), now, isApproved: () => true }, { details: false, list: false });
    expect(failed.problems).toContain("catalog read: offline");
    expect(await loadRemoteSeen(now(), repo)).toEqual(new Map([[link.externalId, link]]));
    await runSync({ repo, connector: fakeConnector(), now, isApproved: () => true }, { details: false, list: false });
    expect(await loadRemoteSeen(now(), repo)).toEqual(new Map());
    // A complete listing without the linked item means it was deleted on MyTownCart.
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "local_only", remoteProductId: null });
    expect(await getReconcileSnapshot(repo, now())).toEqual([]);
  });
});

describe("listings deleted on MyTownCart", () => {
  it("puts the item back to Billing-only and resends its photo on the next publish", async () => {
    const { repo, itemId } = await fixture();
    await repo.setItemPhoto(itemId, new Uint8Array([0xff, 0xd8, 0xff]), "h1");
    await repo.recordImageUploads([{ itemId, imageHash: "h1", uploadedAt: now().toISOString() }]);
    const listed: RemoteItem = {
      externalId: `itm_${itemId}`, productId: "p-1", variantId: "v-1", pricePaise: 1000, stockUnits: 10, isActive: true,
    };
    const run = (remote: RemoteItem[]) => runSync(
      { repo, connector: fakeConnector({ listRemoteItems: async () => remote }), now, isApproved: () => true },
      { details: false, list: false },
    );
    expect((await run([listed])).unlinkedItems).toBeUndefined();
    expect(await repo.getItem(itemId)).toMatchObject({ remoteProductId: "p-1" });
    const out = await run([]);
    expect(out.unlinkedItems).toBe(1);
    expect(out.problems).toEqual([]);
    expect(await repo.getItem(itemId)).toMatchObject({
      publishState: "local_only", remoteProductId: null, contentHash: null, imageUploadedAt: null,
    });
  });

  it("keeps the link when the catalog read fails", async () => {
    const { repo, itemId } = await fixture();
    await runSync(
      { repo, connector: fakeConnector({ listRemoteItems: () => Promise.reject(new Error("offline")) }), now, isApproved: () => true },
      { details: false, list: false },
    );
    expect(await repo.getItem(itemId)).toMatchObject({ remoteProductId: "p-1" });
  });

  it("never unlinks an item linked after the run started", async () => {
    const { repo, itemId } = await fixture();
    // Simulate a publish landing while the listing is being read.
    const connector = fakeConnector({
      listRemoteItems: async () => {
        await repo.recordPublish(
          [{ itemId, state: "live", remoteProductId: "p-2", remoteVariantId: "v-2", contentHash: null }],
          new Map(),
        );
        return [];
      },
    });
    await runSync({ repo, connector, now, isApproved: () => true }, { details: false, list: false });
    expect(await repo.getItem(itemId)).toMatchObject({ remoteProductId: "p-2" });
  });

  it("unlinks even when a local stock push was quarantined for the deleted listing", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    const connector = fakeConnector({
      pushStock: async (moves) => moves.map((m) => ({
        idempotencyKey: m.idempotencyKey, status: "error", clamped: false, newStockUnits: null, error: "not found",
      })),
      listRemoteItems: async () => [],
    });
    const out = await runSync({ repo, connector, now, isApproved: () => true }, { details: false, list: false });
    expect(out.unlinkedItems).toBe(1);
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "local_only", remoteProductId: null });
  });
});

describe("runSync", () => {
  it("keeps a stock-only event run from scanning catalogs", async () => {
    const { repo } = await fixture();
    const calls: string[] = [];
    const connector = fakeConnector({
      listCategories: () => { calls.push("categories"); return Promise.resolve([]); },
      listRemoteItems: () => { calls.push("catalog"); return Promise.resolve([]); },
      pullStock: () => { calls.push("stock pull"); return Promise.resolve({ moves: [], nextCursor: 0, epoch: "e1", watermark: 0 }); },
    });
    await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(calls).toEqual([]);
  });

  it("continues to pull stock when loading categories fails", async () => {
    const { repo } = await fixture();
    let pulled = false;
    const connector = fakeConnector({
      listCategories: () => Promise.reject(new Error("offline")),
      pullStock: () => { pulled = true; return Promise.resolve({ moves: [], nextCursor: 0, epoch: "e1", watermark: 0 }); },
    });
    const result = await runSync({ repo, connector, now, isApproved: () => true });
    expect(pulled).toBe(true);
    expect(result.problems).toContain("catalog: offline");
  });

  it("follows a stock continuation and stops at the final page", async () => {
    const { repo, itemId } = await fixture();
    // A linked item must already hold a baseline in the active epoch before feed moves apply.
    (repo as unknown as { stockStates: Map<string, unknown> }).stockStates.set(`itm_${itemId}`, { externalId: `itm_${itemId}`, variantId: "v", epoch: "e1", sequence: 0, revision: 0, generation: 1, stockUnits: 0 });
    const calls: { cursor: number; continuation?: string }[] = [];
    const connector = fakeConnector({
      pullStock: (cursor, options) => {
        calls.push({ cursor, continuation: options?.continuation });
        return Promise.resolve(cursor === 0
          ? { moves: [{ id: 1, sequence: 1, revision: 1, epoch: "e1", externalId: `itm_${itemId}`, deltaUnits: -1, reason: "online_order", createdAt: now().toISOString() }], nextCursor: 1, epoch: "e1", watermark: 1, hasMore: true, continuation: "next" }
          : { moves: [{ id: 2, sequence: 2, revision: 1, epoch: "e1", externalId: `itm_${itemId}`, deltaUnits: -1, reason: "online_order", createdAt: now().toISOString() }], nextCursor: 2, epoch: "e1", watermark: 2, hasMore: false });
      },
    });
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true });
    expect(calls).toEqual([{ cursor: 0, continuation: undefined }, { cursor: 1, continuation: "next" }]);
    expect(result.problems).toEqual([]);
    expect(await repo.getSyncCursor("stock")).toBe("2");
  });

  it("records rate limiting as a scheduled stock retry", async () => {
    const { repo } = await fixture();
    const connector = fakeConnector({ pullStock: () => Promise.reject(new MarketplaceError("rate_limited", "wait", 429, 37)) });
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true });
    expect(result.retryAfterSeconds).toBe(37);
    expect(result.problems).toEqual([]);
  });

  it("auto-bootstraps stock when stock pull encounters a 409 conflict or epoch mismatch", async () => {
    const { repo, itemId } = await fixture();
    let pullCalls = 0;
    const connector = fakeConnector({
      stockSnapshot: () => Promise.resolve({
        epoch: "epoch-2",
        watermark: 5,
        items: [{ externalId: `itm_${itemId}`, variantId: "v-1", stockUnits: 12, revision: 1, generation: 1 }],
      }),
      reconcileStock: (req) => Promise.resolve({
        operationId: req.operationId,
        externalId: req.externalId,
        variantId: "v-1",
        status: "applied" as const,
        stockUnits: req.quantity,
        revision: 2,
        generation: 2,
        epoch: "epoch-2",
        watermark: 6,
      }),
      pullStock: (_cursor, opts) => {
        pullCalls++;
        if (pullCalls === 1) {
          return Promise.reject(new MarketplaceError("bootstrap_required", "A coherent snapshot is required for this feed epoch.", 409));
        }
        expect(opts?.epoch).toBe("epoch-2");
        return Promise.resolve({ epoch: "epoch-2", watermark: 6, moves: [], nextCursor: 6, hasMore: false, continuation: null });
      },
    });
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true });
    expect(result.problems).toEqual([]);
    expect(pullCalls).toBe(2);
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).not.toBe("true");
    expect(await repo.getAppSetting("sync.stock_epoch")).toBe("epoch-2");
  });

  it("marks stock bootstrap required when auto-bootstrap fails after a 409 conflict", async () => {
    const { repo } = await fixture();
    const connector = fakeConnector({
      pullStock: () => Promise.reject(new MarketplaceError("bootstrap_required", "A coherent snapshot is required for this feed epoch.", 409)),
    });
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true });
    expect(result.problems[0]).toContain("stock pull:");
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBe("true");
  });

  it("skips stock pull cleanly when there are no linked items and no stock epoch yet", async () => {
    const repo = new MemoryRepository();
    const connector = fakeConnector();
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true });
    expect(result.problems).toEqual([]);
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBeNull();
  });

  it("surfaces a marketplace clamp even when the movement is accepted", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    const connector = fakeConnector({
      pushStock: (moves) => Promise.resolve(moves.map((move) => ({
        idempotencyKey: move.idempotencyKey, status: "applied" as const,
        clamped: true, newStockUnits: 0, error: null,
      }))),
    });
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(result.problems.join(" ")).toContain("clamped or unknown");
    expect(await repo.listOutbox("pending")).toHaveLength(0);
    expect(await repo.listOutbox("quarantined")).toHaveLength(1);
    await saveRemoteSeen([{ externalId: `itm_${itemId}`, stockUnits: 9, pricePaise: 1000, remoteHash: "1000:9:1" }], now(), repo);
    expect(await getReconcileSnapshot(repo, now())).toContainEqual(expect.objectContaining({ kind: "stock", localValue: 9, remoteValue: 9 }));
  });

  it("reports unknown historical clamp status for accepted duplicates", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    const connector = fakeConnector({
      pushStock: (moves) => Promise.resolve(moves.map((move) => ({
        idempotencyKey: move.idempotencyKey, status: "duplicate" as const,
        clamped: null, newStockUnits: 0, error: null,
      }))),
    });
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(result.problems.join(" ")).toContain("clamped or unknown");
    expect(await repo.listOutbox("pending")).toHaveLength(0);
    expect(await repo.listOutbox("quarantined")).toHaveLength(1);
  });

  it("sends opposite-sign movements in order without netting them", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    await repo.adjustStock(itemId, 1000, "adjustment");
    const pushes: StockPush[][] = [];
    const result = await runSync({ repo, connector: fakeConnector({ pushes }), now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(pushes.flat().map((move) => move.deltaUnits)).toEqual([-1, 1]);
    expect(new Set(pushes.flat().map((move) => move.idempotencyKey)).size).toBe(2);
    expect(await repo.listOutbox("pending")).toHaveLength(0);
    expect(result.problems).toEqual([]);
  });

  it("does not retry an item before its outbox backoff expires", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    let attempts = 0;
    const connector = fakeConnector({
      pushStock: () => { attempts++; return Promise.reject(new Error("offline")); },
    });
    await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    await repo.adjustStock(itemId, -1000, "adjustment");
    await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(attempts).toBe(1);
    expect(await repo.listOutbox("pending")).toHaveLength(2);
  });

  it("sends repeated sources separately and clears only their exact outbox rows", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    await repo.adjustStock(itemId, -1000, "adjustment");
    const pushes: StockPush[][] = [];

    const outcome = await runSync({
      repo,
      connector: fakeConnector({ pushes }),
      now,
      isApproved: () => true,
    });

    expect(pushes).toHaveLength(2);
    expect(pushes.flat().map((move) => move.deltaUnits)).toEqual([-1, -1]);
    expect(pushes.flat().every((move) => move.reason === "adjustment")).toBe(true);
    expect(outcome.problems).toEqual([]);
    expect(await repo.listOutbox("pending")).toEqual([]);
  });

  it("replays identical immutable requests after response loss while preserving newer sources", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    const sent: StockPush[] = [];
    let lost = true;
    const connector = fakeConnector({ pushStock: async (moves) => {
      sent.push(...structuredClone(moves));
      if (lost) { lost = false; throw new Error("response lost after apply"); }
      return moves.map((move) => ({ idempotencyKey: move.idempotencyKey, status: "duplicate", clamped: false, newStockUnits: 9, error: null }));
    } });
    await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    await repo.adjustStock(itemId, -1000, "adjustment");
    await runSync({ repo, connector, now: () => new Date(now().getTime() + 3_600_000), isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(sent).toHaveLength(3);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[2]!.idempotencyKey).not.toBe(sent[0]!.idempotencyKey);
    expect(await repo.listOutbox("pending")).toEqual([]);
  });

  it("leaves a failed local settlement recoverable under the same key", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    const pushes: StockPush[][] = [];
    const settle = repo.settleStockDelivery.bind(repo);
    repo.settleStockDelivery = async () => { throw new Error("disk unavailable"); };
    await expect(runSync({ repo, connector: fakeConnector({ pushes }), now, isApproved: () => true }, { stockOnly: true, pullStock: false })).rejects.toThrow("disk unavailable");
    expect(await repo.listOutbox("pending")).toHaveLength(1);
    repo.settleStockDelivery = settle;
    await runSync({ repo, connector: fakeConnector({ pushes }), now: () => new Date(now().getTime() + 180_000), isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(pushes[1]).toEqual(pushes[0]);
    expect(await repo.listOutbox("pending")).toEqual([]);
  });

  it("bounds a run even when each in-flight delivery creates another sale", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    let calls = 0;
    const connector = fakeConnector({ pushStock: async (moves) => {
      calls++;
      await repo.adjustStock(itemId, -1000, "adjustment");
      return moves.map((move) => ({ idempotencyKey: move.idempotencyKey, status: "applied", clamped: false, newStockUnits: 1, error: null }));
    } });
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false, bulkMax: 3 });
    expect(calls).toBe(3);
    expect(result.pushedMoves).toBe(3);
    expect(await repo.listOutbox("pending")).toHaveLength(1);
  });

  it("does not release the opposite-sign successor after a clamped predecessor", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    await repo.adjustStock(itemId, 1000, "adjustment");
    const sent: StockPush[] = [];
    const connector = fakeConnector({ pushStock: async (moves) => {
      sent.push(...moves);
      return moves.map((move) => ({ idempotencyKey: move.idempotencyKey, status: "applied", clamped: true, newStockUnits: 0, error: null }));
    } });
    await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(sent.map((move) => move.deltaUnits)).toEqual([-1]);
    expect(await repo.listOutbox("quarantined")).toHaveLength(1);
    expect(await repo.listOutbox("pending")).toHaveLength(1);
  });

  it("with details off, sends and pulls no stock or edits to linked items", async () => {
    const { repo, itemId } = await fixture();
    await repo.setItemPhoto(itemId, new Uint8Array([0xff, 0xd8, 0xff]), "h1");
    await repo.adjustStock(itemId, -1000, "adjustment");
    const pushes: StockPush[][] = [];
    let upserts = 0;
    let pulls = 0;
    const connector = fakeConnector({
      pushes,
      upsertItems: (items) => {
        upserts += items.length;
        return Promise.resolve([]);
      },
      pullStock: () => {
        pulls += 1;
        return Promise.resolve({ moves: [], nextCursor: 0, epoch: "e1", watermark: 0 });
      },
    });
    await runSync({ repo, connector, now, isApproved: () => true }, { details: false });
    expect(pushes).toHaveLength(0);
    expect(upserts).toBe(0);
    expect(pulls).toBe(0);
  });

  it("keeps new billing items local and updates a hidden listing without publishing it", async () => {
    const { repo, itemId } = await fixture();
    const [linked] = await repo.listItems();
    const localId = await repo.upsertItem({
      name: "Local-only item",
      barcode: "",
      categoryId: linked!.categoryId,
      unitKind: "count",
      pricePaise: 1500,
      mrpPaise: 0,
      taxRateBp: 0,
      openingStockMilli: 2000,
      isActive: true,
    });
    await repo.setItemPhoto(itemId, new Uint8Array([0xff, 0xd8, 0xff]), "hidden-photo");
    await repo.setItemPhoto(localId, new Uint8Array([0xff, 0xd8, 0xff]), "new-photo");
    const sent: PublishItem[] = [];
    let uploaded = 0;
    const connector = fakeConnector({
      upsertItems: async (items) => {
        sent.push(...items);
        return items.map((item) => ({
          externalId: item.externalId, productId: "p-1", variantId: "v-1",
          status: "updated", visible: false, error: null,
        }));
      },
      uploadImage: async () => { uploaded += 1; },
    });

    // Force also covers the user's Sync Now action.
    await runSync({ repo, connector, now, isApproved: () => true }, { list: true, force: true });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.existingLink).toEqual({ productId: "p-1", variantId: "v-1" });
    expect(sent[0]?.isActive).toBeUndefined();
    expect(uploaded).toBe(0);
    expect((await repo.listItems()).find((item) => item.id === localId)?.remoteProductId).toBeNull();
  });

  it("retries connected drafts as hidden items and leaves independent items local", async () => {
    const repo = new MemoryRepository();
    const categoryId = await repo.upsertCategory({ name: "Snacks" });
    const item = { barcode: "", categoryId, unitKind: "count" as const, pricePaise: 900, mrpPaise: 0,
      taxRateBp: 0, openingStockMilli: 3000, isActive: true };
    await repo.setAppSetting("catalog.connected", "0");
    const local = await repo.upsertItem({ ...item, name: "Independent", barcode: "123456" });
    await repo.setAppSetting("catalog.connected", "1");
    await repo.setAppSetting("catalog.seller", "shop-1");
    const draft = await repo.upsertItem({ ...item, name: "Connected" });
    const sent: PublishItem[][] = [];
    const connector = fakeConnector({
      stockSnapshot: async (ids) => ({ epoch: "e1", watermark: 1, items: ids.map((externalId) => ({
        externalId, variantId: "server-variant", generation: 1, revision: 1, stockUnits: 3,
      })) }),
      upsertItems: async (items) => {
        sent.push(items);
        if (sent.length === 1) throw new Error("offline");
        return items.map((input) => ({ externalId: input.externalId, productId: "server-product",
          variantId: "server-variant", status: "created", visible: false, error: null }));
      },
    });
    const run = () => runSync({ repo, connector, now, isApproved: () => true }, { serverCatalog: true, pullStock: false });
    // Publishing is manual: an item added while signed in stays local until Publish.
    await run();
    expect(sent).toHaveLength(0);
    expect((await repo.getItem(draft))?.publishState).toBe("local_only");
    await repo.queueLocalItem(draft);
    await run();
    expect((await repo.getItem(draft))?.publishState).toBe("queued");
    expect((await repo.listItems()).map((entry) => entry.name)).toEqual(["Connected", "Independent"]);
    expect((await repo.findItemByBarcode("123456"))?.id).toBe(local);
    await repo.adjustStock(local, -1000, "adjustment");
    await repo.adjustStock(draft, -4000, "adjustment");
    await run();
    expect(sent).toHaveLength(2);
    expect(sent[0]).toEqual(sent[1]);
    expect(sent[1]).toEqual([expect.objectContaining({ name: "Connected", createHidden: true, isActive: false, stockUnits: 3 })]);
    expect(await repo.listOutbox("pending")).toEqual([expect.objectContaining({ deltaUnits: -4 })]);
    expect(await repo.getItem(draft)).toMatchObject({ stockMilli: -1000, isActive: true });
    expect((await repo.getItem(draft))?.publishState).toBe("hidden");
    expect(await repo.getItem(local)).toMatchObject({ stockMilli: 2000, remoteProductId: null, publishState: "local_only" });
    await repo.setAppSetting("catalog.connected", "0");
    expect((await repo.listItems()).map((entry) => entry.id)).toEqual([local]);
  });

  it("skips archived queued drafts and rebuilds mutable draft fields after a network error", async () => {
    const repo = new MemoryRepository();
    const categoryId = await repo.upsertCategory({ name: "Snacks" });
    await repo.setAppSetting("catalog.connected", "1");
    await repo.setAppSetting("catalog.seller", "shop-1");
    const editedId = await repo.upsertItem({
      name: "Old Name", barcode: "", categoryId, unitKind: "count", pricePaise: 900, mrpPaise: 0,
      taxRateBp: 0, openingStockMilli: 5000, isActive: true,
    });
    const archivedId = await repo.upsertItem({
      name: "Archived Draft", barcode: "", categoryId, unitKind: "count", pricePaise: 900, mrpPaise: 0,
      taxRateBp: 0, openingStockMilli: 2000, isActive: true,
    });
    await repo.queueLocalItem(editedId);
    await repo.queueLocalItem(archivedId);
    const sent: PublishItem[][] = [];
    const connector = fakeConnector({
      stockSnapshot: async (ids) => ({ epoch: "e1", watermark: 1, items: ids.map((externalId) => ({
        externalId, variantId: "v-1", generation: 1, revision: 1, stockUnits: 5,
      })) }),
      upsertItems: async (items) => {
        sent.push(items);
        if (sent.length === 1) throw new Error("offline");
        return items.map((input) => ({ externalId: input.externalId, productId: "p-1", variantId: "v-1", status: "created", visible: false, error: null }));
      },
    });
    const run = () => runSync({ repo, connector, now, isApproved: () => true }, { serverCatalog: true, pullStock: false });
    await run(); // fails offline, freezes openingStockMilli
    // Edit name/price and adjust stock on editedId; archive archivedId.
    await repo.upsertItem({
      id: editedId, name: "New Name", barcode: "", categoryId, unitKind: "count", pricePaise: 1200, mrpPaise: 0,
      taxRateBp: 0, openingStockMilli: 0, isActive: true,
    });
    await repo.adjustStock(editedId, -2000, "adjustment");
    await repo.setItemActive(archivedId, false);
    await run();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual([expect.objectContaining({ name: "New Name", pricePaise: 1200, stockUnits: 5 })]);
    expect(await repo.getAppSetting(`catalog.draft.itm_${archivedId}`)).toBeNull();
  });

  it("does not silently discard pending POS sales during autoBootstrap on epoch rotation", async () => {
    const { repo, itemId } = await fixture();
    await repo.adjustStock(itemId, -2000, "adjustment"); // 8 units locally, 1 pending outbox row
    const connector = fakeConnector({
      pullStock: () => Promise.reject(new MarketplaceError("bootstrap_required", "Epoch rotated", 409)),
      pushStock: (moves) => Promise.resolve(moves.map((m) => ({
        idempotencyKey: m.idempotencyKey, status: "error" as const, clamped: false, newStockUnits: null, error: "stale_generation_or_identity",
      }))),
    });
    const result = await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true });
    expect(result.problems.some((p) => p.includes("stock pull:"))).toBe(true);
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBe("true");
    // Local stock and pending POS sale must survive intact (not overwritten or quarantined).
    expect((await repo.getItem(itemId))?.stockMilli).toBe(8000);
    expect(await repo.listOutbox("pending")).toHaveLength(1);
    expect(await repo.listOutbox("quarantined")).toHaveLength(0);
  });

  it("stops pushing stock on the first network error instead of issuing doomed requests", async () => {
    const { repo, itemId } = await fixture();
    const item2 = await repo.upsertItem({
      name: "Second", barcode: "", categoryId: null, unitKind: "count", pricePaise: 1000, mrpPaise: 1000,
      taxRateBp: 0, openingStockMilli: 5000, isActive: true,
    });
    await repo.recordPublish([{ itemId: item2, state: "live", remoteProductId: "p-2", remoteVariantId: "v-2", contentHash: null }], new Map());
    await repo.adjustStock(itemId, -1000, "adjustment");
    await repo.adjustStock(item2, -1000, "adjustment");
    let calls = 0;
    const connector = fakeConnector({
      pushStock: () => { calls++; return Promise.reject(new Error("offline")); },
    });
    await runSync({ repo, connector, now, isApproved: () => true }, { stockOnly: true, pullStock: false });
    expect(calls).toBe(1);
  });

  it("unlinks a deleted sibling variant even when another sibling on the same product exists and clears billing edits", async () => {
    const { repo, itemId } = await fixture();
    const siblingId = await repo.upsertItem({
      name: "Parle-G – Large", barcode: "", categoryId: null, unitKind: "count", pricePaise: 2000, mrpPaise: 2000,
      taxRateBp: 0, openingStockMilli: 5000, isActive: true, variantGroup: "grp_1", variantOptions: { Size: "L" },
    });
    await repo.recordPublish([{ itemId: siblingId, state: "live", remoteProductId: "p-1", remoteVariantId: "v-2", contentHash: null }], new Map());
    await repo.setAppSetting("catalog.billing_edits", JSON.stringify({ [String(siblingId)]: "local" }));
    const connector = fakeConnector({
      listRemoteItems: async () => [{
        externalId: `itm_${itemId}`, productId: "p-1", variantId: "v-1", pricePaise: 1000, stockUnits: 10, isActive: true,
      }],
    });
    const out = await runSync({ repo, connector, now, isApproved: () => true }, { details: false, list: false });
    expect(out.unlinkedItems).toBe(1);
    expect(await repo.getItem(siblingId)).toMatchObject({ publishState: "local_only", remoteProductId: null });
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "live", remoteProductId: "p-1" });
    expect(await repo.getAppSetting("catalog.billing_edits")).toBeNull();
  });

  it("preserves variantGroup and variantOptions when pulling rename and description from remote", async () => {
    const { repo } = await fixture();
    const varId = await repo.upsertItem({
      name: "Tee – M", barcode: "", categoryId: null, unitKind: "count", pricePaise: 50000, mrpPaise: 50000,
      taxRateBp: 0, openingStockMilli: 5000, isActive: true, variantGroup: "grp_tee", variantOptions: { Size: "M" },
    });
    await repo.recordPublish([{ itemId: varId, state: "live", remoteProductId: "p-tee", remoteVariantId: "v-m", contentHash: null }], new Map());
    const run = (name: string, description: string) => runSync({
      repo,
      connector: fakeConnector({
        listRemoteItems: async () => [{
          externalId: `itm_${varId}`, productId: "p-tee", variantId: "v-m",
          pricePaise: 50000, stockUnits: 5, isActive: true, name, description,
        }],
      }),
      now,
      isApproved: () => true,
    }, { list: false });
    await run("Tee – M", "<p>Old</p>");
    await run("Cotton Tee – M", "<p>New</p>");
    const after = await repo.getItem(varId);
    expect(after).toMatchObject({
      name: "Cotton Tee – M",
      description: "<p>New</p>",
      variantGroup: "grp_tee",
      variantOptions: { Size: "M" },
    });
  });

  it("sends clearDescription when description is emptied via Save in Billing & MyTownCart and keeps send mark on concurrent brand edit", async () => {
    const { repo, itemId } = await fixture();
    const cur = (await repo.getItem(itemId))!;
    await repo.upsertItem({ ...cur, openingStockMilli: 0, description: "", brand: "BrandA" });
    await repo.setAppSetting("catalog.billing_edits", JSON.stringify({ [String(itemId)]: "send" }));
    const sent: PublishItem[] = [];
    const connector = fakeConnector({
      upsertItems: async (items) => {
        sent.push(...items);
        // Simulate concurrent brand edit while upsert is in flight.
        const latest = (await repo.getItem(itemId))!;
        await repo.upsertItem({ ...latest, openingStockMilli: 0, brand: "BrandB" });
        return items.map((i) => ({ externalId: i.externalId, productId: "p-1", variantId: "v-1", status: "updated", visible: true, error: null }));
      },
      listRemoteItems: async () => [{ externalId: `itm_${itemId}`, productId: "p-1", variantId: "v-1", pricePaise: 1000, stockUnits: 10, isActive: true }],
    });
    await runSync({ repo, connector, now, isApproved: () => true }, { serverCatalog: true, pullStock: false, list: false });
    expect(sent[0]?.clearDescription).toBe(true);
    // Because brand changed concurrently, the "send" mark must NOT be cleared.
    expect(JSON.parse((await repo.getAppSetting("catalog.billing_edits")) ?? "{}")).toEqual({ [String(itemId)]: "send" });
  });

  it("sends a local item only after an explicit request and keeps its existing invoice", async () => {
    const repo = new MemoryRepository();
    await repo.setAppSetting("catalog.connected", "0");
    const categoryId = await repo.upsertCategory({ name: "Snacks" });
    const itemId = await repo.upsertItem({
      name: "Local biscuits", barcode: "123456", categoryId, unitKind: "count", pricePaise: 900,
      mrpPaise: 0, taxRateBp: 0, openingStockMilli: 3000, isActive: true,
    });
    const { billId } = await repo.createBill({
      fy: "2026", prefix: "INV-", customerId: null, subtotalPaise: 900, taxPaise: 0,
      totalPaise: 900, createdAt: now().toISOString(),
      lines: [{ itemId, nameSnapshot: "Local biscuits", qtyMilli: 1000, unitPricePaise: 900,
        taxRateBp: 0, taxPaise: 0, totalPaise: 900 }],
      payments: [{ mode: "cash", amountPaise: 900 }],
    });
    await expect(repo.queueLocalItem(itemId)).rejects.toThrow("Sign in");
    await repo.setAppSetting("catalog.seller", "shop-1");
    await repo.setAppSetting("catalog.connected", "1");
    const sent: PublishItem[] = [];
    const connector = fakeConnector({
      stockSnapshot: async (ids) => ({ epoch: "e1", watermark: 1, items: ids.map((externalId) => ({
        externalId, variantId: "variant-1", generation: 1, revision: 1, stockUnits: 2,
      })) }),
      upsertItems: async (items) => {
        sent.push(...items);
        return items.map(({ externalId }) => ({ externalId, productId: "product-1",
          variantId: "variant-1", status: "created", visible: false, error: null }));
      },
    });
    const run = () => runSync({ repo, connector, now, isApproved: () => true }, { serverCatalog: true, pullStock: false });
    await run();
    expect(sent).toHaveLength(0);
    await repo.queueLocalItem(itemId);
    await repo.queueLocalItem(itemId);
    await run();
    expect(sent).toEqual([expect.objectContaining({ name: "Local biscuits", stockUnits: 2, createHidden: true, isActive: false })]);
    expect(await repo.getItem(itemId)).toMatchObject({ id: itemId, publishState: "hidden", stockMilli: 2000 });
    expect((await repo.getBill(billId))?.lines).toEqual([expect.objectContaining({ itemId, nameSnapshot: "Local biscuits" })]);
    expect(await repo.listOutbox("pending")).toHaveLength(0);
  });

  it("leaves independent stock alone when a legacy remote identifier matches a local item", async () => {
    const repo = new MemoryRepository();
    await repo.setAppSetting("catalog.connected", "0");
    const itemId = await repo.upsertItem({
      name: "Local only", barcode: "", categoryId: null, unitKind: "count", pricePaise: 900,
      mrpPaise: 0, taxRateBp: 0, openingStockMilli: 3000, isActive: true,
    });
    await repo.setAppSetting("catalog.connected", "1");
    const applied = await repo.applyStockPull(null, "1", [{
      externalId: `itm_${itemId}`, deltaUnits: -1, reason: "online_order", createdAt: now().toISOString(),
    }]);
    expect(applied).toEqual([expect.objectContaining({ itemId: null })]);
    expect(await repo.getItem(itemId)).toMatchObject({ stockMilli: 3000 });
  });

  it("uses MyTownCart metadata for an existing listing", async () => {
    const { repo, itemId } = await fixture();
    const connector = fakeConnector({
      upsertItems: async () => { throw new Error("linked items cannot be written by catalog refresh"); },
      listRemoteItems: async () => [{
        name: "Server name", externalId: `itm_${itemId}`, productId: "p-1",
        variantId: "v-1", pricePaise: 1700, stockUnits: 10, isActive: true,
      }],
    });
    const outcome = await runSync({ repo, connector, now, isApproved: () => true }, { serverCatalog: true });
    expect(outcome.problems).toEqual([]);
    expect(await repo.getItem(itemId)).toMatchObject({ name: "Server name", pricePaise: 1700 });
  });

  it("with the list off, linked items are still updated", async () => {
    const { repo, itemId } = await fixture();
    await repo.setItemPhoto(itemId, new Uint8Array([0xff, 0xd8, 0xff]), "h1");
    let upserts = 0;
    const connector = fakeConnector({
      upsertItems: (items) => {
        upserts += items.length;
        return Promise.resolve([]);
      },
    });
    await runSync({ repo, connector, now, isApproved: () => true }, { list: false });
    expect(upserts).toBe(1);
  });

  it("takes a price changed on MyTownCart, but never overwrites a local edit", async () => {
    const { repo, itemId } = await fixture();
    const remote = (price: number): RemoteItem => ({
      externalId: `itm_${itemId}`,
      productId: "p-1",
      variantId: "v-1",
      stockUnits: 10,
      pricePaise: price,
      isActive: true,
    });
    const run = (price: number) =>
      runSync(
        { repo, connector: fakeConnector({ listRemoteItems: () => Promise.resolve([remote(price)]) }), now, isApproved: () => true },
        { list: false },
      );
    await run(1000); // first look: remote 1000 == local 1000
    const out = await run(1500); // edited on MyTownCart
    expect(out.pulledPrices).toBe(1);
    expect((await repo.listItems({ activeOnly: false }))[0]?.pricePaise).toBe(1500);
    await repo.upsertItem({ id: itemId, name: "Parle-G", barcode: "", categoryId: null, unitKind: "count", pricePaise: 1800, mrpPaise: 1200, taxRateBp: 0, openingStockMilli: 10_000, isActive: true });
    const out2 = await run(2000); // both changed → local wins
    expect(out2.pulledPrices).toBeUndefined();
    expect((await repo.listItems({ activeOnly: false }))[0]?.pricePaise).toBe(1800);
  });

  it("takes a description changed on MyTownCart unless it was also edited here", async () => {
    const { repo, itemId } = await fixture();
    const remote = (description: string): RemoteItem => ({
      externalId: `itm_${itemId}`,
      productId: "p-1",
      variantId: "v-1",
      stockUnits: 10,
      pricePaise: 1000,
      isActive: true,
      description,
    });
    const run = (description: string) =>
      runSync(
        { repo, connector: fakeConnector({ listRemoteItems: () => Promise.resolve([remote(description)]) }), now, isApproved: () => true },
        { list: false },
      );
    const local = async () => (await repo.listItems({ activeOnly: false }))[0]?.description;
    await run("<p>Crisp</p>"); // first look records it, nothing is pulled
    expect(await local()).not.toBe("<p>Crisp</p>");
    const out = await run("<p>Crisp <strong>and sweet</strong></p>"); // edited on MyTownCart
    expect(out.pulledDescriptions).toBe(1);
    expect(await local()).toBe("<p>Crisp <strong>and sweet</strong></p>");
    const out2 = await run("<p>Crisp <strong>and sweet</strong></p>"); // nothing new
    expect(out2.pulledDescriptions).toBeUndefined();
    await repo.upsertItem({ id: itemId, name: "Parle-G", barcode: "", categoryId: null, unitKind: "count", pricePaise: 1000, mrpPaise: 1200, taxRateBp: 0, openingStockMilli: 10_000, isActive: true, description: "<p>Mine</p>" });
    const out3 = await run("<p>Theirs</p>"); // both changed → local wins
    expect(out3.pulledDescriptions).toBeUndefined();
    expect(await local()).toBe("<p>Mine</p>");
  });

  it("sends an explicit clear only when a description that had text was emptied here", async () => {
    const { repo, itemId } = await fixture();
    await repo.setItemPhoto(itemId, new Uint8Array([0xff, 0xd8, 0xff]), "h1");
    const sent: { description?: string; clearDescription?: boolean }[] = [];
    const remote: RemoteItem = {
      externalId: `itm_${itemId}`,
      productId: "p-1",
      variantId: "v-1",
      stockUnits: 10,
      pricePaise: 1000,
      isActive: true,
      description: "<p>Crisp</p>",
    };
    const connector = fakeConnector({
      listRemoteItems: () => Promise.resolve([remote]),
      upsertItems: (items) => {
        sent.push(...items);
        return Promise.resolve(
          items.map((i) => ({ externalId: i.externalId, productId: "p-1", variantId: "v-1", status: "updated" as const, visible: true, error: null })),
        );
      },
    });
    const run = () => runSync({ repo, connector, now, isApproved: () => true }, { list: false });
    const edit = async (description: string) => {
      const cur = (await repo.listItems({ activeOnly: false }))[0]!;
      await repo.upsertItem({ id: itemId, name: cur.name, barcode: cur.barcode, categoryId: cur.categoryId, unitKind: cur.unitKind, pricePaise: cur.pricePaise, mrpPaise: cur.mrpPaise, taxRateBp: cur.taxRateBp, openingStockMilli: 0, isActive: cur.isActive, description });
    };
    await run(); // first look: records the remote text, local is empty
    expect(sent.every((i) => !i.clearDescription)).toBe(true); // never had text here → no clear
    await edit("<p>Mine</p>");
    await run();
    sent.length = 0;
    await edit("");
    await run();
    expect(sent.some((i) => i.clearDescription === true)).toBe(true);
  });

  it("takes a name changed on MyTownCart unless it was also edited here", async () => {
    const { repo, itemId } = await fixture();
    const remote = (name: string): RemoteItem => ({
      externalId: `itm_${itemId}`,
      productId: "p-1",
      variantId: "v-1",
      stockUnits: 10,
      pricePaise: 1000,
      isActive: true,
      name,
    });
    const run = (name: string) =>
      runSync(
        { repo, connector: fakeConnector({ listRemoteItems: () => Promise.resolve([remote(name)]) }), now, isApproved: () => true },
        { list: false },
      );
    await run("Parle-G"); // first look records the name
    const out = await run("Parle-G Gold"); // renamed on MyTownCart
    expect(out.pulledNames).toBe(1);
    expect((await repo.listItems({ activeOnly: false }))[0]?.name).toBe("Parle-G Gold");
    await repo.upsertItem({ id: itemId, name: "Parle Biscuit", barcode: "", categoryId: null, unitKind: "count", pricePaise: 1000, mrpPaise: 1200, taxRateBp: 0, openingStockMilli: 10_000, isActive: true });
    const out2 = await run("Parle Other"); // both changed → local wins
    expect(out2.pulledNames).toBeUndefined();
    expect((await repo.listItems({ activeOnly: false }))[0]?.name).toBe("Parle Biscuit");
  });

  it("records the marketplace catalog snapshot", async () => {
    const { repo } = await fixture();
    const outcome = await runSync({
      repo,
      connector: fakeConnector({
        listRemoteItems: () =>
          Promise.resolve([
            { externalId: "itm_1", productId: "p", variantId: "v", stockUnits: 9, pricePaise: 1000, isActive: true },
          ]),
      }),
      now,
      isApproved: () => true,
    });
    expect(outcome.problems).toEqual([]);
  });

  it("reports a failing step without losing the others", async () => {
    const { repo } = await fixture();
    const outcome = await runSync({
      repo,
      connector: fakeConnector({
        listRemoteItems: () => Promise.reject(new Error("boom")),
      }),
      now,
      isApproved: () => true,
    });
    expect(outcome.problems).toEqual(["catalog read: boom"]);
  });

  it("passes force option to pullStock", async () => {
    const { repo } = await fixture();
    let pullStockOpts: { force?: boolean } | undefined;
    await runSync(
      {
        repo,
        connector: fakeConnector({
          pullStock: (_c, opts) => {
            pullStockOpts = opts;
            return Promise.resolve({ moves: [], nextCursor: 0, epoch: "e1", watermark: 0 });
          },
        }),
        now,
        isApproved: () => true,
      },
      { force: true },
    );
    expect(pullStockOpts).toMatchObject({ force: true, epoch: "e1" });
  });

  it("generates non-empty remoteHash when recording remote catalog items", async () => {
    const { repo, itemId } = await fixture();
    await runSync({
      repo,
      connector: fakeConnector({
        listRemoteItems: () =>
          Promise.resolve([
            {
              externalId: `itm_${itemId}`,
              productId: "p-1",
              variantId: "v-1",
              stockUnits: 5,
              pricePaise: 1200,
              isActive: true,
            },
          ]),
      }),
      now,
      isApproved: () => true,
    });
    const items = await repo.listItems({ activeOnly: false });
    const item = items.find((i) => i.id === itemId);
    expect(item?.remoteHash).toBe("1200:5:1");
  });

  it("batches stock pushes for distinct items while keeping per-item moves ordered", async () => {
    const { repo, itemId: itemA } = await fixture();
    const catId = (await repo.listCategories())[0]!.id;
    const itemB = await repo.upsertItem({
      name: "Marie Gold",
      barcode: "",
      categoryId: catId,
      unitKind: "count",
      pricePaise: 1500,
      mrpPaise: 1500,
      taxRateBp: 0,
      openingStockMilli: 10_000,
      isActive: true,
    });
    await repo.recordPublish(
      [{ itemId: itemB, state: "live", remoteProductId: "p-2", remoteVariantId: "v-2", contentHash: null }],
      new Map([[catId, "cat-1"]]),
    );
    await repo.adjustStock(itemA, -1000, "adjustment");
    await repo.adjustStock(itemB, -2000, "adjustment");
    await repo.adjustStock(itemA, -1000, "adjustment");

    const pushes: StockPush[][] = [];
    const outcome = await runSync(
      { repo, connector: fakeConnector({ pushes }), now, isApproved: () => true },
      { stockOnly: true },
    );
    expect(outcome.problems).toEqual([]);
    expect(outcome.pushedMoves).toBe(3);
    // Round 1 batches the first move of itemA + itemB together; Round 2 sends itemA's second move.
    expect(pushes).toHaveLength(2);
    expect(pushes[0]!.map((m) => m.externalId).sort()).toEqual([`itm_${itemA}`, `itm_${itemB}`]);
    expect(pushes[1]!.map((m) => m.externalId)).toEqual([`itm_${itemA}`]);
  });

  it("reads the MyTownCart-only products only when asked, and reports a failed read", async () => {
    const { repo } = await fixture();
    let reads = 0;
    const connector = fakeConnector({
      listPlatformProducts: () => {
        reads += 1;
        return Promise.reject(new Error("boom"));
      },
    });
    const quiet = await runSync({ repo, connector, now, isApproved: () => true });
    expect(reads).toBe(0);
    expect(quiet.problems).toEqual([]);
    const asked = await runSync({ repo, connector, now, isApproved: () => true }, { platformOnly: true });
    expect(reads).toBe(1);
    expect(asked.problems).toEqual(["platform read: boom"]);
  });
});
