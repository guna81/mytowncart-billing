// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";
import type { ReconcileRow } from "@mytowncart-billing/core";
import type { MarketplaceConnector, RemoteItem } from "@mytowncart-billing/connector-mytowncart";
import type { BillingRepository } from "@mytowncart-billing/storage";
import { MemoryRepository } from "@mytowncart-billing/storage";
import { MarketplaceError } from "@mytowncart-billing/connector-mytowncart";
import { saveRemoteSeen } from "./remoteSeen";
import { getReconcileReview, getReconcileSnapshot, refreshReconcileEvidence } from "./syncEngine";
import { stockRecoveryConsentMatches, applyReconciliation, bootstrapStock, recoverStockReconciliations, recoverStockShortage, reconcileFixes, validateReconcileTargets } from "./reconcileFixes";

const row = (kind: ReconcileRow["kind"], remoteValue: number | null): ReconcileRow => ({
  itemId: 1, name: "Item", externalId: "itm_1", kind, localValue: 5, remoteValue,
});

describe("review-bound recovery consent", () => {
  it("invalidates synchronously for local sales, new evidence, or reason changes", () => {
    const snapshot = { intents: ["operation"], items: [{ id: 1, stockMilli: 5000 }], reason: "counted" };
    const token = JSON.stringify(snapshot);
    expect(stockRecoveryConsentMatches(token, token)).toBe(true);
    expect(stockRecoveryConsentMatches(null, token)).toBe(false);
    for (const change of [{ items: [{ id: 1, stockMilli: 4000 }] }, { intents: ["child"] }, { reason: "different reason" }]) {
      expect(stockRecoveryConsentMatches(token, JSON.stringify({ ...snapshot, ...change }))).toBe(false);
    }
  });
});

describe("reconcileFixes", () => {
  it("includes marketplace price, stock including zero, and active state", () => {
    expect(reconcileFixes([row("price", 1200), row("stock", 0), row("remote_inactive", 1)], true)).toEqual([
      { itemId: 1, externalId: "itm_1", kind: "price", pullToLocal: true, pricePaise: 1200 },
      { itemId: 1, externalId: "itm_1", kind: "stock", pullToLocal: true, stockUnits: 0 },
      { itemId: 1, externalId: "itm_1", kind: "remote_inactive", pullToLocal: true, isActive: true },
    ]);
  });
  it("leaves missing marketplace items untouched when using marketplace values", () => {
    expect(reconcileFixes([row("missing_remote", null), row("price", 7)], true)).toHaveLength(1);
    expect(reconcileFixes([row("missing_remote", null)], false)).toEqual([
      { itemId: 1, externalId: "itm_1", kind: "missing_remote" },
    ]);
  });
  it.each([null, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("rejects invalid marketplace value %s", (value) => {
    expect(() => reconcileFixes([row("price", value)], true)).toThrow();
  });
});

describe("durable stock reconciliation active path", () => {
  async function fixture() {
    const repo = new MemoryRepository();
    const itemId = await repo.upsertItem({ name: "Item", barcode: "", categoryId: null, unitKind: "count", pricePaise: 100, mrpPaise: 100, taxRateBp: 0, openingStockMilli: 5000, isActive: true });
    await repo.recordPublish([{ itemId, state: "live", remoteProductId: "p", remoteVariantId: "variant-uuid", contentHash: "hash" }], new Map());
    const remote = { externalId: `itm_${itemId}`, variantId: "variant-uuid", stockUnits: 7, revision: 3, generation: 1 };
    const calls: unknown[] = [];
    const connector = {
      stockSnapshot: async () => ({ epoch: "epoch", watermark: 10, items: [remote] }),
      stockReconciliation: async () => null,
      reconcileStock: async (request: Parameters<NonNullable<MarketplaceConnector["reconcileStock"]>>[0]) => {
        calls.push(request);
        return { ...remote, operationId: request.operationId, epoch: "epoch", watermark: 11, stockUnits: request.quantity, generation: 2, revision: 4 };
      },
    } as unknown as MarketplaceConnector;
    const target = { ...row("stock", 7), itemId, externalId: remote.externalId };
    return { repo, itemId, connector, calls, target, remote };
  }

  it("recovers accepted-but-response-lost decisions and preserves a sale after capture", async () => {
    const { repo, itemId, connector, target, remote, calls } = await fixture();
    let accepted: Awaited<ReturnType<NonNullable<MarketplaceConnector["reconcileStock"]>>> | null = null;
    connector.reconcileStock = async (request) => {
      calls.push(request);
      accepted = { ...remote, operationId: request.operationId, epoch: "epoch", watermark: 11, stockUnits: request.quantity, generation: 2, revision: 4 };
      await repo.adjustStock(itemId, -1000, "adjustment");
      throw new Error("response lost");
    };
    await expect(applyReconciliation([target], true, repo, connector)).rejects.toThrow("response lost");
    expect((await repo.listStockReconciliations())[0]?.status).toBe("pending");
    connector.stockReconciliation = async () => accepted;
    await recoverStockReconciliations(repo, connector);
    expect(calls).toHaveLength(1);
    expect((await repo.listItems({ activeOnly: false }))[0]?.stockMilli).toBe(6000);
    expect((await repo.listOutbox("pending"))).toHaveLength(1);
    expect((await repo.listStockProtocolStates())[0]?.sequence).toBe(11);
    expect((await repo.listStockReconciliations())[0]?.status).toBe("done");
  });

  it("uses conditional stock operations for keep-local instead of invalidating hashes", async () => {
    const { repo, connector, target, calls } = await fixture();
    await applyReconciliation([target], false, repo, connector);
    expect(calls).toEqual([expect.objectContaining({ quantity: 5, expectedRevision: 3, generation: 1, variantId: "variant-uuid" })]);
    expect((await repo.listItems({ activeOnly: false }))[0]?.contentHash).toBe("hash");
  });

  it("records a terminal conflict without retiring local sources", async () => {
    const { repo, itemId, connector, target } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    connector.reconcileStock = async () => { throw new MarketplaceError("conflict", "stock changed", 409); };
    await expect(applyReconciliation([{ ...target, localValue: 4 }], true, repo, connector)).rejects.toThrow("stock changed");
    expect((await repo.listStockReconciliations())[0]?.status).toBe("conflict");
    expect(await repo.listOutbox("pending")).toHaveLength(1);
    await recoverStockReconciliations(repo, connector);
  });

  it("rejects stale local state before sending the remote operation", async () => {
    const { repo, itemId, connector, target, calls } = await fixture();
    await repo.adjustStock(itemId, -1000, "adjustment");
    await expect(applyReconciliation([target], true, repo, connector)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("does not pause an already-active epoch for a selected stock decision", async () => {
    const { repo, connector, target } = await fixture();
    await repo.setAppSetting("sync.stock_epoch", "epoch");
    await repo.setSyncCursor("stock", "8");
    await applyReconciliation([target], false, repo, connector);
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBeNull();
    expect(await repo.getSyncCursor("stock")).toBe("8");
  });


  it("bootstraps equal stock too, activates epoch, and skips completed items on resume", async () => {
    const { repo, itemId, connector, calls, remote } = await fixture();
    connector.stockSnapshot = async () => ({ epoch: "epoch", watermark: 10, items: [{ ...remote, stockUnits: 5 }] });
    await bootstrapStock(repo, connector, false);
    expect(calls).toHaveLength(1);
    expect(await repo.getSyncCursor("stock")).toBe("0");
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBeNull();
    await repo.adjustStock(itemId, -1000, "adjustment");
    await bootstrapStock(repo, connector, false);
    expect(calls).toHaveLength(1);
    expect((await repo.listItems({ activeOnly: false }))[0]?.stockMilli).toBe(4000);
  });

  it("ignores local-only items that merely carry a content hash (marketplace rejects them as unknown_item)", async () => {
    const { repo, itemId, connector, remote } = await fixture();
    const ghostId = await repo.upsertItem({ name: "Never published", barcode: "", categoryId: null, unitKind: "count", pricePaise: 100, mrpPaise: 100, taxRateBp: 0, openingStockMilli: 3000, isActive: true });
    await repo.recordPublish([{ itemId: ghostId, state: "local_only", remoteProductId: null, remoteVariantId: null, contentHash: "stale-hash" }], new Map());
    const requested: string[][] = [];
    connector.stockSnapshot = async (ids: string[]) => {
      requested.push(ids);
      if (ids.some((id) => id !== remote.externalId)) throw new MarketplaceError("unknown_item", "unknown_item", 404);
      return { epoch: "epoch", watermark: 10, items: [{ ...remote, stockUnits: 5 }] };
    };
    await bootstrapStock(repo, connector, false);
    expect(requested).toEqual([[`itm_${itemId}`]]);
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBeNull();
    expect(await repo.getAppSetting("sync.stock_epoch")).toBe("epoch");
  });

  it("prunes stale remote links when stockSnapshot returns 404 unknown_item and retries", async () => {
    const { repo, itemId, connector, remote } = await fixture();
    const deletedId = await repo.upsertItem({ name: "Deleted on MTC", barcode: "", categoryId: null, unitKind: "count", pricePaise: 100, mrpPaise: 100, taxRateBp: 0, openingStockMilli: 2000, isActive: true });
    await repo.recordPublish([{ itemId: deletedId, state: "live", remoteProductId: "p-gone", remoteVariantId: "v-gone", contentHash: "h" }], new Map());
    const requested: string[][] = [];
    connector.listRemoteItems = async () => [{ externalId: remote.externalId, productId: "p-1", variantId: remote.variantId, stockUnits: 5, pricePaise: 1000, isActive: true, name: "Item" }];
    connector.stockSnapshot = async (ids: string[]) => {
      requested.push(ids);
      if (ids.includes(`itm_${deletedId}`)) throw new MarketplaceError("unknown_item", "unknown_item", 404);
      return { epoch: "epoch", watermark: 10, items: [{ ...remote, stockUnits: 5 }] };
    };
    await bootstrapStock(repo, connector, false);
    expect(requested).toHaveLength(2);
    expect(new Set(requested[0])).toEqual(new Set([`itm_${itemId}`, `itm_${deletedId}`]));
    expect(requested[1]).toEqual([`itm_${itemId}`]);
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBeNull();
    expect(await repo.getAppSetting("sync.stock_epoch")).toBe("epoch");
    const refreshed = (await repo.listItems({ activeOnly: false })).find((i) => i.id === deletedId);
    expect(refreshed?.remoteProductId).toBeNull();
    expect(refreshed?.publishState).toBe("local_only");
  });

  it("allows marketplace bootstrap even when local stock is fractional", async () => {
    const { repo, itemId, connector, remote } = await fixture();
    await repo.adjustStock(itemId, -500, "adjustment"); // 4.5 units locally
    connector.stockSnapshot = async () => ({ epoch: "epoch", watermark: 10, items: [{ ...remote, stockUnits: 7 }] });
    await bootstrapStock(repo, connector, true);
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBeNull();
    expect((await repo.listItems({ activeOnly: false }))[0]?.stockMilli).toBe(7000);
  });

  it("clears bootstrap flag cleanly when there are no linked items", async () => {
    const repo = new MemoryRepository();
    await repo.setAppSetting("sync.stock_bootstrap_required", "true");
    const connector = { stockSnapshot: vi.fn() } as unknown as MarketplaceConnector;
    await bootstrapStock(repo, connector, false);
    expect(connector.stockSnapshot).not.toHaveBeenCalled();
    expect(await repo.getAppSetting("sync.stock_bootstrap_required")).toBe("false");
  });
});

describe("explicit shortage recovery", () => {
  const state = { externalId: "itm_1", variantId: "v", epoch: "e", sequence: 4, revision: 3, generation: 2, stockUnits: 2 };
  const parent = { ...state, operationId: "original", itemId: 1, choice: "remote" as const, expectedLocalStockMilli: 5000, capturedStockMilli: 5000, sourceBoundary: 1, status: "needs_review" as const, result: state, review: { currentStockMilli: 0, subsequentDeltaMilli: -3000, shortageMilli: 1000 } };
  function setup() {
    const journal = [parent] as import("@mytowncart-billing/storage").StockReconciliationIntent[];
    const repo = {
      listStockReconciliations: async () => journal,
      listItems: async () => [{ id: 1, stockMilli: 0 }],
      beginStockRecovery: vi.fn(async (input) => { const child = { ...input, capturedStockMilli: 0, sourceBoundary: 3, status: "pending" }; journal.push(child); return child; }),
      settleStockReconciliation: vi.fn(async (id, result) => { const child = journal.find((entry) => entry.operationId === id)!; Object.assign(child, { result, status: "needs_review", review: { currentStockMilli: 0, subsequentDeltaMilli: -1000, shortageMilli: 1000 } }); return child; }),
    } as unknown as BillingRepository;
    const accepted = new Map();
    const connector = {
      stockSnapshot: vi.fn(async () => ({ epoch: "e", watermark: 5, items: [state] })),
      stockReconciliation: vi.fn(async (id) => accepted.get(id) ?? null),
      reconcileStock: vi.fn(async (request) => { const result = { ...state, operationId: request.operationId, stockUnits: 0, generation: 3, watermark: 6 }; accepted.set(request.operationId, result); return result; }),
    } as unknown as MarketplaceConnector;
    return { repo, connector, journal };
  }
  const decision = { parentOperationId: "original", expectedLocalStockMilli: 0, reason: "counted empty", confirmed: true };
  it("captures fresh revision and zero target without rewriting original; repeated shortage remains review", async () => {
    const { repo, connector, journal } = setup();
    const result = await recoverStockShortage(repo, connector, decision);
    expect(repo.beginStockRecovery).toHaveBeenCalledWith(expect.objectContaining({ parentOperationId: "original", choice: "remote", stockUnits: 0, expectedLocalStockMilli: 0, revision: 3 }));
    expect(result.status).toBe("needs_review");
    expect(journal[0]).toEqual(parent);
    await recoverStockShortage(repo, connector, decision);
    expect(repo.beginStockRecovery).toHaveBeenCalledTimes(1);
  });
  it("recovers lost child response after restart using durable status before any fresh snapshot", async () => {
    const { repo, connector } = setup();
    const send = connector.reconcileStock!;
    connector.reconcileStock = vi.fn(async (request) => { await send(request); throw new Error("lost response"); });
    await expect(recoverStockShortage(repo, connector, decision)).rejects.toThrow("lost response");
    await recoverStockShortage(repo, connector, decision);
    expect(connector.reconcileStock).toHaveBeenCalledTimes(1);
    expect(connector.stockSnapshot).toHaveBeenCalledTimes(1);
    expect(repo.beginStockRecovery).toHaveBeenCalledTimes(1);
  });
  it("rejects stale local consent and missing reason before child creation", async () => {
    const { repo, connector } = setup();
    await expect(recoverStockShortage(repo, connector, { ...decision, expectedLocalStockMilli: 1000 })).rejects.toThrow("Local stock changed");
    await expect(recoverStockShortage(repo, connector, { ...decision, reason: " " })).rejects.toThrow("reason");
    expect(repo.beginStockRecovery).not.toHaveBeenCalled();
  });
});

describe("reconciliation freshness", () => {
  const remote: RemoteItem = { externalId: "itm_1", productId: "p", variantId: "v", stockUnits: 7, pricePaise: 100, isActive: true };
  const snapshot = () => JSON.stringify({ version: 2, at: new Date().toISOString(), items: [
    { externalId: "itm_1", stockUnits: 7, pricePaise: 100, remoteHash: "100:7:1" },
  ] });
  const repo = (stockMilli = 5000, saved: string | null = snapshot()) => ({
    getAppSetting: async () => saved,
    listItems: async () => [{ id: 1, name: "Item", stockMilli, pricePaise: 100, remoteProductId: "p", isActive: true }],
  }) as unknown as BillingRepository;
  const connector = (items: RemoteItem[]) => ({ listRemoteItems: async () => items }) as unknown as MarketplaceConnector;
  const targets = [row("stock", 7)];

  it("accepts matching local and freshly read marketplace values", async () => {
    await expect(validateReconcileTargets(targets, repo(), connector([remote]))).resolves.toBeUndefined();
  });
  it.each(["price", "stock", "bulk"])("uses marketplace values for an imported item (%s)", async (action) => {
    const storage = new MemoryRepository();
    const listing = { ...remote, externalId: "itm_47", pricePaise: 129900 };
    const baseline = { externalId: listing.externalId, variantId: listing.variantId, epoch: "epoch", sequence: 10, revision: 3, generation: 1, stockUnits: 7 };
    const itemId = await storage.upsertItem({
      name: "Item", barcode: "", categoryId: null, unitKind: "count", pricePaise: 119900,
      mrpPaise: 0, taxRateBp: 0, openingStockMilli: 7000, isActive: true,
      marketplaceLink: { productId: listing.productId, visible: true, baseline },
    });
    await storage.adjustStock(itemId, -2000, "adjustment");
    await saveRemoteSeen([{ ...listing, remoteHash: "129900:7:1" }], new Date(), storage);
    const marketplace = {
      listRemoteItems: async () => [listing],
      stockSnapshot: async () => ({ epoch: "epoch", watermark: 10, items: [baseline] }),
      stockReconciliation: async () => null,
      reconcileStock: async (request: Parameters<MarketplaceConnector["reconcileStock"]>[0]) => ({
        ...baseline, operationId: request.operationId, watermark: 11,
        stockUnits: request.quantity, generation: 2, revision: 4,
      }),
    } as unknown as MarketplaceConnector;

    const displayed = (await getReconcileSnapshot(storage)) ?? [];
    expect(displayed.map((difference) => difference.kind)).toEqual(["stock", "price"]);
    const selected = displayed.filter((difference) => action === "bulk" || difference.kind === action);
    await validateReconcileTargets(selected, storage, marketplace, displayed);
    await applyReconciliation(selected, true, storage, marketplace);

    expect((await storage.listItems())[0]).toMatchObject({
      stockMilli: action === "price" ? 5000 : 7000,
      pricePaise: action === "stock" ? 119900 : 129900,
    });
  });
  it("rejects a reused marketplace ID even when the displayed numbers still match", async () => {
    const other = { ...remote, productId: "another-product" };
    await expect(validateReconcileTargets(targets, repo(), connector([other]))).rejects.toThrow("points to a different listing");
  });

  it("refreshes the review and hides another product's price and stock", async () => {
    const storage = new MemoryRepository();
    const itemId = await storage.upsertItem({
      name: "Item", barcode: "", categoryId: null, unitKind: "count", pricePaise: 100,
      mrpPaise: 0, taxRateBp: 0, openingStockMilli: 5000, isActive: true,
    });
    await storage.recordPublish([{
      itemId, state: "live", remoteProductId: remote.productId, remoteVariantId: remote.variantId, contentHash: null,
    }], new Map());
    const live = connector([{ ...remote, productId: "another-product" }, { ...remote, externalId: "itm_9" }]);
    await refreshReconcileEvidence(storage, live);
    expect(await getReconcileReview(storage)).toEqual({ rows: [], conflicts: ["Item"] });
    expect((await storage.listItems())[0]).toMatchObject({ pricePaise: 100, stockMilli: 5000 });
  });

  it("rejects changed marketplace values even in another field", async () => {
    await expect(validateReconcileTargets(targets, repo(), connector([{ ...remote, pricePaise: 101 }]))).rejects.toThrow("Sync now");
  });
  it("rejects local changes made by another client", async () => {
    await expect(validateReconcileTargets(targets, repo(6000), connector([remote]))).rejects.toThrow("Sync now");
  });
  it("rejects a new discrepancy in another field of a targeted item", async () => {
    const changed = { ...repo(), listItems: async () => [{ id: 1, name: "Item", stockMilli: 5000, pricePaise: 99, remoteProductId: "p", isActive: true }] } as BillingRepository;
    await expect(validateReconcileTargets(targets, changed, connector([remote]), targets)).rejects.toThrow("Sync now");
  });
  it("rejects missing, unavailable and ambiguous remote snapshots", async () => {
    await expect(validateReconcileTargets(targets, repo(), connector([]))).rejects.toThrow();
    await expect(validateReconcileTargets(targets, repo(5000, null), connector([remote]))).rejects.toThrow();
    await expect(validateReconcileTargets(targets, repo(), connector([remote, remote]))).rejects.toThrow();
  });
  it("does not treat a newly appearing item as missing", async () => {
    await expect(validateReconcileTargets([row("missing_remote", null)], repo(5000, JSON.stringify({ version: 2, at: new Date().toISOString(), items: [] })), connector([remote]))).rejects.toThrow();
  });
  it("fails closed when the marketplace cannot be read", async () => {
    const offline = { listRemoteItems: async () => { throw new Error("offline"); } } as unknown as MarketplaceConnector;
    await expect(validateReconcileTargets(targets, repo(), offline)).rejects.toThrow("offline");
  });
});
