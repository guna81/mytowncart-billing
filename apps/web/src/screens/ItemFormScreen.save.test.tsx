// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MemoryRepository } from "@mytowncart-billing/storage";
import { loadBillingEdits } from "../lib/billingEdits";
import { ItemFormScreen } from "./ItemFormScreen";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let repo: MemoryRepository;
const mockSync = vi.fn();

vi.mock("../lib/repository", () => ({ getRepository: () => repo, isLanServer: () => false }));
vi.mock("../lib/roles", () => ({ useIsOwner: () => true }));
vi.mock("../lib/autoSync", () => ({ triggerImmediateSync: (...a: unknown[]) => mockSync(...a) }));
vi.mock("../lib/connection", () => ({
  loadConnection: () => Promise.resolve({ baseUrl: "x" }),
  isMarketplaceSignedIn: () => true,
  subscribeToMarketplaceSession: () => () => undefined,
}));
vi.mock("../lib/marketplace", () => ({
  getConnector: () => ({
    listCategories: () => Promise.resolve([{ id: "cat-1", name: "Snacks", parentId: null }]),
    searchSharedCatalog: () => Promise.resolve({ results: [], total: 0 }),
  }),
}));

function q<T extends HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

async function flush() {
  for (let i = 0; i < 5; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }
}

async function type(id: string, value: string) {
  const el = q<HTMLInputElement>(id)!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    setter.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

// "Save in Billing" is the form's submit button. happy-dom wrongly reports the
// pack-quantity field (step 0.001, value 1) as invalid and blocks a click
// submit, so submit the form directly.
async function saveInBilling() {
  await act(async () => {
    q("item-save")!.closest("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await flush();
}

async function click(id: string) {
  await act(async () => { q<HTMLButtonElement>(id)!.click(); });
  await flush();
}

describe("ItemFormScreen save buttons", () => {
  let container: HTMLDivElement;
  let root: Root;
  let itemId: number;
  let categoryId: number;

  beforeEach(async () => {
    vi.clearAllMocks();
    repo = new MemoryRepository();
    categoryId = await repo.upsertCategory({ name: "Snacks" });
    itemId = await repo.upsertItem({
      name: "Parle-G", barcode: "", categoryId, unitKind: "count",
      pricePaise: 1000, mrpPaise: 1200, taxRateBp: 0, openingStockMilli: 10_000, isActive: true,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(path: string) {
    await act(async () => {
      root.render(
        <MemoryRouter initialEntries={[path]}>
          <Routes>
            <Route path="/items/new" element={<ItemFormScreen />} />
            <Route path="/items/:id/edit" element={<ItemFormScreen />} />
            <Route path="/items" element={<p data-testid="items-list">list</p>} />
          </Routes>
        </MemoryRouter>,
      );
    });
    await flush();
  }

  async function link() {
    await repo.setCategoryMarketplaceId(categoryId, "cat-1");
    await repo.recordPublish(
      [{ itemId, state: "live", remoteProductId: "p-1", remoteVariantId: "v-1", contentHash: "h" }],
      new Map([[categoryId, "cat-1"]]),
    );
  }

  it("lets a linked item be saved in Billing only, and remembers that", async () => {
    await link();
    await render(`/items/${itemId}/edit`);
    expect(q("item-linked-note")).not.toBeNull();
    expect(q<HTMLButtonElement>("item-save")!.disabled).toBe(false);
    expect(q("item-save")!.textContent).toBe("Save");
    expect(q("item-save-both")!.textContent).toBe("Save & Publish");
    await type("item-price", "9.50");
    await saveInBilling();
    expect(q("items-list")).not.toBeNull();
    expect(await repo.getItem(itemId)).toMatchObject({ pricePaise: 950 });
    expect(await loadBillingEdits(repo)).toEqual({ [String(itemId)]: "local" });
  });

  it("does not mark a linked item when only Billing fields changed", async () => {
    await link();
    await render(`/items/${itemId}/edit`);
    await type("item-hsn", "1905");
    await saveInBilling();
    expect(await repo.getItem(itemId)).toMatchObject({ hsnCode: "1905" });
    expect(await loadBillingEdits(repo)).toEqual({});
  });

  it("marks a linked item to send to MyTownCart and syncs now", async () => {
    await link();
    await render(`/items/${itemId}/edit`);
    await type("item-name", "Parle-G 100g");
    await click("item-save-both");
    expect(await repo.getItem(itemId)).toMatchObject({ name: "Parle-G 100g" });
    expect(await loadBillingEdits(repo)).toEqual({ [String(itemId)]: "send" });
    expect(mockSync).toHaveBeenCalledWith(true);
  });

  it("publishes a local item when its category is on MyTownCart", async () => {
    await repo.setAppSetting("catalog.connected", "1");
    await repo.setAppSetting("catalog.seller", "s-1");
    await repo.setCategoryMarketplaceId(categoryId, "cat-1");
    await render(`/items/${itemId}/edit`);
    expect(q("item-linked-note")).toBeNull();
    await click("item-save-both");
    expect(await repo.getItem(itemId)).toMatchObject({ publishState: "queued" });
    // Marked so its photos go up (and it goes live) once MyTownCart creates it.
    expect(await loadBillingEdits(repo)).toEqual({ [String(itemId)]: "send" });
  });

  it("asks for a MyTownCart category before publishing a new item", async () => {
    await render("/items/new");
    await type("item-name", "Marie Gold");
    await type("item-price", "30");
    await click("item-save-both");
    expect(container.textContent).toContain("Choose a MyTownCart category above");
    expect((await repo.listItems({ activeOnly: false })).map((i) => i.name)).toEqual(["Parle-G"]);
  });

  it("does not create a second item when publishing a new item fails and is retried", async () => {
    // Not signed in to the catalog: the item saves, then queueing it fails.
    await repo.setCategoryMarketplaceId(categoryId, "cat-1");
    await render("/items/new");
    await type("item-name", "Marie Gold");
    await type("item-price", "30");
    await act(async () => {
      const select = q<HTMLSelectElement>("item-mtc-category")!;
      select.value = "cat-1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("item-save-both");
    expect(container.textContent).toContain("Sign in to MyTownCart");
    await click("item-save-both");
    expect((await repo.listItems({ activeOnly: false })).filter((i) => i.name === "Marie Gold")).toHaveLength(1);
  });

  it("saves a new item in Billing only as a local item", async () => {
    await render("/items/new");
    await type("item-name", "Marie Gold");
    await type("item-price", "30");
    await saveInBilling();
    const created = (await repo.listItems({ activeOnly: false })).find((i) => i.name === "Marie Gold");
    expect(created).toMatchObject({ publishState: "local_only", pricePaise: 3000 });
  });

  it("hides Save in Billing & MyTownCart for an archived local item", async () => {
    await repo.setItemActive(itemId, false);
    await render(`/items/${itemId}/edit`);
    expect(q("item-save-both")).toBeNull();
  });

  it("validates price > 0 before creating a new item on Save in Billing & MyTownCart", async () => {
    await repo.setCategoryMarketplaceId(categoryId, "cat-1");
    await render("/items/new");
    await type("item-name", "Freebie");
    await type("item-price", "0");
    await act(async () => {
      const select = q<HTMLSelectElement>("item-mtc-category")!;
      select.value = "cat-1";
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await click("item-save-both");
    expect(container.textContent).toContain("Price must be greater than zero");
    expect((await repo.listItems({ activeOnly: false })).some((i) => i.name === "Freebie")).toBe(false);
  });

  it("resets mtcChoice when switching local category and never overwrites an existing mapping", async () => {
    await repo.setCategoryMarketplaceId(categoryId, "cat-1");
    const otherCat = await repo.upsertCategory({ name: "Drinks" });
    await render("/items/new");
    await type("item-name", "Soda");
    await type("item-price", "20");
    // Pick unmapped category first, select cat-1 in mtcChoice, then switch to already-mapped category.
    const selects = Array.from(container.querySelectorAll("select"));
    const localCatSelect = selects[0]!;
    await act(async () => {
      localCatSelect.value = String(otherCat);
      localCatSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      const mtcSelect = q<HTMLSelectElement>("item-mtc-category")!;
      mtcSelect.value = "cat-1";
      mtcSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      localCatSelect.value = String(categoryId);
      localCatSelect.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(q<HTMLSelectElement>("item-mtc-category")!.value).toBe("");
  });
});
