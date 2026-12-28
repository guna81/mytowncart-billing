// SPDX-License-Identifier: Apache-2.0
/**
 * In-memory adapter implementing the same repository semantics as the Rust
 * shell (invoice counters per (fy, prefix), compensating void movements,
 * cached stock = ledger sum, per-row CSV import isolation). Used by Vitest
 * and by the web UI when it is NOT running inside Tauri (plain-browser dev
 * and Playwright).
 */

import { externalIdOf, formatInvoiceNumber, localIsoTimestamp, sortBatchesFifo, type ReportBill } from "@mytowncart-billing/core";
import { setSessionToken } from "./session";
import {
  buildCustomerLedger,
  computeCustomerBalances,
  creditNoteCashRefunds,
  type LedgerBill,
} from "./ledger";
import type {
  BillingRepository,
  BillFilter,
  CreatedBill,
  ItemFilter,
  NewBillPayload,
} from "./repository";
import type {
  AuditLog,
  AuditLogInput,
  BarcodeLookupResult,
  BatchInput,
  BillDetail,
  BillLineRow,
  BillSummary,
  Category,
  CreditNote,
  CreditNoteLine,
  Customer,
  CustomerInput,
  CustomerLedgerSummary,
  CustomerPayment,
  CustomerPaymentInput,
  DayEndClosure,
  DayEndClosureInput,
  DayEndExpectedCash,
  HeldBill,
  HeldBillInput,
  ImportRowOutcome,
  Item,
  ItemBarcode,
  ItemBatch,
  ItemImage,
  ItemInput,
  LoyaltyTransaction,
  NewCreditNotePayload,
  NewPurchasePayload,
  OutboxRow,
  PaymentRow,
  PublishOutcome,
  Purchase,
  PurchaseLine,
  ReconcileFix,
  RemoteItemLink,
  ShopProfile,
  StockDiscrepancyInput,
  StockMovementRecord,
  Supplier,
  SupplierInput,
  User,
  UserInput,
  UserRole,
} from "./types";

interface MemoryPhoto {
  bytes: Uint8Array;
  imageHash: string;
}

/**
 * Every data field of a `MemoryRepository`, as plain structured-cloneable
 * values (Maps, arrays, Uint8Arrays). The hosted web app persists this to
 * IndexedDB and backs it up (D13); see `memoryState.ts` for the byte form.
 */
export type MemoryState = Record<string, unknown>;

/** Fields that are not shop data and must never be exported or replaced. */
const NON_STATE_FIELDS = new Set(["kind", "useUniqueMarketplaceIds"]);

export class MemoryRepository implements BillingRepository {
  constructor(private readonly useUniqueMarketplaceIds = false) {}
  readonly kind = "memory" as const;

  private shopProfile: ShopProfile | null = null;
  private categories = new Map<number, Category>();
  private items = new Map<number, Item>();
  private customers = new Map<number, Customer>();
  private customerPayments: CustomerPayment[] = [];
  private bills = new Map<number, BillDetail>();
  private creditNotes = new Map<number, CreditNote>();
  private suppliers = new Map<number, Supplier>();
  private purchases = new Map<number, Purchase>();
  private users = new Map<number, User>();
  /** PINs by user id — kept apart from `User`, which only exposes `hasPin`. */
  private pins = new Map<number, string>();
  private auditLogs: AuditLog[] = [];
  private batches = new Map<number, ItemBatch>();
  private loyaltyTransactions: LoyaltyTransaction[] = [];
  private itemBarcodes = new Map<number, ItemBarcode>();
  private dayEndClosures = new Map<number, DayEndClosure>();
  private movements: StockMovementRecord[] = [];
  private invoiceCounters = new Map<string, number>(); // `${fy}${prefix}` -> next seq
  private nextIds = {
    category: 1, item: 1, customer: 1, customerPayment: 1, bill: 1, line: 1, payment: 1, movement: 1, held: 1,
    outbox: 1, creditNote: 1, creditNoteLine: 1, supplier: 1, purchase: 1, purchaseLine: 1, user: 1, auditLog: 1,
    batch: 1, loyaltyTx: 1, itemBarcode: 1, dayEndClosure: 1, itemImage: 1,
  };
  private photos = new Map<number, MemoryPhoto>();
  private itemImages = new Map<number, ItemImage>();
  private imageBytes = new Map<number, Uint8Array>();
  private held = new Map<number, HeldBill>();
  private outbox: OutboxRow[] = [];
  private stockStates = new Map<string, import("./types").StockProtocolState>();
  private stockIntents = new Map<string, import("./types").StockReconciliationIntent>();
  private stockRequests = new Map<string, import("./types").StockReconciliationInput>();
  private unresolvedStock(externalId?: string): boolean {
    return [...this.stockIntents.values()].some((i) => (!externalId || i.externalId === externalId) && (i.status === "pending" || i.status === "needs_review"));
  }
  private stockResults = new Map<string, import("./types").StockProtocolState>();
  private deliveries = new Map<number, import("./types").StockDeliveryClaim & { sourceId: number; externalId: string; status: "pending" | "done" | "quarantined"; claimUntil: string | null; nextAttemptAt: string | null }>();
  private cursors = new Map<string, string>();
  private appSettings = new Map<string, string>();

  /**
   * Snapshot of all data fields (live references — clone before mutating;
   * IndexedDB `put` and `encodeMemoryState` both copy). Methods and `kind`
   * are excluded, so new private fields are picked up automatically.
   */
  exportState(): MemoryState {
    const out: MemoryState = {};
    for (const [key, value] of Object.entries(this)) {
      if (NON_STATE_FIELDS.has(key) || typeof value === "function") continue;
      out[key] = value;
    }
    return out;
  }

  /**
   * Replace this repository's data with a snapshot from `exportState`.
   * Unknown keys are ignored; fields missing from an older snapshot keep
   * their fresh defaults, so adding a field stays backward compatible.
   */
  importState(state: MemoryState): void {
    const known = new Set(Object.keys(this));
    for (const [key, value] of Object.entries(state)) {
      if (NON_STATE_FIELDS.has(key) || !known.has(key)) continue;
      const current = (this as unknown as Record<string, unknown>)[key];
      if (typeof current === "function") continue;
      if (key === "nextIds" && typeof value === "object" && value !== null) {
        // Keep counters for id kinds added after the snapshot was taken.
        (this as unknown as Record<string, unknown>)[key] = { ...(current as object), ...(value as object) };
        continue;
      }
      (this as unknown as Record<string, unknown>)[key] = value;
    }
  }

  async getShopProfile(): Promise<ShopProfile | null> {
    return this.shopProfile;
  }

  async saveShopProfile(
    profile: Omit<ShopProfile, "updatedAt"> & { updatedAt?: string },
  ): Promise<void> {
    this.shopProfile = { ...profile, updatedAt: profile.updatedAt ?? localIsoTimestamp(new Date()) };
  }

  async listCategories(): Promise<Category[]> {
    return [...this.categories.values()].sort((a, b) => a.name.localeCompare(b.name));
  }

  async upsertCategory(input: { id?: number; name: string }): Promise<number> {
    if (input.name.trim() === "") throw new Error("category name is required");
    if (input.id !== undefined) {
      const existing = this.categories.get(input.id);
      if (!existing) throw new Error(`no category with id ${input.id}`);
      existing.name = input.name;
      return input.id;
    }
    const byName = [...this.categories.values()].find((c) => c.name === input.name);
    if (byName) return byName.id;
    const id = this.nextIds.category++;
    this.categories.set(id, { id, name: input.name, marketplaceCategoryId: null });
    return id;
  }

  async setCategoryMarketplaceId(
    categoryId: number,
    marketplaceCategoryId: string | null,
  ): Promise<void> {
    const category = this.categories.get(categoryId);
    if (!category) throw new Error(`no category with id ${categoryId}`);
    category.marketplaceCategoryId = marketplaceCategoryId;
  }

  async recordPublish(
    outcomes: readonly PublishOutcome[],
    marketplaceCategoryIds: ReadonlyMap<number, string>,
  ): Promise<void> {
    for (const outcome of outcomes) {
      if (!outcome.draft) continue;
      const item = this.items.get(outcome.itemId);
      const { baseline, openingStockMilli } = outcome.draft;
      if (item?.publishState !== "queued" || outcome.remoteVariantId !== baseline.variantId ||
          externalIdOf(item.id, item.marketplaceExternalId) !== baseline.externalId ||
          !Number.isSafeInteger((item.stockMilli - openingStockMilli) / 1000)) {
        throw new Error("Draft stock identity changed");
      }
      this.validateStockState(baseline);
    }
    for (const [categoryId, marketplaceCategoryId] of marketplaceCategoryIds) {
      const category = this.categories.get(categoryId);
      if (category) category.marketplaceCategoryId = marketplaceCategoryId;
    }
    for (const outcome of outcomes) {
      const item = this.items.get(outcome.itemId);
      if (!item) continue;
      item.publishState = outcome.state;
      item.remoteProductId = outcome.remoteProductId;
      item.remoteVariantId = outcome.remoteVariantId;
      item.contentHash = outcome.contentHash;
      if (outcome.draft) {
        const { baseline, openingStockMilli } = outcome.draft;
        const pendingDelta = item.stockMilli - openingStockMilli;
        const remoteDelta = baseline.stockUnits * 1000 - openingStockMilli;
        if (remoteDelta) this.recordMovement(item.id, remoteDelta, "adjustment", "sync", baseline.externalId);
        this.stockStates.set(baseline.externalId, { ...baseline });
        this.appSettings.set("sync.stock_bootstrap_required", "true");
        this.appSettings.delete(`catalog.draft.${baseline.externalId}`);
        if (pendingDelta) {
          this.outbox.push({
            id: this.nextIds.outbox++,
            idempotencyKey: crypto.randomUUID(),
            externalId: baseline.externalId,
            deltaUnits: pendingDelta / 1000,
            reason: "adjustment",
            attempts: 0,
            nextAttemptAt: null,
            status: "pending",
          });
        }
      }
    }
  }

  async queueLocalItem(itemId: number): Promise<void> {
    if (this.appSettings.get("catalog.connected") !== "1" || !this.appSettings.get("catalog.seller")) {
      throw new Error("Sign in to MyTownCart before publishing an item.");
    }
    const item = this.items.get(itemId);
    if (item?.publishState === "queued" && item.isActive) return;
    if (!item?.isActive || item.publishState !== "local_only" || item.remoteProductId || item.remoteVariantId) {
      throw new Error("Only active local items can be published.");
    }
    if (item.variantGroup) throw new Error("Create grouped variants in MyTownCart.");
    if (item.unitKind !== "count" || item.stockMilli < 0 || item.stockMilli % 1000 !== 0 || item.pricePaise <= 0) {
      throw new Error("Use a per-piece item with a positive price and whole, nonnegative stock.");
    }
    item.marketplaceExternalId ??= `itm_${crypto.randomUUID()}`;
    item.publishState = "queued";
  }

  private categoryName(categoryId: number | null): string | null {
    return categoryId === null ? null : (this.categories.get(categoryId)?.name ?? null);
  }

  private matchesCatalogMode(item: Item): boolean {
    const mode = this.appSettings.get("catalog.connected");
    const connected = item.publishState === "queued" || item.remoteProductId !== null || item.remoteVariantId !== null;
    return mode === undefined || (mode === "1") === connected;
  }

  async listItems(filter?: ItemFilter): Promise<Item[]> {
    let rows = [...this.items.values()].filter((item) => this.appSettings.get("catalog.connected") === "1" || this.matchesCatalogMode(item));
    if (filter?.archivedOnly) {
      rows = rows.filter((i) => !i.isActive);
    } else if (filter?.activeOnly !== false) {
      rows = rows.filter((i) => i.isActive);
    }
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      rows = rows.filter(
        (i) =>
          i.name.toLowerCase().includes(q) ||
          i.barcode.toLowerCase().includes(q) ||
          (i.brand && i.brand.toLowerCase().includes(q)) ||
          (i.description && i.description.toLowerCase().includes(q)) ||
          (i.customAttributes &&
            Object.entries(i.customAttributes).some(
              ([k, v]) => k.toLowerCase().includes(q) || v.toLowerCase().includes(q),
            )),
      );
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getItem(id: number): Promise<Item | null> {
    return this.items.get(id) ?? null;
  }

  async findItemByBarcode(barcode: string): Promise<Item | null> {
    if (barcode === "") return null;
    const matches = [...this.items.values()].filter((item) => item.barcode === barcode && item.isActive);
    return matches.find((item) => this.matchesCatalogMode(item)) ??
      (this.appSettings.get("catalog.connected") === "1" ? matches[0] : undefined) ?? null;
  }

  private insertOrUpdateItem(input: ItemInput): number {
    if (input.name.trim() === "") throw new Error("item name is required");
    if (input.pricePaise < 0 || input.mrpPaise < 0) throw new Error("price/mrp must be >= 0");
    const now = localIsoTimestamp(new Date());
    if (input.id !== undefined) {
      const existing = this.items.get(input.id);
      if (!existing) throw new Error(`no item with id ${input.id}`);
      Object.assign(existing, {
        name: input.name,
        barcode: input.barcode,
        categoryId: input.categoryId,
        categoryName: this.categoryName(input.categoryId),
        unitKind: input.unitKind,
        unitLabel: input.unitLabel !== undefined ? input.unitLabel.trim() : (existing.unitLabel ?? ""),
        pricePaise: input.pricePaise,
        mrpPaise: input.mrpPaise,
        taxRateBp: input.taxRateBp,
        isActive: input.isActive,
        hsnCode: input.hsnCode ?? existing.hsnCode ?? "",
        costPricePaise: input.costPricePaise ?? existing.costPricePaise ?? 0,
        description: input.description !== undefined ? input.description : (existing.description ?? ""),
        brand: input.brand !== undefined ? input.brand : (existing.brand ?? ""),
        customAttributes:
          input.customAttributes !== undefined ? { ...input.customAttributes } : (existing.customAttributes ?? {}),
        catalogEntryId: input.catalogEntryId ?? existing.catalogEntryId ?? null,
        variantGroup: input.variantGroup ?? existing.variantGroup ?? "",
        variantOptions: input.variantOptions ? { ...input.variantOptions } : (existing.variantOptions ?? {}),
        updatedAt: now,
      });
      return input.id;
    }
    const link = input.marketplaceLink;
    if (link) {
      this.validateStockState(link.baseline);
      if (link.baseline.stockUnits * 1000 !== input.openingStockMilli) throw new Error("Marketplace opening stock differs from its baseline");
      const existing = [...this.items.values()].find((item) =>
        externalIdOf(item.id, item.marketplaceExternalId) === link.baseline.externalId
        && item.remoteProductId === link.productId && item.remoteVariantId === link.baseline.variantId);
      if (existing) return existing.id;
      if ([...this.items.values()].some((item) => item.marketplaceExternalId === link.baseline.externalId)) {
        throw new Error("Marketplace listing identity changed");
      }
      if (this.useUniqueMarketplaceIds) {
        // Older hosted rows did not store an ID until they were linked. If
        // one of those rows would claim this remote ID, give it its own ID.
        const unlinked = [...this.items.values()].find((item) => !item.marketplaceExternalId
          && item.remoteProductId === null && item.contentHash === null
          && externalIdOf(item.id) === link.baseline.externalId);
        if (unlinked) unlinked.marketplaceExternalId = `itm_${crypto.randomUUID()}`;
      }
    }
    // Same rule as the Rust shell: a known barcode re-import updates the item.
    if (!link && input.barcode !== "") {
      const existing = [...this.items.values()].find((i) => i.barcode === input.barcode && this.matchesCatalogMode(i));
      if (existing) {
        return this.insertOrUpdateItem({ ...input, id: existing.id, openingStockMilli: 0 });
      }
    }
    const id = this.nextIds.item++;
    this.items.set(id, {
      id,
      name: input.name,
      barcode: input.barcode,
      categoryId: input.categoryId,
      categoryName: this.categoryName(input.categoryId),
      unitKind: input.unitKind,
      unitLabel: input.unitLabel?.trim() ?? "",
      pricePaise: input.pricePaise,
      mrpPaise: input.mrpPaise,
      taxRateBp: input.taxRateBp,
      stockMilli: 0,
      isActive: input.isActive,
      photoPath: "",
      // Publishing is always explicit: a new item stays local until queueLocalItem.
      publishState: link ? (link.visible ? "live" : "hidden") : "local_only",
      marketplaceExternalId: link?.baseline.externalId ?? (this.useUniqueMarketplaceIds ? `itm_${crypto.randomUUID()}` : null),
      remoteProductId: link?.productId ?? null,
      remoteVariantId: link?.baseline.variantId ?? null,
      contentHash: null,
      photoFile: "",
      imageHash: null,
      imageUploadedAt: null,
      remoteHash: null,
      hsnCode: input.hsnCode ?? "",
      costPricePaise: input.costPricePaise ?? 0,
      description: input.description ?? "",
      brand: input.brand ?? "",
      customAttributes: input.customAttributes ? { ...input.customAttributes } : {},
      catalogEntryId: input.catalogEntryId ?? null,
      variantGroup: input.variantGroup ?? "",
      variantOptions: input.variantOptions ? { ...input.variantOptions } : {},
      updatedAt: now,
    });
    if (link) {
      this.stockStates.set(link.baseline.externalId, { ...link.baseline });
      this.appSettings.set("sync.stock_bootstrap_required", "true");
    }
    if (input.openingStockMilli !== 0) {
      this.recordMovement(id, input.openingStockMilli, "opening", null, null);
    }
    return id;
  }

  async assignIdsToUnpublishedItems(): Promise<void> {
    for (const item of this.items.values()) {
      if (!item.marketplaceExternalId && item.remoteProductId === null &&
          item.remoteVariantId === null && item.contentHash === null) {
        item.marketplaceExternalId = `itm_${crypto.randomUUID()}`;
      }
    }
  }

  async upsertItem(input: ItemInput): Promise<number> {
    return this.insertOrUpdateItem(input);
  }

  async setItemActive(id: number, isActive: boolean): Promise<void> {
    const item = this.items.get(id);
    if (!item) throw new Error(`no item with id ${id}`);
    item.isActive = isActive;
    item.updatedAt = localIsoTimestamp(new Date());
  }

  async importItems(items: ItemInput[]): Promise<ImportRowOutcome[]> {
    return items.map((input, index) => {
      try {
        return { index, ok: true, id: this.insertOrUpdateItem(input) };
      } catch (e) {
        return { index, ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    });
  }

  async listCustomers(search?: string): Promise<Customer[]> {
    let rows = [...this.customers.values()];
    if (search) {
      const q = search.toLowerCase();
      rows = rows.filter((c) => c.name.toLowerCase().includes(q) || c.phone.includes(search));
    }
    return rows.sort((a, b) => a.name.localeCompare(b.name));
  }

  async upsertCustomer(input: CustomerInput): Promise<number> {
    if (input.name.trim() === "") throw new Error("customer name is required");
    const now = localIsoTimestamp(new Date());
    if (input.id !== undefined) {
      const existing = this.customers.get(input.id);
      if (!existing) throw new Error(`no customer with id ${input.id}`);
      existing.name = input.name;
      existing.phone = input.phone;
      existing.gstin = input.gstin ?? existing.gstin ?? "";
      existing.address = input.address ?? existing.address ?? "";
      existing.updatedAt = now;
      return input.id;
    }
    const id = this.nextIds.customer++;
    this.customers.set(id, {
      id,
      name: input.name,
      phone: input.phone,
      gstin: input.gstin ?? "",
      address: input.address ?? "",
      loyaltyPoints: 0,
      createdAt: now,
      updatedAt: now,
    });
    return id;
  }

  async deleteCustomer(id: number): Promise<boolean> {
    // Check if customer has bills
    const hasBills = [...this.bills.values()].some((b) => b.customerId === id);
    if (hasBills) {
      throw new Error("cannot delete customer with existing bills");
    }
    const hasPayments = this.customerPayments.some((p) => p.customerId === id);
    if (hasPayments) {
      throw new Error("cannot delete customer with existing payment records");
    }
    return this.customers.delete(id);
  }

  async recordCustomerPayment(input: CustomerPaymentInput): Promise<number> {
    if (input.amountPaise <= 0) throw new Error("payment amount must be positive");
    const customer = this.customers.get(input.customerId);
    if (!customer) throw new Error(`no customer with id ${input.customerId}`);
    const owed = (await this.getCustomerLedger(input.customerId)).outstandingBalancePaise;
    if (input.amountPaise > owed) throw new Error("payment is more than the customer owes");
    const id = this.nextIds.customerPayment++;
    const payment: CustomerPayment = {
      id,
      customerId: input.customerId,
      amountPaise: input.amountPaise,
      mode: input.mode,
      notes: input.notes ?? "",
      createdAt: input.createdAt ?? localIsoTimestamp(new Date()),
    };
    this.customerPayments.push(payment);
    return id;
  }

  async listCustomerPayments(customerId: number): Promise<CustomerPayment[]> {
    return this.customerPayments
      .filter((p) => p.customerId === customerId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
  }

  async getCustomerLedger(customerId: number): Promise<CustomerLedgerSummary> {
    const customer = this.customers.get(customerId);
    if (!customer) throw new Error(`no customer with id ${customerId}`);
    const bills: LedgerBill[] = [...this.bills.values()]
      .filter((b) => b.customerId === customerId && b.status === "active")
      .map((b) => ({
        id: b.id,
        number: b.number,
        createdAt: b.createdAt,
        creditPaise: b.payments.filter((p) => p.mode === "credit").reduce((s, p) => s + p.amountPaise, 0),
      }));
    const billIds = new Set(bills.map((b) => b.id));
    const notes = [...this.creditNotes.values()].filter((n) => billIds.has(n.billId));
    return buildCustomerLedger(customer, bills, await this.listCustomerPayments(customerId), notes);
  }

  async getCustomerOutstandingBalances(): Promise<Record<number, number>> {
    const creditBills = [...this.bills.values()]
      .filter((b) => b.status === "active" && b.customerId !== null)
      .map((b) => ({
        id: b.id,
        customerId: b.customerId!,
        creditPaise: b.payments.filter((p) => p.mode === "credit").reduce((s, p) => s + p.amountPaise, 0),
      }))
      .filter((b) => b.creditPaise > 0);
    return computeCustomerBalances(creditBills, this.customerPayments, [...this.creditNotes.values()]);
  }

  private recordMovement(
    itemId: number,
    deltaMilli: number,
    reason: StockMovementRecord["reason"],
    refType: StockMovementRecord["refType"],
    refId: string | null,
  ): number {
    const item = this.items.get(itemId);
    if (!item) throw new Error(`no item with id ${itemId}`);
    const id = this.nextIds.movement++;
    this.movements.push({
      id,
      itemId,
      deltaMilli,
      reason,
      refType,
      refId,
      createdAt: localIsoTimestamp(new Date()),
    });
    item.stockMilli += deltaMilli;
    // Mirrors the Tauri repo: only published items with real sales/adjustments
    // are pushed, and each movement's key is stable for idempotent retries.
    const remoteReason =
      reason === "sale" ? "sale" : reason === "void" ? "order_cancel" :
        reason === "adjustment" || reason === "return" || reason === "purchase" ? "adjustment" : null;
    if (
      item.remoteProductId !== null &&
      refType !== "sync" &&
      deltaMilli !== 0 &&
      deltaMilli % 1000 === 0 &&
      remoteReason !== null
    ) {
      const key = reason === "adjustment" || reason === "purchase"
        ? `adj:${id}`
        : `bill:${refId ?? "-"}:${id}`;
      this.outbox.push({
        id: this.nextIds.outbox++,
        idempotencyKey: key,
        externalId: externalIdOf(itemId, item.marketplaceExternalId),
        deltaUnits: deltaMilli / 1000,
        reason: remoteReason,
        attempts: 0,
        nextAttemptAt: null,
        status: "pending",
      });
    }
    return id;
  }

  async createBill(bill: NewBillPayload): Promise<CreatedBill> {
    if (bill.lines.length === 0) throw new Error("a bill needs at least one line");
    if (bill.payments.length === 0) throw new Error("a bill needs at least one payment");
    const earned = bill.loyaltyEarned ?? 0;
    const redeemed = bill.loyaltyRedeemed ?? 0;
    if (earned < 0 || redeemed < 0) throw new Error("loyalty points must not be negative");
    const loyaltyCustomer =
      bill.customerId !== null && (earned > 0 || redeemed > 0) ? this.customers.get(bill.customerId) : undefined;
    if (loyaltyCustomer && redeemed > (loyaltyCustomer.loyaltyPoints ?? 0)) {
      throw new Error("cannot redeem more loyalty points than the customer has");
    }
    const key = `${bill.fy}${bill.prefix}`;
    const seq = this.invoiceCounters.get(key) ?? 1;
    this.invoiceCounters.set(key, seq + 1);
    const number = formatInvoiceNumber(bill.prefix, seq, bill.suffix ?? "");
    const id = this.nextIds.bill++;
    const lines: BillLineRow[] = bill.lines.map((l, i) => ({
      id: this.nextIds.line++,
      billId: id,
      lineNo: i + 1,
      itemId: l.itemId,
      nameSnapshot: l.nameSnapshot,
      qtyMilli: l.qtyMilli,
      unitPricePaise: l.unitPricePaise,
      taxRateBp: l.taxRateBp,
      taxPaise: l.taxPaise,
      totalPaise: l.totalPaise,
      discountPaise: l.discountPaise ?? 0,
      hsnCode: l.hsnCode ?? "",
    }));
    // Record what the shop kept: change handed back comes off the cash rows.
    const paid = bill.payments.reduce((s, p) => s + p.amountPaise, 0);
    if (paid < bill.totalPaise) throw new Error("payments do not cover the bill total");
    let change = paid - bill.totalPaise;
    const kept = bill.payments.map((p) => ({ ...p }));
    for (let i = kept.length - 1; i >= 0 && change > 0; i -= 1) {
      if (kept[i]!.mode !== "cash") continue;
      const take = Math.min(change, kept[i]!.amountPaise);
      kept[i]!.amountPaise -= take;
      change -= take;
    }
    if (change > 0) throw new Error("change cannot be more than the cash received");
    const payments: PaymentRow[] = kept.filter((p) => p.amountPaise > 0).map((p) => ({
      id: this.nextIds.payment++,
      billId: id,
      mode: p.mode,
      amountPaise: p.amountPaise,
    }));
    this.bills.set(id, {
      id,
      number,
      fy: bill.fy,
      status: "active",
      customerId: bill.customerId,
      customerName:
        bill.customerId === null ? null : (this.customers.get(bill.customerId)?.name ?? null),
      subtotalPaise: bill.subtotalPaise,
      taxPaise: bill.taxPaise,
      totalPaise: bill.totalPaise,
      discountPaise: bill.discountPaise ?? 0,
      roundOffPaise: bill.roundOffPaise ?? 0,
      notes: bill.notes ?? "",
      snapshotJson: bill.snapshotJson ?? "",
      createdAt: bill.createdAt,
      voidedAt: null,
      voidReason: null,
      lines,
      payments,
    });
    for (const l of bill.lines) {
      this.recordMovement(l.itemId, -l.qtyMilli, "sale", "bill", String(id));
    }
    if (loyaltyCustomer && bill.customerId !== null) {
      if (earned > 0) await this.updateCustomerLoyalty(bill.customerId, earned, id, `Earned on ${number}`);
      if (redeemed > 0) await this.updateCustomerLoyalty(bill.customerId, -redeemed, id, `Redeemed on ${number}`);
    }
    return { billId: id, number, seq };
  }

  async voidBill(billId: number, reason: string): Promise<void> {
    if (reason.trim() === "") throw new Error("a void reason is required");
    const bill = this.bills.get(billId);
    if (!bill) throw new Error(`no bill with id ${billId}`);
    if (bill.status !== "active") throw new Error(`bill ${billId} is already void`);
    if ([...this.creditNotes.values()].some((n) => n.billId === billId)) {
      throw new Error(`bill ${billId} has credit notes and cannot be voided`);
    }
    bill.status = "void";
    bill.voidedAt = localIsoTimestamp(new Date());
    bill.voidReason = reason;
    for (const l of bill.lines) {
      if (l.itemId !== null) {
        this.recordMovement(l.itemId, l.qtyMilli, "void", "bill", String(billId));
      }
    }
    const net = new Map<number, number>();
    for (const t of this.loyaltyTransactions) {
      if (t.billId === billId) net.set(t.customerId, (net.get(t.customerId) ?? 0) + t.pointsDelta);
    }
    for (const [customerId, points] of net) {
      if (points !== 0) await this.updateCustomerLoyalty(customerId, -points, billId, "Reversed: bill voided");
    }
  }

  async listBills(filter?: BillFilter): Promise<BillSummary[]> {
    let rows = [...this.bills.values()];
    if (filter?.search) {
      const q = filter.search.toLowerCase();
      rows = rows.filter(
        (b) => b.number.toLowerCase().includes(q) || (b.customerName ?? "").toLowerCase().includes(q),
      );
    }
    if (filter?.from) rows = rows.filter((b) => b.createdAt >= filter.from!);
    if (filter?.to) rows = rows.filter((b) => b.createdAt <= filter.to!);
    return rows
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id - a.id)
      .map(({ lines: _l, payments, ...summary }) => ({
        ...summary,
        creditPaise: payments.filter((p) => p.mode === "credit").reduce((s, p) => s + p.amountPaise, 0),
      }));
  }

  async getBill(id: number): Promise<BillDetail | null> {
    return this.bills.get(id) ?? null;
  }

  async getBillsReportData(filter?: BillFilter): Promise<ReportBill[]> {
    let rows = [...this.bills.values()];
    if (filter?.from) rows = rows.filter((b) => b.createdAt >= filter.from!);
    if (filter?.to) rows = rows.filter((b) => b.createdAt <= filter.to!);
    rows.sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id - b.id);
    return rows.map((b) => ({
      id: b.id,
      number: b.number,
      status: b.status,
      createdAt: b.createdAt,
      subtotalPaise: b.subtotalPaise,
      taxPaise: b.taxPaise,
      totalPaise: b.totalPaise,
      customerId: b.customerId,
      snapshotJson: b.snapshotJson,
      lines: b.lines.map((l) => ({
        itemId: l.itemId,
        hsnCode: l.hsnCode,
        nameSnapshot: l.nameSnapshot,
        qtyMilli: l.qtyMilli,
        totalPaise: l.totalPaise,
        taxPaise: l.taxPaise,
      })),
      payments: b.payments.map((p) => ({
        mode: p.mode,
        amountPaise: p.amountPaise,
      })),
    }));
  }

  async adjustStock(
    itemId: number,
    deltaMilli: number,
    reason: "adjustment" | "purchase" | "import",
  ): Promise<number> {
    if (deltaMilli === 0) throw new Error("an adjustment must change the stock");
    return this.recordMovement(itemId, deltaMilli, reason, "adjustment", null);
  }

  async listMovements(itemId?: number): Promise<StockMovementRecord[]> {
    let rows = [...this.movements];
    if (itemId !== undefined) rows = rows.filter((m) => m.itemId === itemId);
    return rows.sort((a, b) => b.id - a.id).slice(0, 500);
  }

  // --- B2 images -----------------------------------------------------------

  async setItemPhoto(itemId: number, bytes: Uint8Array, imageHash: string): Promise<void> {
    const item = this.items.get(itemId);
    if (!item) throw new Error(`no item with id ${itemId}`);
    const kind =
      bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpg" : bytes[1] === 0x50 ? "png" : "webp";
    this.photos.set(itemId, { bytes: new Uint8Array(bytes), imageHash });
    item.photoFile = `${itemId}.${kind}`;
    item.photoPath = item.photoFile;
    item.imageHash = imageHash;
    item.imageUploadedAt = null;
    item.updatedAt = localIsoTimestamp(new Date());
  }

  async clearItemPhoto(itemId: number): Promise<void> {
    const item = this.items.get(itemId);
    if (!item) throw new Error(`no item with id ${itemId}`);
    this.photos.delete(itemId);
    item.photoFile = "";
    item.photoPath = item.photoFile;
    item.imageHash = null;
    item.imageUploadedAt = null;
    item.updatedAt = localIsoTimestamp(new Date());
  }

  async readItemPhoto(itemId: number): Promise<{ bytes: Uint8Array; imageHash: string | null } | null> {
    const photo = this.photos.get(itemId);
    if (!photo) return null;
    return { bytes: new Uint8Array(photo.bytes), imageHash: photo.imageHash };
  }

  async listItemImages(itemId: number): Promise<ItemImage[]> {
    return [...this.itemImages.values()]
      .filter((img) => img.itemId === itemId)
      .sort((a, b) => (b.isMain ? 1 : 0) - (a.isMain ? 1 : 0) || a.position - b.position || a.id - b.id);
  }

  async addItemImage(
    itemId: number,
    bytes: Uint8Array,
    imageHash: string,
    isMain = false,
  ): Promise<ItemImage> {
    const item = this.items.get(itemId);
    if (!item) throw new Error(`no item with id ${itemId}`);
    const existing = await this.listItemImages(itemId);
    const makeMain = isMain || existing.length === 0;

    const kind =
      bytes[0] === 0xff && bytes[1] === 0xd8 ? "jpg" : bytes[1] === 0x50 ? "png" : "webp";
    const id = this.nextIds.itemImage++;
    const fileName = `${itemId}_${id}.${kind}`;
    const now = localIsoTimestamp(new Date());

    if (makeMain) {
      for (const img of existing) {
        if (img.isMain) img.isMain = false;
      }
      item.photoFile = fileName;
      item.photoPath = item.photoFile;
      item.imageHash = imageHash;
      item.imageUploadedAt = null;
      item.updatedAt = now;
      this.photos.set(itemId, { bytes: new Uint8Array(bytes), imageHash });
    }

    const itemImage: ItemImage = {
      id,
      itemId,
      fileName,
      imageHash,
      isMain: makeMain,
      position: existing.length,
      remoteImageId: null,
      imageUploadedAt: null,
      createdAt: now,
    };

    this.itemImages.set(id, itemImage);
    this.imageBytes.set(id, new Uint8Array(bytes));
    return itemImage;
  }

  async deleteItemImage(imageId: number): Promise<void> {
    const img = this.itemImages.get(imageId);
    if (!img) return;
    this.itemImages.delete(imageId);
    this.imageBytes.delete(imageId);

    if (img.isMain) {
      const remaining = await this.listItemImages(img.itemId);
      const item = this.items.get(img.itemId);
      const now = localIsoTimestamp(new Date());
      if (remaining.length > 0 && remaining[0]) {
        const nextMain = remaining[0];
        nextMain.isMain = true;
        if (item) {
          item.photoFile = nextMain.fileName;
          item.photoPath = item.photoFile;
          item.imageHash = nextMain.imageHash;
          item.imageUploadedAt = nextMain.imageUploadedAt;
          item.updatedAt = now;
        }
        const bytes = this.imageBytes.get(nextMain.id);
        if (bytes) {
          this.photos.set(img.itemId, { bytes: new Uint8Array(bytes), imageHash: nextMain.imageHash });
        }
      } else if (item) {
        item.photoFile = "";
        item.photoPath = item.photoFile;
        item.imageHash = null;
        item.imageUploadedAt = null;
        item.updatedAt = now;
        this.photos.delete(img.itemId);
      }
    }
  }

  async setItemImageMain(imageId: number): Promise<void> {
    const img = this.itemImages.get(imageId);
    if (!img) throw new Error(`no image with id ${imageId}`);
    const existing = await this.listItemImages(img.itemId);
    for (const other of existing) {
      other.isMain = other.id === imageId;
    }
    const item = this.items.get(img.itemId);
    const now = localIsoTimestamp(new Date());
    if (item) {
      item.photoFile = img.fileName;
      item.photoPath = item.photoFile;
      item.imageHash = img.imageHash;
      item.imageUploadedAt = img.imageUploadedAt;
      item.updatedAt = now;
    }
    const bytes = this.imageBytes.get(imageId);
    if (bytes) {
      this.photos.set(img.itemId, { bytes: new Uint8Array(bytes), imageHash: img.imageHash });
    }
  }

  async readItemImage(imageId: number): Promise<{ bytes: Uint8Array; imageHash: string } | null> {
    const img = this.itemImages.get(imageId);
    const bytes = this.imageBytes.get(imageId);
    if (!img || !bytes) return null;
    return { bytes: new Uint8Array(bytes), imageHash: img.imageHash };
  }

  async recordImageUploads(
    uploads: readonly { itemId: number; imageHash: string; uploadedAt: string }[],
  ): Promise<void> {
    for (const upload of uploads) {
      const item = this.items.get(upload.itemId);
      // Hash mismatch: the photo was replaced while the upload was in flight.
      if (item && item.imageHash === upload.imageHash) item.imageUploadedAt = upload.uploadedAt;
      for (const img of this.itemImages.values()) {
        if (img.itemId === upload.itemId && img.imageHash === upload.imageHash) {
          img.imageUploadedAt = upload.uploadedAt;
        }
      }
    }
  }

  // --- B1 held bills -------------------------------------------------------

  async listHeldBills(): Promise<HeldBill[]> {
    return [...this.held.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async saveHeldBill(bill: HeldBillInput): Promise<number> {
    if (bill.lines.length === 0) throw new Error("a held bill needs at least one line");
    if (bill.lines.some((l) => l.qtyMilli <= 0)) throw new Error("held line quantities must be positive");
    const lines = bill.lines.map((l) => ({ itemId: l.itemId, qtyMilli: l.qtyMilli }));
    if (bill.id !== undefined) {
      const existing = this.held.get(bill.id);
      if (!existing) throw new Error(`no held bill with id ${bill.id}`);
      Object.assign(existing, { label: bill.label, customerId: bill.customerId, lines });
      return bill.id;
    }
    const id = this.nextIds.held++;
    this.held.set(id, {
      id,
      label: bill.label,
      customerId: bill.customerId,
      lines,
      createdAt: localIsoTimestamp(new Date()),
    });
    return id;
  }

  async takeHeldBill(id: number): Promise<void> {
    if (!this.held.delete(id)) throw new Error(`no held bill with id ${id}`);
  }

  // --- B5 sync -------------------------------------------------------------

  async claimStockDelivery(now: string, claimUntil: string): Promise<import("./types").StockDeliveryClaim | null> {
    if (!Number.isFinite(Date.parse(now)) || !Number.isFinite(Date.parse(claimUntil)) || claimUntil <= now) throw new Error("invalid claim expiry");
    for (const source of this.outbox) {
      if (source.status !== "pending") continue;
      if (this.unresolvedStock(source.externalId)) continue;
      if (this.outbox.some((r) => r.id < source.id && r.externalId === source.externalId && r.status !== "done")) continue;
      if (source.nextAttemptAt && source.nextAttemptAt > now) continue;
      let delivery = [...this.deliveries.values()].find((d) => d.sourceId === source.id);
      if (delivery && (delivery.status !== "pending" || (delivery.claimUntil && delivery.claimUntil > now) || (delivery.nextAttemptAt && delivery.nextAttemptAt > now))) continue;
      if (!delivery) {
        const state = this.stockStates.get(source.externalId);
        const key = crypto.randomUUID();
        delivery = { id: source.id, sourceId: source.id, externalId: source.externalId, payloadJson: JSON.stringify({ externalId: source.externalId, deltaUnits: source.deltaUnits, reason: source.reason, idempotencyKey: key, createdAt: now, ...(state ? { epoch: state.epoch, variantId: state.variantId, generation: state.generation } : {}) }), idempotencyKey: key, claimToken: "", attempts: 0, status: "pending", claimUntil: null, nextAttemptAt: null };
        this.deliveries.set(delivery.id, delivery);
      }
      delivery.claimToken = crypto.randomUUID(); delivery.claimUntil = claimUntil;
      return { id: delivery.id, payloadJson: delivery.payloadJson, idempotencyKey: delivery.idempotencyKey, claimToken: delivery.claimToken, attempts: delivery.attempts };
    }
    return null;
  }
  async settleStockDelivery(id: number, claimToken: string, outcome: "done" | "retry" | "quarantined", nextAttemptAt?: string, detail?: string): Promise<void> {
    const delivery = this.deliveries.get(id);
    if (!delivery || delivery.status !== "pending" || delivery.claimToken !== claimToken) throw new Error("stale or missing stock delivery claim");
    if (!["done", "retry", "quarantined"].includes(outcome) || (outcome === "retry" && !nextAttemptAt)) throw new Error("invalid stock delivery outcome");
    const source = this.outbox.find((r) => r.id === delivery.sourceId);
    if (!source || source.status !== "pending") throw new Error("stock delivery source is not pending");
    delivery.attempts++; delivery.claimToken = ""; delivery.claimUntil = null;
    if (outcome === "retry") { delivery.nextAttemptAt = nextAttemptAt!; return; }
    delivery.status = outcome; delivery.nextAttemptAt = null;
    source.status = outcome; source.attempts++; source.nextAttemptAt = null;
    if (outcome === "quarantined") source.quarantineReason = detail ?? "Unknown or permanent stock outcome";
  }
  private validateStockState(state: import("./types").StockProtocolState): void {
    if (!state.externalId || !state.variantId || !state.epoch || ![state.sequence,state.revision,state.generation,state.stockUnits].every((n) => Number.isSafeInteger(n) && n >= 0) || !Number.isSafeInteger(state.stockUnits * 1000)) throw new Error("invalid stock protocol state");
  }
  async saveStockProtocolStates(states: readonly import("./types").StockProtocolState[]): Promise<void> {
    for (const state of states) {
      this.validateStockState(state);
      const prior = this.stockStates.get(state.externalId);
      if (!prior || Object.keys(state).some((k) => state[k as keyof typeof state] !== prior[k as keyof typeof prior])) throw new Error("stock baseline changes require explicit reconciliation");
      if (this.unresolvedStock(state.externalId)) throw new Error("stock reconciliation pending");
    }
    for (const state of states) this.stockStates.set(state.externalId, { ...state });
  }
  async listStockProtocolStates(): Promise<import("./types").StockProtocolState[]> { return [...this.stockStates.values()].map((s) => ({ ...s })); }
  async activateStockEpoch(epoch: string): Promise<void> {
    if (!epoch || this.unresolvedStock()) throw new Error("recover pending stock reconciliation before activation");
    for (const item of this.items.values()) {
      if (!item.remoteProductId) continue;
      const state = this.stockStates.get(item.remoteProductId) ?? this.stockStates.get(externalIdOf(item.id, item.marketplaceExternalId));
      if (state?.epoch !== epoch) throw new Error("all linked items require a reconciled stock baseline");
    }
    if (this.appSettings.get("sync.stock_epoch") !== epoch) { this.cursors.set("stock", "0"); this.appSettings.set("sync.stock_epoch", epoch); }
    this.appSettings.delete("sync.stock_bootstrap_required");
  }
  async beginStockReconciliation(input: import("./types").StockReconciliationInput): Promise<import("./types").StockReconciliationIntent> {
    this.validateStockState(input);
    const prior = this.stockIntents.get(input.operationId);
    if (prior) {
      const request = this.stockRequests.get(input.operationId)!;
      if (Object.keys(input).some((k) => input[k as keyof typeof input] !== request[k as keyof typeof request]) || Object.keys(input).length !== Object.keys(request).length) throw new Error("reconciliation operation key reused with changed payload");
      return structuredClone(prior);
    }
    if (!input.operationId || !["local", "remote"].includes(input.choice)) throw new Error("invalid reconciliation input");
    if ([...this.stockIntents.values()].some((i) => i.externalId === input.externalId && (i.status === "pending" || i.status === "needs_review"))) throw new Error("stock reconciliation pending");
    const item = this.items.get(input.itemId);
    if (!item || ((item.marketplaceExternalId || item.remoteProductId !== input.externalId) && externalIdOf(item.id, item.marketplaceExternalId) !== input.externalId)) throw new Error("stock identity changed");
    if (item.stockMilli !== input.expectedLocalStockMilli || (input.choice === "local" && input.stockUnits * 1000 !== item.stockMilli)) throw new Error("local stock changed; refresh reconciliation");
    const intent: import("./types").StockReconciliationIntent = { ...input, capturedStockMilli: item.stockMilli, sourceBoundary: Math.max(0, ...this.outbox.map((r) => r.id)), status: "pending" };
    this.stockIntents.set(input.operationId, intent);
    this.stockRequests.set(input.operationId, { ...input });
    return structuredClone(intent);
  }
  async beginStockRecovery(input: import("./types").StockRecoveryInput): Promise<import("./types").StockReconciliationIntent> {
    this.validateStockState(input);
    if (!input.operationId || !input.reason.trim() || input.choice !== "remote" || input.stockUnits !== 0) throw new Error("recovery requires an explicit reason and zero target");
    const { parentOperationId, reason, ...request } = input;
    const existing = this.stockIntents.get(input.operationId);
    if (existing) {
      const original = this.stockRequests.get(input.operationId)!;
      if (existing.parentOperationId !== parentOperationId || existing.reason !== reason || Object.keys(original).length !== Object.keys(request).length || Object.keys(request).some((k) => request[k as keyof typeof request] !== original[k as keyof typeof original])) throw new Error("reconciliation operation key reused with changed payload");
      return structuredClone(existing);
    }
    const parent = this.stockIntents.get(parentOperationId);
    if (!parent || parent.status !== "needs_review" || !parent.result || [...this.stockIntents.values()].some((i) => i.parentOperationId === parentOperationId && i.status !== "conflict")) throw new Error("review parent is not the active leaf");
    const committed = parent.result;
    if (parent.itemId !== input.itemId || parent.externalId !== input.externalId || committed.variantId !== input.variantId || committed.epoch !== input.epoch || input.generation < committed.generation || input.revision < committed.revision || input.sequence < committed.sequence) throw new Error("recovery parent or fresh remote fence mismatch");
    const item = this.items.get(input.itemId);
    if (!item || ((item.marketplaceExternalId || item.remoteProductId !== input.externalId) && externalIdOf(item.id, item.marketplaceExternalId) !== input.externalId) || item.stockMilli !== input.expectedLocalStockMilli) throw new Error("local stock changed; refresh recovery");
    const parentTarget = committed.stockUnits * 1000 + item.stockMilli - parent.capturedStockMilli;
    if (!Number.isSafeInteger(parentTarget)) throw new Error("stock rebase overflow");
    const intent: import("./types").StockReconciliationIntent = { ...request, parentOperationId, reason, actor: null, createdAt: new Date().toISOString(), approvedShortageMilli: Math.max(0, -parentTarget), capturedStockMilli: item.stockMilli, sourceBoundary: Math.max(0, ...this.outbox.map((r) => r.id)), status: "pending" };
    this.stockRequests.set(input.operationId, { ...request }); this.stockIntents.set(input.operationId, intent);
    return structuredClone(intent);
  }
  async listStockReconciliations(): Promise<import("./types").StockReconciliationIntent[]> { return structuredClone([...this.stockIntents.values()]); }
  async rejectStockReconciliation(operationId: string, detail: string): Promise<void> {
    const intent = this.stockIntents.get(operationId);
    if (!intent || intent.status !== "pending") throw new Error("reconciliation is not pending");
    intent.status = "conflict"; intent.detail = detail;
  }
  async settleStockReconciliation(operationId: string, result: import("./types").StockProtocolState): Promise<import("./types").StockReconciliationIntent> {
    this.validateStockState(result);
    const intent = this.stockIntents.get(operationId);
    if (!intent) throw new Error("missing reconciliation intent");
    const prior = this.stockResults.get(operationId);
    if (prior) {
      if (Object.keys(result).some((k) => result[k as keyof typeof result] !== prior[k as keyof typeof prior])) throw new Error("reconciliation result changed");
      return structuredClone(intent);
    }
    if (intent.status !== "pending") throw new Error("reconciliation is not pending");
    const item = this.items.get(intent.itemId);
    if (!item || ((item.marketplaceExternalId || item.remoteProductId !== result.externalId) && externalIdOf(item.id, item.marketplaceExternalId) !== result.externalId)) throw new Error("stock identity changed");
    if (result.externalId !== intent.externalId || result.variantId !== intent.variantId || result.epoch !== intent.epoch || result.sequence < intent.sequence || result.generation !== intent.generation + 1 || result.revision <= intent.revision || result.stockUnits !== intent.stockUnits) throw new Error("reconciliation result identity or fence mismatch");
    const target = result.stockUnits * 1000 + item.stockMilli - intent.capturedStockMilli;
    if (!Number.isSafeInteger(target)) throw new Error("stock rebase overflow");
    intent.result = { ...result }; this.stockResults.set(operationId, { ...result });
    if (target < 0) {
      intent.status = "needs_review"; intent.detail = "Committed remote baseline cannot cover later local sales; explicit linked recovery required";
      intent.review = { currentStockMilli: item.stockMilli, subsequentDeltaMilli: item.stockMilli - intent.capturedStockMilli, shortageMilli: -target };
      return structuredClone(intent);
    }
    const delta = target - item.stockMilli;
    const shortage = intent.approvedShortageMilli ?? 0;
    if (delta - shortage) this.recordMovement(item.id, delta - shortage, "adjustment", "sync", operationId);
    if (shortage) this.recordMovement(item.id, shortage, "adjustment", "sync", `${operationId}:shortage`);
    for (const source of this.outbox) if (source.id <= intent.sourceBoundary && source.externalId === result.externalId && source.status !== "done") { source.status = "done"; source.nextAttemptAt = null; source.quarantineReason = null; }
    for (const delivery of this.deliveries.values()) if (delivery.sourceId <= intent.sourceBoundary && delivery.externalId === result.externalId) { delivery.status = "done"; delivery.claimToken = ""; delivery.claimUntil = null; delivery.nextAttemptAt = null; }
    this.stockStates.set(result.externalId, { ...result }); intent.status = "done";
    let parentId = intent.parentOperationId;
    while (parentId) { const parent = this.stockIntents.get(parentId)!; parent.status = "done"; parentId = parent.parentOperationId; }
    return structuredClone(intent);
  }
  async listOutbox(status?: "pending" | "done" | "quarantined"): Promise<OutboxRow[]> {
    return this.outbox
      .filter((r) => status === undefined || r.status === status)
      .map((r) => ({ ...r }));
  }

  async recordOutboxResults(
    results: readonly { idempotencyKey: string; outcome: "done" | "retry"; nextAttemptAt?: string }[],
  ): Promise<void> {
    // Stage the entire batch so a bad result cannot partially acknowledge it.
    const staged = this.outbox.map((row) => ({ ...row }));
    for (const result of results) {
      const row = staged.find((r) => r.idempotencyKey === result.idempotencyKey);
      if (!row) throw new Error(`no outbox row for key ${result.idempotencyKey}`);
      if (row.status === "quarantined" || [...this.deliveries.values()].some((d) => d.sourceId === row.id)) throw new Error("stock source requires delivery settlement or explicit reconciliation");
      if (result.outcome === "retry" && !result.nextAttemptAt) {
        throw new Error("a retry needs a nextAttemptAt");
      }
      // A late retry result must not undo a successful acknowledgement.
      if (row.status === "done") continue;
      row.attempts += 1;
      if (result.outcome === "done") {
        row.status = "done";
        row.nextAttemptAt = null;
      } else {
        row.nextAttemptAt = result.nextAttemptAt!;
      }
    }
    this.outbox = staged;
  }

  async dropOutbox(keys: readonly string[]): Promise<void> {
    if (this.outbox.some((r) => keys.includes(r.idempotencyKey) && (r.status !== "done" || [...this.deliveries.values()].some((d) => d.sourceId === r.id)))) throw new Error("cannot discard pending or quarantined stock sources");
    this.outbox = this.outbox.filter((r) => !keys.includes(r.idempotencyKey));
  }

  async getSyncCursor(key: string): Promise<string | null> {
    return this.cursors.get(key) ?? null;
  }

  async setSyncCursor(key: string, value: string): Promise<void> {
    this.cursors.set(key, value);
  }

  async applyStockPull(
    expectedCursor: string | null,
    nextCursor: string,
    moves: readonly {
      externalId: string;
      deltaUnits: number;
      reason: "online_order" | "order_cancel" | "adjustment" | "import";
      createdAt: string;
      epoch?: string;
      sequence?: number;
    }[],
  ): Promise<{ externalId: string; itemId: number | null; deltaMilli: number }[]> {
    if (expectedCursor === nextCursor) throw new Error("stock pull cursor must advance");
    if ((this.cursors.get("stock") ?? null) !== expectedCursor) {
      throw new Error("stock pull cursor changed; retry sync");
    }
    const activeEpoch = this.appSettings.get("sync.stock_epoch");
    if (activeEpoch) {
      for (const item of this.items.values()) {
        if (item.remoteProductId && (this.stockStates.get(item.remoteProductId) ?? this.stockStates.get(externalIdOf(item.id, item.marketplaceExternalId)))?.epoch !== activeEpoch) throw new Error("new linked item requires stock baseline before feed application");
      }
      if (moves.some((m) => m.epoch !== activeEpoch || m.sequence === undefined)) throw new Error("stock feed epoch mismatch or sequence missing");
    }
    for (const move of moves) {
      if (this.unresolvedStock(move.externalId)) throw new Error("stock reconciliation pending; recover before pulling this item");
      const baseline = this.stockStates.get(move.externalId);
      if (baseline && (move.epoch !== baseline.epoch || move.sequence === undefined)) throw new Error("stock feed epoch mismatch or sequence missing; explicit bootstrap required");
      if (!["online_order", "order_cancel", "adjustment", "import"].includes(move.reason) || !Number.isSafeInteger(move.deltaUnits * 1000)) throw new Error("invalid remote stock movement");
    }
    const applied: { externalId: string; itemId: number | null; deltaMilli: number }[] = [];
    const linkedOnly = this.appSettings.has("catalog.connected");
    for (const move of moves) {
      const baseline = this.stockStates.get(move.externalId);
      if (baseline && move.sequence! <= baseline.sequence) continue;
      if (move.deltaUnits === 0) continue;
      const item = [...this.items.values()].find(
        (i) => (!linkedOnly || i.remoteProductId !== null) &&
          ((!i.marketplaceExternalId && i.remoteProductId === move.externalId) || externalIdOf(i.id, i.marketplaceExternalId) === move.externalId),
      );
      const deltaMilli = move.deltaUnits * 1000;
      if (item) this.recordMovement(item.id, deltaMilli, move.reason, "sync", move.externalId);
      applied.push({ externalId: move.externalId, itemId: item?.id ?? null, deltaMilli });
    }
    this.cursors.set("stock", nextCursor);
    return applied;
  }

  async recordRemoteCatalog(items: readonly RemoteItemLink[]): Promise<number> {
    let linked = 0;
    for (const link of items) {
      const item = [...this.items.values()].find(
        (i) => (!i.marketplaceExternalId && i.remoteProductId === link.externalId) || externalIdOf(i.id, i.marketplaceExternalId) === link.externalId,
      );
      if (!item) continue;
      item.remoteHash = link.remoteHash;
      linked += 1;
    }
    return linked;
  }

  /**
   * Local wins: the item keeps its local values and the catalog push (price +
   * stock) will carry them to the marketplace, so the publish hash is cleared
   * to force a re-send. Pull-to-local writes the remote values instead.
   */
  async applyReconcileFixes(fixes: readonly ReconcileFix[]): Promise<void> {
    // No await between this check and the writes: in-memory operations are atomic
    // with respect to other calls on this repository instance.
    for (const fix of fixes.filter((f) => f.kind === "stock")) {
      if (this.outbox.some((row) => row.externalId === fix.externalId && row.status !== "done") || [...this.stockIntents.values()].some((i) => i.externalId === fix.externalId && i.status === "pending")) throw new Error("Cannot reconcile while conflicting stock changes are pending sync");
      throw new Error("stock reconciliation requires a durable protocol operation");
    }
    // Validate the entire batch against a simulated state before making any changes.
    const staged = new Map<number, { remoteProductId: string | null; stockMilli: number }>();
    for (const fix of fixes) {
      if (!["stock", "price", "missing_remote", "remote_inactive"].includes(fix.kind)) {
        throw new Error(`bad reconcile kind "${fix.kind}"`);
      }
      if (fix.kind === "missing_remote" && fix.pullToLocal) {
        throw new Error("a missing marketplace item can only be pushed");
      }
      const item = this.items.get(fix.itemId);
      if (!item) throw new Error(`no item with id ${fix.itemId}`);
      const state = staged.get(item.id) ?? { remoteProductId: item.remoteProductId, stockMilli: item.stockMilli };
      if ((item.marketplaceExternalId || state.remoteProductId !== fix.externalId) && externalIdOf(item.id, item.marketplaceExternalId) !== fix.externalId) {
        throw new Error(`item ${fix.itemId} is not linked to ${fix.externalId}`);
      }
      if (fix.pullToLocal && fix.kind === "price" &&
          (!Number.isSafeInteger(fix.pricePaise) || fix.pricePaise! < 0)) {
        throw new Error("a non-negative integer remote price is required");
      }
      if (fix.pullToLocal && fix.kind === "stock") {
        const target = fix.stockUnits! * 1000;
        if (!Number.isSafeInteger(fix.stockUnits) || fix.stockUnits! < 0 ||
            !Number.isSafeInteger(target) || !Number.isSafeInteger(target - state.stockMilli)) {
          throw new Error("a valid non-negative integer remote stock count is required");
        }
        state.stockMilli = target;
      }
      if (fix.pullToLocal && fix.kind === "remote_inactive" && typeof fix.isActive !== "boolean") {
        throw new Error("a remote active state is required");
      }
      if (!fix.pullToLocal && fix.kind === "missing_remote") state.remoteProductId = null;
      staged.set(item.id, state);
    }

    const now = localIsoTimestamp(new Date());
    for (const fix of fixes) {
      const item = this.items.get(fix.itemId)!;
      if (fix.pullToLocal) {
        if (fix.kind === "price") item.pricePaise = fix.pricePaise!;
        if (fix.kind === "stock") {
          const delta = fix.stockUnits! * 1000 - item.stockMilli;
          if (delta !== 0) this.recordMovement(item.id, delta, "adjustment", "sync", fix.externalId);
        }
        if (fix.kind === "remote_inactive") item.isActive = fix.isActive!;
      } else if (fix.kind === "missing_remote") {
        item.remoteProductId = null;
        item.remoteVariantId = null;
        item.contentHash = null;
        item.remoteHash = null;
        item.publishState = "local_only";
        // The listing and its photos are gone: send the photos again on the next publish.
        item.imageUploadedAt = null;
        for (const img of this.itemImages.values()) {
          if (img.itemId === item.id) {
            img.imageUploadedAt = null;
            img.remoteImageId = null;
          }
        }
        // Obsolete stock pushes/reconciliations for a deleted listing can never succeed.
        for (const row of this.outbox) {
          if (row.externalId === fix.externalId && row.status !== "done") row.status = "done";
        }
        for (const intent of this.stockIntents.values()) {
          if (intent.externalId === fix.externalId && intent.status === "pending") intent.status = "done";
        }
      } else {
        item.contentHash = null;
      }
      item.updatedAt = now;
    }
  }

  // --- generic settings ----------------------------------------------------

  async getAppSetting(key: string): Promise<string | null> {
    return this.appSettings.get(key) ?? null;
  }

  async setAppSetting(key: string, value: string | null): Promise<void> {
    if (value === null) this.appSettings.delete(key);
    else this.appSettings.set(key, value);
  }

  // --- Phase 2: Credit Notes ------------------------------------------------

  async createCreditNote(payload: NewCreditNotePayload): Promise<{ creditNoteId: number; number: string }> {
    if (payload.lines.length === 0) throw new Error("a credit note needs at least one line");
    if (!payload.reason.trim()) throw new Error("credit note reason is required");
    const bill = this.bills.get(payload.billId);
    if (!bill) throw new Error(`no bill with id ${payload.billId}`);
    if (bill.status !== "active") throw new Error(`bill ${payload.billId} is void; it cannot be returned against`);
    const requested = new Map<number, number>();
    for (const l of payload.lines) {
      if (l.qtyMilli <= 0) throw new Error("returned quantity must be positive");
      if (l.itemId === null) throw new Error("credit note lines must reference an item");
      requested.set(l.itemId, (requested.get(l.itemId) ?? 0) + l.qtyMilli);
    }
    for (const [itemId, qty] of requested) {
      const sold = bill.lines.filter((l) => l.itemId === itemId).reduce((s, l) => s + l.qtyMilli, 0);
      if (sold === 0) throw new Error(`item ${itemId} is not on bill ${payload.billId}`);
      const returned = [...this.creditNotes.values()]
        .filter((n) => n.billId === payload.billId)
        .flatMap((n) => n.lines)
        .filter((l) => l.itemId === itemId)
        .reduce((s, l) => s + l.qtyMilli, 0);
      if (returned + qty > sold) throw new Error(`cannot return more than was sold for item ${itemId}`);
      const billed = bill.lines.filter((l) => l.itemId === itemId).reduce((s, l) => s + l.totalPaise, 0);
      const refunded = [...this.creditNotes.values()]
        .filter((n) => n.billId === payload.billId)
        .flatMap((n) => n.lines)
        .concat(payload.lines as CreditNoteLine[])
        .filter((l) => l.itemId === itemId)
        .reduce((s, l) => s + l.totalPaise, 0);
      if (refunded > billed) throw new Error(`cannot refund more than was charged for item ${itemId}`);
    }

    const fy = bill.fy;
    const key = `${fy}CN-`;
    const seq = this.invoiceCounters.get(key) ?? 1;
    this.invoiceCounters.set(key, seq + 1);
    const number = `CN-${fy}-${String(seq).padStart(4, "0")}`;

    let subtotalPaise = 0;
    let taxPaise = 0;
    let totalPaise = 0;
    for (const line of payload.lines) {
      subtotalPaise += line.totalPaise - line.taxPaise;
      taxPaise += line.taxPaise;
      totalPaise += line.totalPaise;
    }

    const id = this.nextIds.creditNote++;
    const lines: CreditNoteLine[] = payload.lines.map((l) => {
      const lineId = this.nextIds.creditNoteLine++;
      if (l.itemId !== null) {
        const item = this.items.get(l.itemId);
        if (item) {
          this.recordMovement(l.itemId, l.qtyMilli, "return", "credit_note", String(id));
        }
      }
      return {
        id: lineId,
        creditNoteId: id,
        itemId: l.itemId,
        nameSnapshot: l.nameSnapshot,
        qtyMilli: l.qtyMilli,
        unitPricePaise: l.unitPricePaise,
        taxRateBp: l.taxRateBp,
        taxPaise: l.taxPaise,
        totalPaise: l.totalPaise,
        hsnCode: l.hsnCode ?? "",
      };
    });

    const note: CreditNote = {
      id,
      billId: payload.billId,
      number,
      fy,
      reason: payload.reason.trim(),
      subtotalPaise,
      taxPaise,
      totalPaise,
      createdAt: payload.createdAt || localIsoTimestamp(new Date()),
      lines,
    };
    this.creditNotes.set(id, note);
    return { creditNoteId: id, number };
  }

  async listCreditNotes(billId?: number): Promise<CreditNote[]> {
    const list = [...this.creditNotes.values()];
    const filtered = billId !== undefined ? list.filter((n) => n.billId === billId) : list;
    return filtered.sort((a, b) => b.id - a.id);
  }

  async getCreditNote(id: number): Promise<CreditNote | null> {
    return this.creditNotes.get(id) ?? null;
  }

  // --- Phase 2: Suppliers & Purchases ---------------------------------------

  async listSuppliers(search?: string): Promise<Supplier[]> {
    let list = [...this.suppliers.values()];
    if (search && search.trim()) {
      const q = search.trim().toLowerCase();
      list = list.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.phone.toLowerCase().includes(q) ||
          s.gstin.toLowerCase().includes(q),
      );
    }
    return list.sort((a, b) => a.name.localeCompare(b.name));
  }

  async upsertSupplier(input: SupplierInput): Promise<number> {
    if (!input.name.trim()) throw new Error("supplier name is required");
    if (input.id !== undefined) {
      const existing = this.suppliers.get(input.id);
      if (!existing) throw new Error(`no supplier with id ${input.id}`);
      existing.name = input.name.trim();
      existing.phone = input.phone?.trim() ?? existing.phone;
      existing.gstin = input.gstin?.trim() ?? existing.gstin;
      existing.address = input.address?.trim() ?? existing.address;
      return existing.id;
    }
    const id = this.nextIds.supplier++;
    const s: Supplier = {
      id,
      name: input.name.trim(),
      phone: input.phone?.trim() ?? "",
      gstin: input.gstin?.trim() ?? "",
      address: input.address?.trim() ?? "",
      createdAt: localIsoTimestamp(new Date()),
    };
    this.suppliers.set(id, s);
    return id;
  }

  async deleteSupplier(id: number): Promise<boolean> {
    for (const p of this.purchases.values()) {
      if (p.supplierId === id) throw new Error("cannot delete supplier with recorded purchases");
    }
    return this.suppliers.delete(id);
  }

  async createPurchase(payload: NewPurchasePayload): Promise<{ purchaseId: number }> {
    if (payload.lines.length === 0) throw new Error("a purchase invoice needs at least one line");
    if (!payload.invoiceNo.trim()) throw new Error("purchase invoice number is required");
    const supplier = this.suppliers.get(payload.supplierId);
    if (!supplier) throw new Error(`no supplier with id ${payload.supplierId}`);

    let subtotal = 0;
    let tax = 0;
    let total = 0;
    const id = this.nextIds.purchase++;

    const lines: PurchaseLine[] = payload.lines.map((l) => {
      if (l.qtyMilli <= 0) throw new Error("quantity must be positive");
      const lineSubtotal = Math.floor((l.qtyMilli * l.unitCostPaise) / 1000);
      const lineTax = Math.floor((lineSubtotal * l.taxRateBp + 5000) / 10000);
      const lineTotal = lineSubtotal + lineTax;
      subtotal += lineSubtotal;
      tax += lineTax;
      total += lineTotal;

      if (l.itemId !== null) {
        const item = this.items.get(l.itemId);
        if (item) {
          item.costPricePaise = l.unitCostPaise;
          this.recordMovement(l.itemId, l.qtyMilli, "purchase", "purchase", String(id));
        }
      }

      return {
        id: this.nextIds.purchaseLine++,
        purchaseId: id,
        itemId: l.itemId,
        nameSnapshot: l.nameSnapshot,
        qtyMilli: l.qtyMilli,
        unitCostPaise: l.unitCostPaise,
        taxRateBp: l.taxRateBp,
        taxPaise: lineTax,
        totalPaise: lineTotal,
      };
    });

    const p: Purchase = {
      id,
      supplierId: payload.supplierId,
      supplierName: supplier.name,
      invoiceNo: payload.invoiceNo.trim(),
      invoiceDate: payload.invoiceDate.trim(),
      subtotalPaise: subtotal,
      taxPaise: tax,
      totalPaise: total,
      status: payload.status ?? "received",
      createdAt: payload.createdAt || localIsoTimestamp(new Date()),
      lines,
    };
    this.purchases.set(id, p);
    return { purchaseId: id };
  }

  async listPurchases(supplierId?: number): Promise<Purchase[]> {
    let list = [...this.purchases.values()];
    if (supplierId !== undefined) {
      list = list.filter((p) => p.supplierId === supplierId);
    }
    return list
      .map((p) => ({
        ...p,
        supplierName: this.suppliers.get(p.supplierId)?.name,
      }))
      .sort((a, b) => b.id - a.id);
  }

  async getPurchase(id: number): Promise<Purchase | null> {
    const p = this.purchases.get(id);
    if (!p) return null;
    return {
      ...p,
      supplierName: this.suppliers.get(p.supplierId)?.name,
    };
  }

  // --- Phase 2: Users & Roles & Audit ---------------------------------------

  async listUsers(): Promise<User[]> {
    return [...this.users.values()].sort((a, b) => a.id - b.id);
  }

  async upsertUser(input: UserInput): Promise<number> {
    if (!input.name.trim()) throw new Error("user name is required");
    if (input.role !== "owner" && input.role !== "cashier") throw new Error("role must be 'owner' or 'cashier'");
    const pin = input.pin.trim();
    if ((input.id === undefined || pin !== "") && !/^\d{4,6}$/.test(pin)) {
      throw new Error("PIN must be 4 to 6 digits");
    }
    let saved: User;
    let previous: User | undefined;
    if (input.id !== undefined) {
      const existing = this.users.get(input.id);
      if (!existing) throw new Error(`no user with id ${input.id}`);
      previous = { ...existing };
      existing.name = input.name.trim();
      existing.role = input.role;
      if (input.isActive !== undefined) existing.isActive = input.isActive;
      saved = existing;
    } else {
      saved = {
        id: this.nextIds.user,
        name: input.name.trim(),
        role: input.role,
        hasPin: false,
        isActive: input.isActive ?? true,
        createdAt: localIsoTimestamp(new Date()),
      };
      this.users.set(saved.id, saved);
    }
    const previousPin = this.pins.get(saved.id);
    if (pin !== "") {
      this.pins.set(saved.id, pin);
      saved.hasPin = true;
    }
    // Same rule as the desktop shell: once PINs exist, an active owner must remain.
    const anyPin = this.pins.size > 0;
    const owner = [...this.users.values()].some((u) => u.isActive && u.role === "owner" && this.pins.has(u.id));
    if (anyPin && !owner) {
      // roll back
      if (previous) Object.assign(saved, previous);
      else this.users.delete(saved.id);
      if (previousPin === undefined) this.pins.delete(saved.id);
      else this.pins.set(saved.id, previousPin);
      throw new Error("at least one active owner with a PIN is required");
    }
    if (input.id === undefined) this.nextIds.user += 1;
    return saved.id;
  }

  async verifyPin(pin: string, requiredRole?: UserRole): Promise<User | null> {
    const trimmed = pin.trim();
    if (!trimmed) return null;
    for (const u of this.users.values()) {
      if (u.isActive && this.pins.get(u.id) === trimmed) {
        if (!requiredRole || u.role === requiredRole) {
          return { ...u };
        }
      }
    }
    return null;
  }

  async logout(): Promise<void> {
    setSessionToken(null);
  }

  async resetAllPins(): Promise<void> {
    this.pins.clear();
    for (const [id, user] of this.users.entries()) {
      if (user.hasPin) {
        this.users.set(id, { ...user, hasPin: false });
      }
    }
    setSessionToken(null);
    await this.recordAuditLog({
      userId: null,
      action: "pins_reset",
      details: "All user PINs cleared via owner recovery",
    });
  }

  async recordAuditLog(input: AuditLogInput): Promise<number> {
    if (!input.action.trim()) throw new Error("audit action is required");
    const id = this.nextIds.auditLog++;
    const user = input.userId ? this.users.get(input.userId) : null;
    const log: AuditLog = {
      id,
      userId: input.userId ?? null,
      userName: user?.name,
      action: input.action.trim(),
      details: input.details?.trim() ?? "",
      createdAt: input.createdAt || localIsoTimestamp(new Date()),
    };
    this.auditLogs.push(log);
    return id;
  }

  async listAuditLogs(limit = 100): Promise<AuditLog[]> {
    return [...this.auditLogs]
      .map((l) => ({
        ...l,
        userName: l.userId ? this.users.get(l.userId)?.name : undefined,
      }))
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  // --- Phase 2: Stock Audit -------------------------------------------------

  async applyStockAudit(discrepancies: StockDiscrepancyInput[]): Promise<number> {
    let adjusted = 0;
    for (const disc of discrepancies) {
      const item = this.items.get(disc.itemId);
      if (!item) throw new Error(`no item with id ${disc.itemId}`);
      const delta = disc.physicalCountMilli - item.stockMilli;
      if (delta !== 0) {
        this.recordMovement(disc.itemId, delta, "adjustment", "stock_audit", null);
        adjusted++;
      }
    }
    return adjusted;
  }

  // --- Phase 3: Batches & Expiry --------------------------------------------

  async upsertBatch(input: BatchInput): Promise<number> {
    if (!input.batchNo.trim()) throw new Error("batch number is required");
    if (!input.expiryDate.trim()) throw new Error("expiry date is required");

    if (input.id) {
      const existing = this.batches.get(input.id);
      if (!existing) throw new Error(`no batch with id ${input.id}`);
      const updated: ItemBatch = {
        ...existing,
        batchNo: input.batchNo.trim(),
        mfgDate: input.mfgDate ? input.mfgDate.trim() : null,
        expiryDate: input.expiryDate.trim(),
        costPricePaise: input.costPricePaise,
        mrpPaise: input.mrpPaise,
        stockMilli: input.stockMilli,
      };
      this.batches.set(input.id, updated);
      return input.id;
    }

    const id = this.nextIds.batch++;
    const batch: ItemBatch = {
      id,
      itemId: input.itemId,
      batchNo: input.batchNo.trim(),
      mfgDate: input.mfgDate ? input.mfgDate.trim() : null,
      expiryDate: input.expiryDate.trim(),
      costPricePaise: input.costPricePaise,
      mrpPaise: input.mrpPaise,
      stockMilli: input.stockMilli,
      createdAt: input.createdAt || localIsoTimestamp(new Date()),
    };
    this.batches.set(id, batch);
    return id;
  }

  async listBatchesForItem(itemId: number): Promise<ItemBatch[]> {
    const list = Array.from(this.batches.values()).filter((b) => b.itemId === itemId);
    return sortBatchesFifo(list);
  }

  async listExpiringBatches(daysThreshold: number): Promise<ItemBatch[]> {
    const now = new Date();
    const cutoff = new Date(now.getTime() + daysThreshold * 24 * 60 * 60 * 1000);
    const cutoffIso = cutoff.toISOString().slice(0, 10);
    const list = Array.from(this.batches.values()).filter(
      (b) => b.stockMilli > 0 && b.expiryDate.slice(0, 10) <= cutoffIso,
    );
    return sortBatchesFifo(list);
  }

  // --- Phase 3: Customer Loyalty Points -------------------------------------

  async updateCustomerLoyalty(
    customerId: number,
    pointsDelta: number,
    billId?: number | null,
    reason?: string,
  ): Promise<number> {
    const customer = this.customers.get(customerId);
    if (!customer) throw new Error(`no customer with id ${customerId}`);

    const newPoints = Math.max(0, (customer.loyaltyPoints ?? 0) + pointsDelta);
    customer.loyaltyPoints = newPoints;

    const id = this.nextIds.loyaltyTx++;
    this.loyaltyTransactions.push({
      id,
      customerId,
      billId: billId ?? null,
      pointsDelta,
      reason: reason ?? "",
      createdAt: localIsoTimestamp(new Date()),
    });
    return newPoints;
  }

  async getCustomerLoyaltyBalance(customerId: number): Promise<number> {
    const customer = this.customers.get(customerId);
    return customer?.loyaltyPoints ?? 0;
  }

  async listLoyaltyTransactions(customerId: number): Promise<LoyaltyTransaction[]> {
    return this.loyaltyTransactions
      .filter((t) => t.customerId === customerId)
      .sort((a, b) => b.id - a.id);
  }

  // --- Phase 3: Multi-Barcodes ----------------------------------------------

  async upsertItemBarcode(
    itemId: number,
    barcode: string,
    packQtyMilli = 1000,
    label = "",
  ): Promise<number> {
    const trimmed = barcode.trim();
    if (!trimmed) throw new Error("barcode cannot be empty");

    for (const b of this.itemBarcodes.values()) {
      if (b.barcode === trimmed) {
        b.itemId = itemId;
        b.packQtyMilli = packQtyMilli;
        b.label = label.trim();
        return b.id;
      }
    }

    const id = this.nextIds.itemBarcode++;
    const row: ItemBarcode = {
      id,
      itemId,
      barcode: trimmed,
      packQtyMilli,
      label: label.trim(),
    };
    this.itemBarcodes.set(id, row);
    return id;
  }

  async listItemBarcodes(itemId: number): Promise<ItemBarcode[]> {
    return Array.from(this.itemBarcodes.values())
      .filter((b) => b.itemId === itemId)
      .sort((a, b) => a.id - b.id);
  }

  async deleteItemBarcode(barcodeId: number): Promise<void> {
    this.itemBarcodes.delete(barcodeId);
  }

  async lookupItemByAnyBarcode(barcode: string): Promise<BarcodeLookupResult | null> {
    const trimmed = barcode.trim();
    if (!trimmed) return null;

    // 1. Check secondary barcodes
    for (const b of this.itemBarcodes.values()) {
      if (b.barcode === trimmed) {
        const item = this.items.get(b.itemId);
        if (item && item.isActive) {
          return {
            itemId: item.id,
            itemName: item.name,
            barcode: b.barcode,
            packQtyMilli: b.packQtyMilli,
            pricePaise: item.pricePaise,
          };
        }
      }
    }

    // 2. Check primary barcode
    for (const item of this.items.values()) {
      if (item.barcode === trimmed && item.isActive) {
        return {
          itemId: item.id,
          itemName: item.name,
          barcode: item.barcode,
          packQtyMilli: 1000,
          pricePaise: item.pricePaise,
        };
      }
    }

    return null;
  }

  // --- Phase 3: Day-End Closing & Z-Report -----------------------------------

  async createDayEndClosure(input: DayEndClosureInput): Promise<number> {
    const id = this.nextIds.dayEndClosure++;
    const user = input.userId ? this.users.get(input.userId) : null;
    const closure: DayEndClosure = {
      id,
      closureDate: input.closureDate.trim(),
      userId: input.userId ?? null,
      userName: user?.name,
      openingCashPaise: input.openingCashPaise,
      cashSalesPaise: input.cashSalesPaise,
      creditReceivedPaise: input.creditReceivedPaise,
      cashRefundsPaise: input.cashRefundsPaise,
      expectedCashPaise: input.expectedCashPaise,
      actualCashPaise: input.actualCashPaise,
      variancePaise: input.variancePaise,
      totalBillsCount: input.totalBillsCount,
      totalSalesPaise: input.totalSalesPaise,
      notes: input.notes?.trim() ?? "",
      createdAt: input.createdAt || localIsoTimestamp(new Date()),
    };
    this.dayEndClosures.set(id, closure);
    return id;
  }

  async listDayEndClosures(fromDate?: string, toDate?: string): Promise<DayEndClosure[]> {
    let list = Array.from(this.dayEndClosures.values());
    if (fromDate) {
      list = list.filter((c) => c.closureDate >= fromDate);
    }
    if (toDate) {
      list = list.filter((c) => c.closureDate <= toDate);
    }
    return list.sort((a, b) => b.id - a.id);
  }

  async getDayEndExpectedCash(datePrefix: string): Promise<DayEndExpectedCash> {
    const prefix = datePrefix.trim();

    let cashSalesPaise = 0;
    let totalBillsCount = 0;
    let totalSalesPaise = 0;

    for (const b of this.bills.values()) {
      if (b.status === "active" && b.createdAt.startsWith(prefix)) {
        totalBillsCount++;
        totalSalesPaise += b.totalPaise;
        for (const p of b.payments) {
          if (p.mode === "cash") {
            cashSalesPaise += p.amountPaise;
          }
        }
      }
    }

    let creditReceivedPaise = 0;
    for (const cp of this.customerPayments) {
      if (cp.mode === "cash" && cp.createdAt.startsWith(prefix)) {
        creditReceivedPaise += cp.amountPaise;
      }
    }

    const refunds = creditNoteCashRefunds(
      [...this.bills.values()],
      [...this.creditNotes.values()],
    );
    let cashRefundsPaise = 0;
    for (const cn of this.creditNotes.values()) {
      if (cn.createdAt.startsWith(prefix)) cashRefundsPaise += refunds.get(cn.id) ?? 0;
    }

    return {
      cashSalesPaise,
      creditReceivedPaise,
      cashRefundsPaise,
      totalBillsCount,
      totalSalesPaise,
    };
  }
}
