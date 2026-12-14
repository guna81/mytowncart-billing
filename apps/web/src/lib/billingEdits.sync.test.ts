// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import type {
  MarketplaceConnector,
  PublishItem,
  RemoteItem,
  UpsertResult,
} from "@mytowncart-billing/connector-mytowncart";
import { MemoryRepository } from "@mytowncart-billing/storage";

import { clearBillingEdits, loadBillingEdits, markBillingEdit } from "./billingEdits";
import { runSync } from "./syncEngine";

const now = () => new Date("2026-12-12T10:00:00.000Z");

function connector(opts: {
  remote: () => RemoteItem[];
  upsert?: (items: PublishItem[]) => UpsertResult[];
  sent?: PublishItem[];
}): MarketplaceConnector {
  return {
    connect: () => Promise.reject(new Error("unused")),
    me: () => Promise.reject(new Error("unused")),
    listCategories: () => Promise.resolve([{ id: "cat-1", name: "Snacks", parentId: null }]),
    upsertItems: (items) => {
      opts.sent?.push(...items);
      return Promise.resolve(opts.upsert ? opts.upsert(items) : items.map((i) => ({
        externalId: i.externalId,
        productId: i.existingLink?.productId ?? null,
        variantId: i.existingLink?.variantId ?? null,
        status: "updated" as const,
        visible: true,
        error: null,
      })));
    },
    uploadImage: () => Promise.resolve(),
    pushStock: () => Promise.resolve([]),
    pullStock: () => Promise.resolve({ moves: [], nextCursor: 0, epoch: "e1", watermark: 0 }),
    listRemoteItems: () => Promise.resolve(opts.remote()),
    listPlatformProducts: () => Promise.resolve([]),
    adoptProducts: () => Promise.resolve([]),
    stockSnapshot: () => Promise.resolve({ epoch: "e1", watermark: 0, items: [] }),
    reconcileStock: () => Promise.reject(new Error("unused")),
    stockReconciliation: () => Promise.resolve(null),
  } as MarketplaceConnector;
}

async function linkedItem() {
  const repo = new MemoryRepository();
  await repo.setAppSetting("sync.stock_epoch", "e1");
  const categoryId = await repo.upsertCategory({ name: "Snacks" });
  await repo.setCategoryMarketplaceId(categoryId, "cat-1");
  const itemId = await repo.upsertItem({
    name: "Parle-G", barcode: "", categoryId, unitKind: "count",
    pricePaise: 1000, mrpPaise: 1200, taxRateBp: 0, openingStockMilli: 10_000, isActive: true,
  });
  await repo.recordPublish(
    [{ itemId, state: "live", remoteProductId: "p-1", remoteVariantId: "v-1", contentHash: null }],
    new Map([[categoryId, "cat-1"]]),
  );
  const edit = (fields: { name?: string; pricePaise?: number; mrpPaise?: number; barcode?: string }) =>
    repo.upsertItem({
      id: itemId, name: fields.name ?? "Parle-G", barcode: fields.barcode ?? "", categoryId, unitKind: "count",
      pricePaise: fields.pricePaise ?? 1000, mrpPaise: fields.mrpPaise ?? 1200, taxRateBp: 0,
      openingStockMilli: 0, isActive: true,
    });
  const remote = (name: string, pricePaise: number): RemoteItem => ({
    name, externalId: `itm_${itemId}`, productId: "p-1", variantId: "v-1",
    pricePaise, stockUnits: 10, isActive: true,
  });
  return { repo, itemId, edit, remote };
}

const sync = (repo: MemoryRepository, c: MarketplaceConnector) =>
  runSync({ repo, connector: c, now, isApproved: () => true }, { serverCatalog: true, pullStock: false });

describe("billing edits store", () => {
  it("marks, overwrites and clears only the matching mode", async () => {
    const repo = new MemoryRepository();
    await markBillingEdit(repo, [1, 2], "local");
    await markBillingEdit(repo, [2], "send");
    expect(await loadBillingEdits(repo)).toEqual({ "1": "local", "2": "send" });
    await clearBillingEdits(repo, [1, 2], "send");
    expect(await loadBillingEdits(repo)).toEqual({ "1": "local" });
    await clearBillingEdits(repo, [1]);
    expect(await repo.getAppSetting("catalog.billing_edits")).toBeNull();
  });
});

describe("Save in Billing only", () => {
  it("keeps Billing's name and price instead of MyTownCart's", async () => {
    const { repo, itemId, edit, remote } = await linkedItem();
    await edit({ name: "Parle-G 100g", pricePaise: 900 });
    await markBillingEdit(repo, [itemId], "local");
    const sent: PublishItem[] = [];
    const out = await sync(repo, connector({ remote: () => [remote("Parle-G", 1000)], sent }));
    expect(out.problems).toEqual([]);
    expect(sent).toEqual([]);
    expect(await repo.getItem(itemId)).toMatchObject({ name: "Parle-G 100g", pricePaise: 900 });
    expect(await loadBillingEdits(repo)).toEqual({ [String(itemId)]: "local" });
  });

  it("still takes MyTownCart's values for items not edited in Billing", async () => {
    const { repo, itemId, remote } = await linkedItem();
    await sync(repo, connector({ remote: () => [remote("Server name", 1700)] }));
    expect(await repo.getItem(itemId)).toMatchObject({ name: "Server name", pricePaise: 1700 });
  });
});

describe("Save in Billing & MyTownCart", () => {
  it("sends name, price, MRP and barcode to the existing listing, then resumes pulling", async () => {
    const { repo, itemId, edit, remote } = await linkedItem();
    await edit({ name: "Parle-G 100g", pricePaise: 900, mrpPaise: 1100, barcode: "8901" });
    await markBillingEdit(repo, [itemId], "send");
    const sent: PublishItem[] = [];
    // MyTownCart still shows the old values when the pull runs in the same sync.
    const out = await sync(repo, connector({ remote: () => [remote("Parle-G", 1000)], sent }));
    expect(out.problems).toEqual([]);
    expect(out.catalogSent).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({
      externalId: `itm_${itemId}`, name: "Parle-G 100g", pricePaise: 900, mrpPaise: 1100,
      barcode: "8901", existingLink: { productId: "p-1", variantId: "v-1" },
    });
    expect(sent[0]?.createHidden).toBeUndefined();
    expect(await repo.getItem(itemId)).toMatchObject({ name: "Parle-G 100g", pricePaise: 900, remoteProductId: "p-1" });
    expect(await loadBillingEdits(repo)).toEqual({});
  });

  it("keeps the edit marked when MyTownCart rejects it, and never pulls over it", async () => {
    const { repo, itemId, edit, remote } = await linkedItem();
    await edit({ pricePaise: 900 });
    await markBillingEdit(repo, [itemId], "send");
    const out = await sync(repo, connector({
      remote: () => [remote("Parle-G", 1000)],
      upsert: (items) => items.map((i) => ({
        externalId: i.externalId, productId: null, variantId: null, status: "error", visible: false, error: "price too low",
      })),
    }));
    expect(out.problems.some((p) => p.includes("price too low"))).toBe(true);
    expect(out.draftProblems?.[itemId]).toBe("price too low");
    expect(await repo.getItem(itemId)).toMatchObject({ pricePaise: 900 });
    expect(await loadBillingEdits(repo)).toEqual({ [String(itemId)]: "send" });
  });

  it("keeps the edit marked when the network is down", async () => {
    const { repo, itemId, edit } = await linkedItem();
    await edit({ pricePaise: 900 });
    await markBillingEdit(repo, [itemId], "send");
    const c = connector({ remote: () => { throw new Error("offline"); } });
    c.upsertItems = () => Promise.reject(new Error("offline"));
    c.listCategories = () => Promise.reject(new Error("offline"));
    await sync(repo, c);
    expect(await loadBillingEdits(repo)).toEqual({ [String(itemId)]: "send" });
    expect(await repo.getItem(itemId)).toMatchObject({ pricePaise: 900 });
  });

  it("forgets a mark on an item that is no longer linked", async () => {
    const repo = new MemoryRepository();
    const itemId = await repo.upsertItem({
      name: "Local", barcode: "", categoryId: null, unitKind: "count",
      pricePaise: 1000, mrpPaise: 0, taxRateBp: 0, openingStockMilli: 0, isActive: true,
    });
    await markBillingEdit(repo, [itemId], "send");
    await sync(repo, connector({ remote: () => [] }));
    expect(await loadBillingEdits(repo)).toEqual({});
  });
});

describe("Save in Billing & MyTownCart: photos", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);

  async function hiddenWithPhoto() {
    const setup = await linkedItem();
    await setup.repo.recordPublish(
      [{ itemId: setup.itemId, state: "hidden", remoteProductId: "p-1", remoteVariantId: "v-1", contentHash: null }],
      new Map(),
    );
    await setup.repo.addItemImage(setup.itemId, PNG, "hash-1", true);
    await markBillingEdit(setup.repo, [setup.itemId], "send");
    return setup;
  }
  const hiddenResult = (items: PublishItem[]): UpsertResult[] => items.map((i) => ({
    externalId: i.externalId, productId: "p-1", variantId: "v-1", status: "updated", visible: false, error: null,
  }));

  it("uploads a photo MyTownCart doesn't have; the first photo makes the hidden listing live", async () => {
    const { repo, itemId, remote } = await hiddenWithPhoto();
    const uploads: { externalId: string; isMain: boolean; options: unknown }[] = [];
    const c = connector({ remote: () => [{ ...remote("Parle-G", 1000), isActive: false, mainImage: null }], upsert: hiddenResult });
    c.uploadImage = (externalId, _file, isMain, options) => {
      uploads.push({ externalId, isMain: isMain ?? false, options });
      return Promise.resolve({ imageId: "img-1", isMain: true, isActive: true });
    };
    const out = await sync(repo, c);
    expect(out.problems).toEqual([]);
    expect(uploads).toEqual([{ externalId: `itm_${itemId}`, isMain: true, options: undefined }]);
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "live" });
    expect((await repo.listItemImages(itemId))[0]?.imageUploadedAt).not.toBeNull();
    expect(await loadBillingEdits(repo)).toEqual({});

    // The next sync sees the server's copy and neither re-uploads nor downloads it back.
    c.downloadImage = () => Promise.reject(new Error("should not download"));
    const next = await sync(repo, c);
    c.listRemoteItems = () => Promise.resolve([{
      ...remote("Parle-G", 1000), mainImage: { id: "img-1", url: "https://x/img-1.jpg", uploadedAt: "2026-12-12T10:00:00Z" },
    }]);
    const after = await sync(repo, c);
    expect([...next.problems, ...after.problems]).toEqual([]);
    expect(uploads).toHaveLength(1);
    expect(await repo.listItemImages(itemId)).toHaveLength(1);
  });

  it("keeps the item marked and shows the error when the photo upload fails", async () => {
    const { repo, itemId, remote } = await hiddenWithPhoto();
    const c = connector({ remote: () => [{ ...remote("Parle-G", 1000), isActive: false, mainImage: null }], upsert: hiddenResult });
    c.uploadImage = () => Promise.reject(new Error("image too large"));
    const out = await sync(repo, c);
    expect(out.draftProblems?.[itemId]).toContain("image too large");
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "hidden" });
    expect(await loadBillingEdits(repo)).toEqual({ [String(itemId)]: "send" });
  });

  it("does not revert a replaced main photo when listRemoteItems still returns the old photo in the same sync", async () => {
    const { repo, itemId, remote } = await linkedItem();
    await repo.addItemImage(itemId, PNG, "hash-old", true);
    await repo.recordImageUploads([{ itemId, imageHash: "hash-old", uploadedAt: "2026-12-12T09:00:00Z" }]);
    await repo.setAppSetting("sync.photo_baseline", JSON.stringify({ [`itm_${itemId}`]: { r: "img-old", l: "hash-old" } }));
    const PNG2 = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 4, 5, 6]);
    await repo.addItemImage(itemId, PNG2, "hash-new", true);
    await markBillingEdit(repo, [itemId], "send");
    const c = connector({
      remote: () => [{
        ...remote("Parle-G", 1000),
        mainImage: { id: "img-old", url: "https://x/img-old.jpg", uploadedAt: "2026-12-12T09:00:00Z" },
      }],
    });
    c.uploadImage = () => Promise.resolve({ imageId: "img-new", isMain: true, isActive: true });
    c.downloadImage = () => Promise.reject(new Error("should not revert to stale remote photo"));
    const out = await sync(repo, c);
    expect(out.problems).toEqual([]);
    expect((await repo.listItemImages(itemId)).find((i) => i.isMain)?.imageHash).toBe("hash-new");
  });
});

describe("Save in Billing & MyTownCart: new item", () => {
  const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9]);

  async function queuedItem(withPhoto: boolean) {
    const repo = new MemoryRepository();
    await repo.setAppSetting("sync.stock_epoch", "e1");
    await repo.setAppSetting("catalog.connected", "1");
    await repo.setAppSetting("catalog.seller", "s-1");
    const categoryId = await repo.upsertCategory({ name: "Snacks" });
    await repo.setCategoryMarketplaceId(categoryId, "cat-1");
    const itemId = await repo.upsertItem({
      name: "Marie Gold", barcode: "", categoryId, unitKind: "count",
      pricePaise: 3000, mrpPaise: 0, taxRateBp: 0, openingStockMilli: 4000, isActive: true,
    });
    if (withPhoto) await repo.addItemImage(itemId, PNG, "hash-new", true);
    await repo.queueLocalItem(itemId);
    await markBillingEdit(repo, [itemId], "send");
    const uploads: string[] = [];
    const c = connector({
      remote: () => [],
      upsert: (items) => items.map((i) => ({
        externalId: i.externalId, productId: "p-9", variantId: "v-9",
        status: i.existingLink ? "updated" : "created", visible: false, error: null,
      })),
    });
    c.stockSnapshot = (ids) => Promise.resolve({ epoch: "e1", watermark: 1, items: ids.map((externalId) => ({
      externalId, variantId: "v-9", generation: 1, revision: 1, stockUnits: 4,
    })) });
    c.uploadImage = (externalId) => {
      uploads.push(externalId);
      return Promise.resolve({ imageId: "img-9", isMain: true, isActive: true });
    };
    return { repo, itemId, c, uploads };
  }

  it("creates the listing, sends the photo and goes live in one sync", async () => {
    const { repo, itemId, c, uploads } = await queuedItem(true);
    const out = await sync(repo, c);
    expect(out.problems).toEqual([]);
    expect(uploads).toHaveLength(1);
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "live", remoteProductId: "p-9", stockMilli: 4000 });
    expect(await loadBillingEdits(repo)).toEqual({});
  });

  it("keeps the mark while the listing can't be created yet", async () => {
    const { repo, itemId, c, uploads } = await queuedItem(true);
    c.upsertItems = () => Promise.reject(new Error("offline"));
    await sync(repo, c);
    expect(uploads).toEqual([]);
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "queued" });
    expect(await loadBillingEdits(repo)).toEqual({ [String(itemId)]: "send" });
  });

  it("stays hidden when the item has no photo", async () => {
    const { repo, itemId, c, uploads } = await queuedItem(false);
    await sync(repo, c);
    expect(uploads).toEqual([]);
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "hidden", remoteProductId: "p-9" });
  });
});
