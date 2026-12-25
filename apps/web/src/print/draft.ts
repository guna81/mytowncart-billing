// SPDX-License-Identifier: Apache-2.0
/** A cart shaped like a saved bill, for printing a proforma before the sale. */
import type { BillSnapshot, ComputedBill } from "@mytowncart-billing/core";
import { financialYearFor, isoDateOf, localIsoTimestamp } from "@mytowncart-billing/core";
import type { BillDetail } from "@mytowncart-billing/storage";

export function draftBill(computed: ComputedBill, snapshot: BillSnapshot, customerId: number | null, now = new Date()): BillDetail {
  return {
    id: 0,
    number: `PF-${isoDateOf(now).replaceAll("-", "")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`,
    fy: financialYearFor(isoDateOf(now)),
    status: "active",
    customerId,
    customerName: snapshot.buyer?.name ?? null,
    subtotalPaise: computed.subtotalPaise,
    taxPaise: computed.taxPaise,
    totalPaise: computed.totalPaise,
    discountPaise: computed.discountPaise,
    roundOffPaise: computed.roundOffPaise,
    notes: "",
    createdAt: localIsoTimestamp(now),
    voidedAt: null,
    voidReason: null,
    snapshotJson: JSON.stringify(snapshot),
    lines: computed.lines.map((l, i) => ({
      id: i + 1,
      billId: 0,
      lineNo: i + 1,
      itemId: l.itemId,
      nameSnapshot: l.name,
      qtyMilli: l.qtyMilli,
      unitPricePaise: l.unitPricePaise,
      taxRateBp: l.taxRateBp,
      taxPaise: l.taxPaise,
      totalPaise: l.totalPaise,
      discountPaise: l.discountPaise,
      hsnCode: l.hsnCode,
    })),
    payments: [],
  };
}
