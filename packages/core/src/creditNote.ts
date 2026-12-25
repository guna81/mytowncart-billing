// SPDX-License-Identifier: Apache-2.0
import { roundDiv } from "./money";
import { computeLineAmounts, type LineAmounts } from "./tax";

export interface CreditNoteLineInput {
  itemId: number;
  name: string;
  qtyMilli: number;
  unitPricePaise: number;
  taxRateBp: number;
  hsnCode?: string;
}

export interface ComputedCreditNoteLine extends LineAmounts {
  itemId: number;
  name: string;
  qtyMilli: number;
  unitPricePaise: number;
  taxRateBp: number;
  hsnCode: string;
}

export interface ComputedCreditNote {
  billId: number;
  reason: string;
  lines: ComputedCreditNoteLine[];
  subtotalPaise: number;
  taxPaise: number;
  totalPaise: number;
}

export function computeCreditNote(
  billId: number,
  reason: string,
  lines: readonly CreditNoteLineInput[],
  options: { pricesIncludeTax: boolean },
): ComputedCreditNote {
  if (lines.length === 0) {
    throw new Error("credit note must contain at least one line");
  }
  if (!reason.trim()) {
    throw new Error("credit note reason is required");
  }

  let subtotal = 0;
  let tax = 0;
  let total = 0;

  const computedLines: ComputedCreditNoteLine[] = lines.map((line) => {
    if (line.qtyMilli <= 0) {
      throw new Error(`quantity must be positive, got ${line.qtyMilli}`);
    }
    const amounts = computeLineAmounts({
      unitPricePaise: line.unitPricePaise,
      qtyMilli: line.qtyMilli,
      taxRateBp: line.taxRateBp,
      pricesIncludeTax: options.pricesIncludeTax,
      discountPaise: 0,
    });
    subtotal += amounts.netPaise;
    tax += amounts.taxPaise;
    total += amounts.totalPaise;
    return {
      ...amounts,
      itemId: line.itemId,
      name: line.name,
      qtyMilli: line.qtyMilli,
      unitPricePaise: line.unitPricePaise,
      taxRateBp: line.taxRateBp,
      hsnCode: line.hsnCode || "",
    };
  });

  return {
    billId,
    reason: reason.trim(),
    lines: computedLines,
    subtotalPaise: subtotal,
    taxPaise: tax,
    totalPaise: total,
  };
}

export interface BilledLine {
  id: number;
  itemId: number | null;
  nameSnapshot: string;
  qtyMilli: number;
  unitPricePaise: number;
  taxRateBp: number;
  taxPaise: number;
  totalPaise: number;
  hsnCode: string;
}

/**
 * Credit note lines at what the customer was actually charged, discounts
 * included. Splitting a line across several returns always adds back to its
 * billed amount. Credit note lines only remember the item, so earlier returns
 * are taken off that item's bill lines in order.
 */
export function creditLinesFromBill(
  billLines: readonly BilledLine[],
  earlierReturns: readonly { itemId: number | null; qtyMilli: number }[],
  returnQtyByLineId: Readonly<Record<number, number>>,
) {
  const earlier = new Map<number | null, number>();
  for (const r of earlierReturns) earlier.set(r.itemId, (earlier.get(r.itemId) ?? 0) + r.qtyMilli);

  return billLines.flatMap((line) => {
    const done = Math.min(line.qtyMilli, earlier.get(line.itemId) ?? 0);
    earlier.set(line.itemId, (earlier.get(line.itemId) ?? 0) - done);
    const qty = Math.min(returnQtyByLineId[line.id] ?? 0, line.qtyMilli - done);
    if (qty <= 0) return [];
    const share = (amount: number) =>
      roundDiv(amount * (done + qty), line.qtyMilli) - roundDiv(amount * done, line.qtyMilli);
    return [{
      itemId: line.itemId ?? 0,
      nameSnapshot: line.nameSnapshot,
      qtyMilli: qty,
      unitPricePaise: line.unitPricePaise,
      taxRateBp: line.taxRateBp,
      taxPaise: share(line.taxPaise),
      totalPaise: share(line.totalPaise),
      hsnCode: line.hsnCode,
    }];
  });
}
