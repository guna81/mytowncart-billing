// SPDX-License-Identifier: Apache-2.0
/**
 * Edits made in Billing to items that are already on MyTownCart.
 *
 * MyTownCart normally provides the name, price and description of a linked
 * item, and the automatic pull copies them here. The item form lets the seller
 * choose instead:
 *
 * - "local": keep Billing's own name, price and description for this item.
 *   The pull leaves those fields alone until the seller sends the item to
 *   MyTownCart with "Save in Billing & MyTownCart".
 * - "send": send this item's name, price, MRP, barcode and description to
 *   MyTownCart at the next sync. The pull leaves those fields alone until the
 *   send succeeds, so an edit made offline is not lost.
 *
 * Kept in app settings as `{ [itemId]: mode }`.
 */
import type { BillingRepository } from "@mytowncart-billing/storage";

export type BillingEditMode = "local" | "send";
export type BillingEdits = Record<string, BillingEditMode>;

const KEY = "catalog.billing_edits";

export async function loadBillingEdits(repo: BillingRepository): Promise<BillingEdits> {
  try {
    const parsed = JSON.parse((await repo.getAppSetting(KEY)) ?? "{}") as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: BillingEdits = {};
    for (const [id, mode] of Object.entries(parsed)) {
      if (mode === "local" || mode === "send") out[id] = mode;
    }
    return out;
  } catch {
    return {};
  }
}

async function save(repo: BillingRepository, edits: BillingEdits): Promise<void> {
  await repo.setAppSetting(KEY, Object.keys(edits).length === 0 ? null : JSON.stringify(edits));
}

/** Records how an item's edit should be treated; reads fresh so other entries are kept. */
export async function markBillingEdit(
  repo: BillingRepository,
  itemIds: readonly number[],
  mode: BillingEditMode,
): Promise<void> {
  if (itemIds.length === 0) return;
  const edits = await loadBillingEdits(repo);
  for (const id of itemIds) edits[String(id)] = mode;
  await save(repo, edits);
}

/**
 * Forgets items after they were sent. Only entries still in `mode` are removed,
 * so an edit saved again as Billing-only while the send was running is kept.
 */
export async function clearBillingEdits(
  repo: BillingRepository,
  itemIds: readonly number[],
  mode?: BillingEditMode,
): Promise<void> {
  if (itemIds.length === 0) return;
  const edits = await loadBillingEdits(repo);
  let changed = false;
  for (const id of itemIds) {
    const key = String(id);
    if (edits[key] !== undefined && (mode === undefined || edits[key] === mode)) {
      delete edits[key];
      changed = true;
    }
  }
  if (changed) await save(repo, edits);
}
