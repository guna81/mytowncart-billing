// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import { effectiveToggles, parseDocumentSettings } from "@mytowncart-billing/core";
import type { BillDetail, DayEndClosure, ShopProfile } from "@mytowncart-billing/storage";
import { buildBillView } from "./billView";
import {
  EscPosBuilder,
  columnsForWidth,
  formatPaymentReceiptEscPos,
  formatReceiptEscPos,
  formatTestPageEscPos,
  formatZReportEscPos,
  sanitizeEscPosText,
  wrapLine,
} from "./escpos";

function decodeAscii(bytes: Uint8Array): string {
  return Array.from(bytes)
    .filter((b) => b === 0x0a || (b >= 0x20 && b <= 0x7e))
    .map((b) => String.fromCharCode(b))
    .join("");
}

describe("ESC/POS thermal receipt encoder", () => {
  it("sanitizes rupee symbols and non-ASCII characters to safe ASCII", () => {
    expect(sanitizeEscPosText("Total ₹125.00 — Cash • Paid")).toBe("Total Rs.125.00 - Cash * Paid");
  });

  it("wraps long lines to column width for 58mm (32) and 80mm (48)", () => {
    expect(columnsForWidth(58)).toBe(32);
    expect(columnsForWidth(80)).toBe(48);
    const wrapped = wrapLine("Fortune Sunlite Refined Sunflower Oil 1L Pouch", 32);
    expect(wrapped.length).toBeGreaterThan(1);
    for (const line of wrapped) {
      expect(line.length).toBeLessThanOrEqual(32);
    }
  });

  it("emits ESC @ init and GS V 66 0 cut bytes", () => {
    const bytes = new EscPosBuilder(58).line("Hello").feed(2).cut().build();
    expect(bytes[0]).toBe(0x1b);
    expect(bytes[1]).toBe(0x40);
    expect(Array.from(bytes.slice(-4))).toEqual([0x1d, 0x56, 0x42, 0x00]);
  });

  it("formats a GST receipt with items, tax breakdown, total, and payment", () => {
    const profile: ShopProfile = {
      name: "Sri Lakshmi Supermart",
      gstEnabled: true,
      pricesIncludeTax: true,
      invoicePrefix: "INV-",
      address: "12 Main Road, Madurai",
      phone: "9876543210",
      gstin: "33ABCDE1234F1Z5",
      receiptFooter: "Visit again!",
      lowStockThresholdMilli: 5000,
      updatedAt: "2026-12-27T10:00:00Z",
    };
    const bill: BillDetail = {
      id: 1,
      number: "INV-0042",
      fy: "2026-27",
      customerId: null,
      customerName: "Arun",
      subtotalPaise: 9524,
      discountPaise: 0,
      taxPaise: 476,
      roundOffPaise: 0,
      totalPaise: 10000,
      status: "active",
      notes: "",
      createdAt: "2026-12-27T10:30:00Z",
      voidedAt: null,
      voidReason: null,
      snapshotJson: "",
      lines: [
        {
          id: 1,
          billId: 1,
          lineNo: 1,
          itemId: 10,
          nameSnapshot: "Ponni Rice 1kg",
          hsnCode: "1006",
          qtyMilli: 2000,
          unitPricePaise: 5000,
          discountPaise: 0,
          taxRateBp: 500,
          taxPaise: 476,
          totalPaise: 10000,
        },
      ],
      payments: [{ id: 1, billId: 1, mode: "cash", amountPaise: 10000 }],
    };

    const settings = parseDocumentSettings(null);
    const view = buildBillView(bill, profile, null);
    const on = effectiveToggles(settings, "receipt", true);
    const bytes = formatReceiptEscPos(
      bill,
      view,
      { profile, settings, logo: null, signature: null, seal: null },
      on,
      58,
    );
    const text = decodeAscii(bytes);

    expect(text).toContain("Sri Lakshmi Supermart");
    expect(text).toContain("GSTIN: 33ABCDE1234F1Z5");
    expect(text).toContain("Bill: INV-0042");
    expect(text).toContain("Ponni Rice 1kg");
    expect(text).toContain("CGST 2.5%");
    expect(text).toContain("SGST 2.5%");
    expect(text).toContain("TOTAL");
    expect(text).toContain("Rs.100.00");
    expect(text).toContain("Visit again!");
  });

  it("formats Z-Report, Payment Receipt, and Test Page cleanly", () => {
    const zData: DayEndClosure = {
      id: 1,
      closureDate: "2026-12-27",
      userId: 1,
      openingCashPaise: 100000,
      cashSalesPaise: 250000,
      creditReceivedPaise: 50000,
      cashRefundsPaise: 0,
      expectedCashPaise: 400000,
      actualCashPaise: 400000,
      variancePaise: 0,
      totalBillsCount: 18,
      totalSalesPaise: 520000,
      notes: "All clear",
      userName: "Owner",
      createdAt: "2026-12-27T21:00:00Z",
    };
    const zText = decodeAscii(formatZReportEscPos(zData, null, 80));
    expect(zText).toContain("DAY-END CLOSING (Z-REPORT)");
    expect(zText).toContain("Rs.5200.00");

    const payText = decodeAscii(
      formatPaymentReceiptEscPos(
        {
          number: "PAY-01",
          customerName: "Karthik",
          amountPaise: 50000,
          mode: "upi",
          date: "2026-12-27T11:00:00Z",
          balancePaise: 10000,
        },
        { profile: null, settings: parseDocumentSettings(null), logo: null, signature: null, seal: null },
        58,
      ),
    );
    expect(payText).toContain("PAYMENT RECEIPT");
    expect(payText).toContain("Rs.500.00");

    const testText = decodeAscii(formatTestPageEscPos("Demo Shop", 58));
    expect(testText).toContain("Demo Shop");
    expect(testText).toContain("58mm (32 cols)");
  });
});
