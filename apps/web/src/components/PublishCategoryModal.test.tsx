// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Category, Item } from "@mytowncart-billing/storage";
import { clearMarketplaceCategoryCache, PublishCategoryModal } from "./PublishCategoryModal";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockListCategories = vi.fn();
const mockAssign = vi.fn();

vi.mock("../lib/marketplace", () => ({ getConnector: () => ({ listCategories: () => mockListCategories() }) }));
vi.mock("../lib/repository", () => ({ getRepository: () => ({ repo: true }) }));
vi.mock("../lib/categoryAssign", () => ({
  assignMarketplaceCategory: (...args: unknown[]) => mockAssign(...args),
}));

const MARKETPLACE = [
  { id: "c-phones", name: "Mobile Phones", parentId: null },
  { id: "c-acc", name: "Mobile Accessories", parentId: null },
];

const ITEM = { id: 7, name: "USB Charger", categoryId: null, publishState: "local_only" } as unknown as Item;

function q<T extends HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

async function flush() {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("PublishCategoryModal", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.clearAllMocks();
    clearMarketplaceCategoryCache();
    mockListCategories.mockResolvedValue(MARKETPLACE);
    mockAssign.mockResolvedValue(undefined);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  async function render(props: { item: Item | null; categories?: Category[]; onDone?: () => Promise<void> }) {
    const onDone = vi.fn(props.onDone ?? (async () => undefined));
    const onClose = vi.fn();
    await act(async () => {
      root.render(
        <PublishCategoryModal
          item={props.item}
          categories={props.categories ?? []}
          confirmLabel="Save and publish"
          onClose={onClose}
          onDone={onDone}
        />,
      );
    });
    await flush();
    return { onDone, onClose };
  }

  it("stays closed with no item", async () => {
    await render({ item: null });
    expect(q("publish-category-modal")).toBeNull();
    expect(mockListCategories).not.toHaveBeenCalled();
  });

  it("assigns the chosen category and then runs onDone", async () => {
    const { onDone } = await render({ item: ITEM });
    const select = q<HTMLSelectElement>("publish-category-select");
    expect(select).not.toBeNull();
    await act(async () => {
      select!.value = "c-phones";
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      q("publish-category-confirm")?.click();
    });
    await flush();
    expect(mockAssign).toHaveBeenCalledWith({ repo: true }, ITEM, [], { id: "c-phones", name: "Mobile Phones" });
    expect(onDone).toHaveBeenCalledWith(ITEM);
  });

  it("shows a publish error inside the popup", async () => {
    await render({
      item: ITEM,
      onDone: async () => {
        throw new Error("Use a per-piece item with a positive price");
      },
    });
    const select = q<HTMLSelectElement>("publish-category-select");
    await act(async () => {
      select!.value = "c-acc";
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await act(async () => {
      q("publish-category-confirm")?.click();
    });
    await flush();
    expect(q("publish-category-error")?.textContent).toContain("positive price");
    expect(q("publish-category-modal")).not.toBeNull();
  });

  it("warns when the item's local category is shared", async () => {
    const item = { ...ITEM, categoryId: 3 } as Item;
    await render({ item, categories: [{ id: 3, name: "Accessories", marketplaceCategoryId: null } as Category] });
    expect(q("publish-category-shared-note")?.textContent).toContain("Accessories");
  });

  it("shows a load error when categories cannot be fetched", async () => {
    mockListCategories.mockRejectedValue(new Error("offline"));
    await render({ item: ITEM });
    expect(q("publish-category-load-error")?.textContent).toContain("offline");
    expect(q<HTMLButtonElement>("publish-category-confirm")?.disabled).toBe(true);
  });
});
