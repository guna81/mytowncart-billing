// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from "vitest";

import type {
  AdoptResult,
  MarketplaceConnector,
  PlatformProduct,
} from "@mytowncart-billing/connector-mytowncart";
import { MemoryRepository } from "@mytowncart-billing/storage";
import { pullMissingRemoteItems, pullPlatformProducts } from "./pullService";

const product: PlatformProduct = {
  productId: "p-1",
  variantId: "v-1",
  name: "Hand Soap",
  categoryName: "Grocery",
  pricePaise: 4500,
  stockUnits: 7,
  isActive: true,
};
const marketplace = [{ id: "mc-1", name: "Grocery", parentId: null }];

function connector(adopt: (externalId: string) => AdoptResult): MarketplaceConnector {
  return {
    adoptProducts: (entries: { productId: string; externalId: string }[]) =>
      Promise.resolve(entries.map((e) => adopt(e.externalId))),
    listCategories: async () => marketplace,
    stockSnapshot: async (ids: string[]) => ({
      epoch: "epoch",
      watermark: 12,
      items: ids.map((externalId) => ({
        externalId, generation: 4, revision: 2, stockUnits: 7,
        variantId: externalId === "itm_1" ? "v-2" : externalId.startsWith("item-")
          ? externalId.replace("item-", "v-") : "v-1",
      })),
    }),
  } as unknown as MarketplaceConnector;
}

const adopted = (externalId: string): AdoptResult => ({
  externalId,
  productId: "p-1",
  variantId: "v-1",
  status: "adopted",
  visible: true,
  error: null,
});

describe("pullPlatformProducts", () => {
  it("creates a linked local item with category, price and stock", async () => {
    const repo = new MemoryRepository();
    const result = await pullPlatformProducts(repo, connector(adopted), [product], marketplace);
    expect(result.failed).toEqual([]);
    const [item] = (await repo.listItems({ activeOnly: false })).filter((i) => i.name === "Hand Soap");
    expect(item?.pricePaise).toBe(4500);
    expect(item?.stockMilli).toBe(7000);
    expect(item?.remoteProductId).toBe("p-1");
    expect(item?.remoteVariantId).toBe("v-1");
    expect(item?.publishState).toBe("live");
    const category = (await repo.listCategories()).find((c) => c.name === "Grocery");
    expect(category?.marketplaceCategoryId).toBe("mc-1");
  });

  it("keeps the MyTownCart barcode and MRP so imported items scan at the till", async () => {
    const repo = new MemoryRepository();
    const scanned: PlatformProduct = { ...product, barcode: " 8901234567890 ", mrpPaise: 5000 };
    const result = await pullPlatformProducts(repo, connector(adopted), [scanned], marketplace);
    expect(result.failed).toEqual([]);
    const item = await repo.findItemByBarcode("8901234567890");
    expect(item).toMatchObject({ name: "Hand Soap", mrpPaise: 5000, remoteProductId: "p-1" });
  });

  it("leaves inventory untouched when the server refuses the link", async () => {
    const repo = new MemoryRepository();
    const refuse = (externalId: string): AdoptResult => ({
      ...adopted(externalId),
      status: "error",
      productId: null,
      error: "That external_id is already in use.",
    });
    const result = await pullPlatformProducts(repo, connector(refuse), [product], marketplace);
    expect(result.pulled).toEqual([]);
    expect(result.failed[0]?.error).toBe("That external_id is already in use.");
    expect(await repo.listItems({ activeOnly: false })).toEqual([]);
  });

  it("keeps hidden MyTownCart products active locally with publishState hidden", async () => {
    const repo = new MemoryRepository();
    const hiddenProduct: PlatformProduct = { ...product, isActive: false };
    const result = await pullPlatformProducts(repo, connector((id) => ({ ...adopted(id), visible: false })), [hiddenProduct], marketplace);
    expect(result.failed).toEqual([]);
    const item = (await repo.listItems({ activeOnly: true })).find((i) => i.name === "Hand Soap");
    expect(item?.isActive).toBe(true);
    expect(item?.publishState).toBe("hidden");
  });
});

describe("pullMissingRemoteItems", () => {
  const listing = { ...product, variantId: "v-1", externalId: "itm_47" };
  const mtc = connector(adopted);

  it("keeps shared IDs across devices and leaves opening stock unchanged on retry", async () => {
    const first = new MemoryRepository();
    const second = new MemoryRepository();
    await pullMissingRemoteItems(second, mtc, [{ ...listing, productId: "p-2", variantId: "v-2", externalId: "itm_1" }]);
    await pullMissingRemoteItems(first, mtc, [listing]);
    await pullMissingRemoteItems(second, mtc, [listing]);
    await pullMissingRemoteItems(second, mtc, [{ ...listing, stockUnits: 12 }]);

    const [a] = (await first.listItems()).filter((item) => item.remoteProductId === product.productId);
    const [b] = (await second.listItems()).filter((item) => item.remoteProductId === product.productId);
    expect(a?.id).not.toBe(b?.id);
    expect(a?.marketplaceExternalId).toBe("itm_47");
    expect(b?.marketplaceExternalId).toBe("itm_47");
    expect(b?.stockMilli).toBe(7000);
    expect(await second.listStockProtocolStates()).toContainEqual(expect.objectContaining({
      externalId: "itm_47", variantId: "v-1", generation: 4, sequence: 12,
    }));
  });

  it("imports more than 100 managed listings and can retry a failed local insert", async () => {
    const repo = new MemoryRepository();
    const listings = Array.from({ length: 101 }, (_, n) => ({
      ...listing, externalId: `item-${n}`, productId: `p-${n}`, variantId: `v-${n}`,
    }));
    vi.spyOn(repo, "upsertItem").mockRejectedValueOnce(new Error("disk error"));
    const first = await pullMissingRemoteItems(repo, mtc, listings);
    expect(first.pulled).toHaveLength(100);
    expect(first.failed).toEqual([{ name: product.name, error: "disk error" }]);
    expect((await repo.listItems()).every((item) => item.remoteProductId !== null)).toBe(true);

    expect((await pullMissingRemoteItems(repo, mtc, listings)).pulled).toEqual(["p-0"]);
    expect(await repo.listItems()).toHaveLength(101);
  });

  it("reuses the same platform ID after adoption succeeds but local storage fails", async () => {
    const repo = new MemoryRepository();
    const mtc = connector(adopted);
    const adopt = vi.spyOn(mtc, "adoptProducts");
    vi.spyOn(repo, "upsertItem").mockRejectedValueOnce(new Error("disk error"));

    expect((await pullPlatformProducts(repo, mtc, [product], marketplace)).failed).toHaveLength(1);
    expect(await repo.listItems({ activeOnly: false })).toEqual([]);
    expect((await pullPlatformProducts(repo, mtc, [product], marketplace)).pulled).toEqual(["p-1"]);
    expect(adopt.mock.calls[0]).toEqual(adopt.mock.calls[1]);
  });
});
