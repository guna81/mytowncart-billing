// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import type { BillDetail, CreditNote, DayEndClosure } from "@mytowncart-billing/storage";
import { localIsoDate, printJobTitle, sanitizeFileName } from "./printTitle";

function bill(overrides: Partial<BillDetail> = {}): BillDetail {
  return {
    id: 1,
    number: "INV/26-27/0042",
    fy: "2026-27",
    createdAt: "2026-12-26T10:00:00.000Z",
    status: "active",
    customerId: null,
    customerName: null,
    subtotalPaise: 10000,
    taxPaise: 0,
    discountPaise: 0,
    roundOffPaise: 0,
    totalPaise: 10000,
    notes: "",
    voidedAt: null,
    voidReason: null,
    lines: [],
    payments: [],
    ...overrides,
  };
}

describe("sanitizeFileName", () => {
  it("replaces slashes and unsafe characters with hyphens", () => {
    expect(sanitizeFileName("INV/26-27/0042")).toBe("INV-26-27-0042");
    expect(sanitizeFileName("  Rice 5kg: Basmati?  ")).toBe("Rice-5kg-Basmati");
    expect(sanitizeFileName("///---...")).toBe("document");
  });

  it("preserves Unicode letters like Tamil and Hindi", () => {
    expect(sanitizeFileName("Invoice-INV-001-பிரியா")).toBe("Invoice-INV-001-பிரியா");
    expect(sanitizeFileName("Invoice-INV-001-प्रिया")).toBe("Invoice-INV-001-प्रिया");
  });
});

describe("localIsoDate", () => {
  it("formats local calendar date without UTC drift", () => {
    expect(localIsoDate(new Date(2026, 11, 26, 0, 15))).toBe("2026-12-26");
  });
});

describe("printJobTitle", () => {
  it("names A4 invoices, receipts, and challans with sanitized bill number and customer", () => {
    expect(
      printJobTitle({
        printJob: { billId: 1, variant: "invoice-a4" },
        bill: bill({ customerName: "Mr. Ravi Kumar" }),
      }),
    ).toBe("Invoice-INV-26-27-0042-Ravi");

    expect(
      printJobTitle({
        printJob: { billId: 1, variant: "receipt-80" },
        bill: bill(),
      }),
    ).toBe("Receipt-INV-26-27-0042");

    expect(
      printJobTitle({
        printJob: { billId: 1, variant: "challan" },
        bill: bill({ number: "INV-0009" }),
        customerName: "M/s Lakshmi Traders",
      }),
    ).toBe("Challan-INV-0009-Lakshmi");
  });

  it("names draft proformas with local date", () => {
    expect(
      printJobTitle({
        printJob: { variant: "proforma" },
        bill: bill({ number: "PROFORMA", customerName: "Priya" }),
        now: new Date(2026, 11, 26, 9, 0),
      }),
    ).toBe("Proforma-2026-12-26-Priya");
  });

  it("names credit notes, payment receipts, and Z-reports", () => {
    const cn = { id: 2, number: "CN/26-27/0005", billId: 1 } as CreditNote;
    expect(
      printJobTitle({
        printJob: { creditNoteId: 2, variant: "credit-note-a4" },
        creditNote: cn,
        customerName: "Anitha",
      }),
    ).toBe("Credit-Note-CN-26-27-0005-Anitha");

    expect(
      printJobTitle({
        printJob: {
          variant: "payment-receipt",
          payment: {
            number: "RC-0012",
            customerName: "Karthik",
            amountPaise: 50000,
            mode: "cash",
            date: "2026-12-26T10:00:00.000Z",
            balancePaise: 0,
          },
        },
      }),
    ).toBe("Payment-Receipt-RC-0012-Karthik");

    const z = { closureDate: "2026-12-26" } as DayEndClosure;
    expect(
      printJobTitle({
        printJob: { variant: "z-report", dayEndData: z },
        zReportData: z,
      }),
    ).toBe("Z-Report-2026-12-26");
  });
});
