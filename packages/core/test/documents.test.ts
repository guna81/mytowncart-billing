// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import {
  computeBill,
  creditLinesFromBill,
  effectiveToggles,
  isInterState,
  parseDocumentSettings,
  presetSettings,
} from "../src";

const billed = (id: number, qtyMilli: number, totalPaise: number, taxPaise: number) => ({
  id, itemId: 7, nameSnapshot: "x", qtyMilli, unitPricePaise: 10000, taxRateBp: 500, taxPaise, totalPaise, hsnCode: "",
});

describe("creditLinesFromBill", () => {
  it("refunds what was charged after a discount, not the list price", () => {
    const bill = computeBill(
      [{ itemId: 7, name: "x", qtyMilli: 1000, unitPricePaise: 10000, taxRateBp: 500, discountPaise: 2000 }],
      { pricesIncludeTax: true },
    );
    const [line] = creditLinesFromBill([{ ...billed(1, 1000, bill.totalPaise, bill.taxPaise) }], [], { 1: 1000 });
    expect(line!.totalPaise).toBe(8000);
  });

  it("adds back to the billed amount across several returns", () => {
    const line = billed(1, 3000, 10000, 475);
    const parts = [0, 1000, 2000].map(
      (done) => creditLinesFromBill([line], done ? [{ itemId: 7, qtyMilli: done }] : [], { 1: 1000 })[0]!,
    );
    expect(parts.reduce((s, p) => s + p.totalPaise, 0)).toBe(10000);
    expect(parts.reduce((s, p) => s + p.taxPaise, 0)).toBe(475);
  });

  it("never returns more than is left", () => {
    expect(creditLinesFromBill([billed(1, 1000, 100, 0)], [{ itemId: 7, qtyMilli: 1000 }], { 1: 1000 })).toEqual([]);
  });
});

describe("document settings", () => {
  it("falls back to defaults on damaged values", () => {
    expect(parseDocumentSettings("{not json")).toEqual(presetSettings("general"));
    const parsed = parseDocumentSettings(JSON.stringify({ paperWidth: 99, docs: { invoice: { template: "nope" } } }));
    expect(parsed.paperWidth).toBe(80);
    expect(parsed.docs.invoice.template).toBe("grid");
  });

  it("keeps GST-required fields on for a GST invoice only", () => {
    const s = presetSettings("general");
    s.docs.invoice.toggles.hsn = false;
    expect(effectiveToggles(s, "invoice", true).hsn).toBe(true);
    expect(effectiveToggles(s, "invoice", false).hsn).toBe(false);
  });

  it("a preset keeps the shop's payment details", () => {
    const base = { ...presetSettings("general"), upiId: "shop@bank", terms: "No returns" };
    const next = presetSettings("pharmacy", base);
    expect(next).toMatchObject({ upiId: "shop@bank", terms: "No returns", billFields: ["Patient", "Doctor"] });
  });

  it("is inter-state only when the buyer's state differs from the shop's", () => {
    expect(isInterState("33ABCDE1234F1Z5", "29")).toBe(true);
    expect(isInterState("33ABCDE1234F1Z5", "33")).toBe(false);
    expect(isInterState("", "29")).toBe(false);
  });
});
