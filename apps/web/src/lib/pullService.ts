// SPDX-License-Identifier: Apache-2.0
/**
 * "Pull": bring products that exist only on MyTownCart into this app. Each one
 * becomes a local item that is linked to the live product (server-side adopt),
 * so later price/stock syncs and publishes update it instead of creating a
 * duplicate. Photos are not pulled; the product keeps its photos on MyTownCart.
 */
import type {
  MarketplaceCategory,
  MarketplaceConnector,
  PlatformProduct,
  RemoteItem,
} from "@mytowncart-billing/connector-mytowncart";
import { externalIdOf } from "@mytowncart-billing/core";
import type { BillingRepository, ItemInput, StockProtocolState } from "@mytowncart-billing/storage";
import { IMPORTED_VARIANT_GROUP_PREFIX } from "./variantSync";

export interface PullResult {
  pulled: string[];
  failed: { name: string; error: string }[];
}

function sameName(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

async function resolveLocalCategory(
  repo: BillingRepository,
  categoryName: string,
  marketplace: readonly MarketplaceCategory[],
): Promise<number | null> {
  if (categoryName.trim() === "") return null;
  const remoteCategory = marketplace.find((c) => sameName(c.name, categoryName));
  const local = (await repo.listCategories()).find((c) => sameName(c.name, categoryName));
  const categoryId = local?.id ?? (await repo.upsertCategory({ name: categoryName.trim() }));
  if (remoteCategory && local?.marketplaceCategoryId !== remoteCategory.id) {
    await repo.setCategoryMarketplaceId(categoryId, remoteCategory.id);
  }
  return categoryId;
}

type CatalogListing = Pick<RemoteItem, "categoryName" | "description" | "variantGroup" | "variantOptions" | "barcode" | "mrpPaise"> & {
  externalId: string;
  productId: string;
  variantId: string;
  name: string;
  pricePaise: number;
  isActive: boolean;
};

/** Import already-linked listings using the identity shared by all devices. */
export async function pullMissingRemoteItems(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  remoteItems: readonly RemoteItem[],
): Promise<PullResult> {
  const result: PullResult = { pulled: [], failed: [] };
  const existing = await repo.listItems({ activeOnly: false });
  const queued = new Set(existing.filter((i) => i.publishState === "queued")
    .map((i) => externalIdOf(i.id, i.marketplaceExternalId)));
  const linked = new Map(existing.filter((i) => i.remoteProductId !== null)
    .map((i) => [externalIdOf(i.id, i.marketplaceExternalId), i]));
  const missing: CatalogListing[] = [];
  const identities = new Map<string, RemoteItem | null>();
  for (const remote of remoteItems) {
    const previous = identities.get(remote.externalId);
    if (previous === undefined) identities.set(remote.externalId, remote);
    else if (previous && (previous.productId !== remote.productId || previous.variantId !== remote.variantId)) {
      identities.set(remote.externalId, null);
      result.failed.push({ name: remote.name ?? remote.externalId, error: "Marketplace identity is shared by multiple listings" });
    }
  }
  for (const remote of identities.values()) {
    if (!remote) continue;
    if (!remote.externalId || queued.has(remote.externalId) || !remote.name?.trim() || !remote.variantId) continue;
    const prior = linked.get(remote.externalId);
    if (prior) {
      if (prior.remoteProductId !== remote.productId || prior.remoteVariantId !== remote.variantId) {
        result.failed.push({ name: remote.name, error: "Marketplace listing identity changed" });
      }
      continue;
    }
    missing.push({ ...remote, name: remote.name, variantId: remote.variantId });
  }
  if (missing.length > 0) {
    await importLinkedItems(repo, connector, await connector.listCategories(), missing, result);
  }
  return result;
}

export async function pullPlatformProducts(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  products: readonly PlatformProduct[],
  marketplace: readonly MarketplaceCategory[],
): Promise<PullResult> {
  const result: PullResult = { pulled: [], failed: [] };
  const candidates = products.flatMap((product) => {
    if (!product.variantId) {
      result.failed.push({ name: product.name, error: "product has no price/stock record" });
      return [];
    }
    return [{ ...product, variantId: product.variantId, externalId: `mtc_${product.productId}` }];
  });

  for (let index = 0; index < candidates.length; index += 100) {
    const batch = candidates.slice(index, index + 100);
    try {
      // A retry after a lost response or failed local write uses the same links.
      const adopted = await connector.adoptProducts(batch.map(({ productId, variantId, externalId }) => ({
        productId, variantId, externalId,
      })));
      const byExternalId = new Map(adopted.map((entry) => [entry.externalId, entry]));
      const linked = batch.flatMap((product) => {
        const entry = byExternalId.get(product.externalId);
        if (!entry || entry.status === "error" ||
            entry.productId !== product.productId || entry.variantId !== product.variantId) {
          result.failed.push({ name: product.name, error: entry?.error ?? "the server did not confirm the link" });
          return [];
        }
        return [{ ...product, isActive: entry.visible }];
      });
      await importLinkedItems(repo, connector, marketplace, linked, result);
    } catch (err) {
      for (const product of batch) result.failed.push({ name: product.name, error: errorText(err) });
    }
  }
  return result;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function importLinkedItems(
  repo: BillingRepository,
  connector: MarketplaceConnector,
  marketplace: readonly MarketplaceCategory[],
  listings: readonly CatalogListing[],
  result: PullResult,
): Promise<void> {
  for (let index = 0; index < listings.length; index += 200) {
    const batch = listings.slice(index, index + 200);
    try {
      const { items, epoch, watermark } = await connector.stockSnapshot(batch.map((item) => item.externalId));
      const byExternalId = new Map(items.map((item) => [item.externalId, item]));
      for (const product of batch) {
        try {
          const stock = byExternalId.get(product.externalId);
          if (stock?.variantId !== product.variantId) throw new Error("Marketplace stock identity changed");
          await importLinkedItem(repo, marketplace, product, { ...stock, epoch, sequence: watermark });
          result.pulled.push(product.productId);
        } catch (err) {
          result.failed.push({ name: product.name, error: errorText(err) });
        }
      }
    } catch (err) {
      for (const product of batch) result.failed.push({ name: product.name, error: errorText(err) });
    }
  }
}

async function importLinkedItem(
  repo: BillingRepository,
  marketplace: readonly MarketplaceCategory[],
  product: CatalogListing,
  baseline: StockProtocolState,
): Promise<void> {
  const categoryId = await resolveLocalCategory(repo, product.categoryName ?? "", marketplace);
  const input: ItemInput = {
    name: product.name.trim(),
    // Keep the marketplace barcode so the item scans at the till.
    barcode: product.barcode?.trim() ?? "",
    categoryId,
    unitKind: "count",
    pricePaise: product.pricePaise,
    mrpPaise: product.mrpPaise ?? 0,
    taxRateBp: 0,
    openingStockMilli: baseline.stockUnits * 1000,
    isActive: true,
    description: product.description ?? "",
    ...(product.variantGroup ? {
      variantGroup: IMPORTED_VARIANT_GROUP_PREFIX + product.variantGroup,
      variantOptions: product.variantOptions ?? {},
    } : {}),
    marketplaceLink: { productId: product.productId, visible: product.isActive, baseline },
  };
  await repo.upsertItem(input);
}
