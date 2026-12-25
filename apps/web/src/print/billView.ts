// SPDX-License-Identifier: Apache-2.0
/** One calculation of a printed bill; every template only draws what is here. */
import {
  formatQty,
  isInterState,
  parseBillSnapshot,
  splitGst,
  stateCodeOfGstin,
  GST_STATES,
  type BillSnapshot,
} from "@mytowncart-billing/core";
import type { BillDetail, Customer, ShopProfile } from "@mytowncart-billing/storage";

export interface ViewLine {
  name: string;
  hsn: string;
  qty: string;
  unit: string;
  mrpPaise: number;
  ratePaise: number;
  discountPaise: number;
  taxablePaise: number;
  taxRateBp: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
  batch: string;
  serial: string;
  attributes: string[];
}

export interface TaxRow {
  taxRateBp: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

export function buildBillView(bill: BillDetail, profile: ShopProfile | null, customer: Customer | null) {
  const snapshot: BillSnapshot = parseBillSnapshot(bill.snapshotJson);
  const composition = snapshot.gstScheme === "composition";
  const gst = Boolean(profile?.gstEnabled) && !composition;
  const buyer =
    snapshot.buyer ??
    (customer
      ? { name: customer.name, phone: customer.phone, gstin: customer.gstin, address: customer.address }
      : bill.customerName
        ? { name: bill.customerName }
        : null);
  const placeOfSupply = snapshot.placeOfSupply || stateCodeOfGstin(buyer?.gstin) || stateCodeOfGstin(profile?.gstin);
  const interState = gst && isInterState(profile?.gstin, placeOfSupply);

  const lines: ViewLine[] = bill.lines.map((l, i) => {
    const extra = snapshot.lines?.[i] ?? {};
    const split = interState ? { cgstPaise: 0, sgstPaise: 0 } : splitGst(l.taxPaise);
    return {
      name: l.nameSnapshot,
      hsn: l.hsnCode,
      qty: formatQty(l.qtyMilli),
      unit: extra.unit ?? "",
      mrpPaise: extra.mrpPaise ?? 0,
      ratePaise: l.unitPricePaise,
      discountPaise: l.discountPaise,
      taxablePaise: l.totalPaise - l.taxPaise,
      taxRateBp: l.taxRateBp,
      ...split,
      igstPaise: interState ? l.taxPaise : 0,
      totalPaise: l.totalPaise,
      batch: [extra.batchNo, extra.expiryDate ? `Exp ${extra.expiryDate}` : ""].filter(Boolean).join(" · "),
      serial: extra.serial ?? "",
      attributes: Object.entries(extra.attributes ?? {}).map(([k, v]) => `${k}: ${v}`),
    };
  });

  const sum = (pick: (l: ViewLine) => number) => lines.reduce((s, l) => s + pick(l), 0);
  const rows = new Map<number, TaxRow>();
  if (gst) {
    for (const l of lines) {
      const row = rows.get(l.taxRateBp) ?? {
        taxRateBp: l.taxRateBp, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0,
      };
      row.taxablePaise += l.taxablePaise;
      row.cgstPaise += l.cgstPaise;
      row.sgstPaise += l.sgstPaise;
      row.igstPaise += l.igstPaise;
      rows.set(l.taxRateBp, row);
    }
  }

  const creditPaise = bill.payments.filter((p) => p.mode === "credit").reduce((s, p) => s + p.amountPaise, 0);
  const savingsPaise = lines.reduce((s, l, i) => {
    if (l.mrpPaise <= 0) return s;
    const atMrp = Math.round((l.mrpPaise * bill.lines[i]!.qtyMilli) / 1000);
    return s + Math.max(0, atMrp - l.totalPaise);
  }, 0);

  return {
    snapshot,
    gst,
    composition,
    interState,
    buyer,
    placeOfSupply: placeOfSupply ? `${GST_STATES[placeOfSupply]} (${placeOfSupply})` : "",
    lines,
    taxRows: [...rows.values()].sort((a, b) => a.taxRateBp - b.taxRateBp),
    // taxable + CGST + SGST (or IGST) + round off = total, in every price mode.
    taxablePaise: sum((l) => l.taxablePaise),
    cgstPaise: sum((l) => l.cgstPaise),
    sgstPaise: sum((l) => l.sgstPaise),
    igstPaise: sum((l) => l.igstPaise),
    roundOffPaise: bill.roundOffPaise,
    totalPaise: bill.totalPaise,
    /** Already taken off the amounts above; shown for information only. */
    discountPaise: bill.discountPaise,
    savingsPaise,
    creditPaise,
    changePaise: Math.max(0, (snapshot.tenderedPaise ?? 0) - bill.totalPaise),
    tenderedPaise: snapshot.tenderedPaise ?? 0,
    previousBalancePaise: snapshot.previousBalancePaise ?? 0,
  };
}

export type BillView = ReturnType<typeof buildBillView>;
