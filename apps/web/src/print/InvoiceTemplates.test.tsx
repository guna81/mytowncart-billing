// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act, type ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vitest";

import { computeBill, effectiveToggles, presetSettings, type BillSnapshot } from "@mytowncart-billing/core";
import type { ShopProfile } from "@mytowncart-billing/storage";
import { buildBillView } from "./billView";
import { draftBill } from "./draft";
import { InvoiceDoc } from "./InvoiceTemplates";
import type { Shop } from "./parts";
import { ReceiptDoc } from "./ReceiptDoc";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const profile: ShopProfile = {
  name: "Kaveri Mart", address: "12 MG Road, Madurai", phone: "9876543210", gstin: "33ABCDE1234F1Z5",
  gstEnabled: true, pricesIncludeTax: true, invoicePrefix: "INV-", receiptFooter: "Visit again!",
  lowStockThresholdMilli: 0, updatedAt: "",
};

const settings = { ...presetSettings("general"), upiId: "kaveri@bank" };

function makeBill(snapshot: BillSnapshot = {}, paid: "cash" | "credit" = "cash") {
  const line = { itemId: 1, name: "Coffee", qtyMilli: 1000, unitPricePaise: 100, taxRateBp: 500, discountPaise: 0 };
  const computed = computeBill([line, { ...line, itemId: 2 }, { ...line, itemId: 3 }], { pricesIncludeTax: false });
  const bill = draftBill(computed, snapshot, null);
  bill.payments = [{ id: 1, billId: 0, mode: paid, amountPaise: bill.totalPaise }];
  return bill;
}

const shop: Shop = { profile, settings, signature: "data:sig", seal: "data:seal" };

function html(node: ReactElement): HTMLElement {
  const el = document.createElement("div");
  const root = createRoot(el);
  act(() => root.render(node));
  const copy = el.cloneNode(true) as HTMLElement;
  act(() => root.unmount());
  return copy;
}

describe("buildBillView", () => {
  it("totals match the line columns and add up to the bill total", () => {
    const bill = makeBill();
    const view = buildBillView(bill, profile, null);
    expect(view.cgstPaise).toBe(view.lines.reduce((s, l) => s + l.cgstPaise, 0));
    expect(view.sgstPaise).toBe(view.lines.reduce((s, l) => s + l.sgstPaise, 0));
    expect(view.taxablePaise + view.cgstPaise + view.sgstPaise + view.roundOffPaise).toBe(bill.totalPaise);
  });

  it("charges IGST when the place of supply is another state", () => {
    const view = buildBillView(makeBill({ placeOfSupply: "29" }), profile, null);
    expect(view).toMatchObject({ interState: true, cgstPaise: 0, sgstPaise: 0, igstPaise: 15 });
  });

  it("shows no GST on a composition bill", () => {
    expect(buildBillView(makeBill({ gstScheme: "composition" }), profile, null).gst).toBe(false);
  });
});

describe.each(["classic", "modern", "grid"])("%s invoice", (template) => {
  const render = (s: Shop) => {
    const bill = makeBill();
    const view = buildBillView(bill, profile, null);
    return html(<InvoiceDoc bill={bill} view={view} shop={s} on={effectiveToggles(s.settings, "invoice", true)} template={template} />);
  };

  it("renders with its template test id", () => {
    expect(render(shop).querySelector(`[data-testid="invoice-template-${template}"]`)).not.toBeNull();
  });

  it("prints signature and seal, and drops them when switched off", () => {
    expect(render(shop).querySelectorAll('[data-testid="signature-images"] img')).toHaveLength(2);
    const off = structuredClone(settings);
    off.docs.invoice.toggles.signature = false;
    off.docs.invoice.toggles.seal = false;
    expect(render({ ...shop, settings: off }).querySelector('[data-testid="signature-images"]')).toBeNull();
  });

  it("prints consignee, dispatch details, line notes, rate incl. tax, HSN summary, bank branch/SWIFT, declaration, and jurisdiction", () => {
    const richSettings = structuredClone(settings);
    richSettings.bank = {
      accountName: "NEW CRAFT TRICHY",
      bankName: "INDIAN BANK",
      accountNumber: "6222789634",
      ifsc: "IDIB000T027",
      branch: "TRICHY CANTONMENT",
      swift: "IDIBINBB",
    };
    richSettings.declaration = "We declare that this invoice shows the actual price of the goods described.";
    richSettings.jurisdiction = "SUBJECT TO TRICHY JURISDICTION";
    richSettings.docs.invoice.toggles.consignee = true;
    richSettings.docs.invoice.toggles.dispatchDetails = true;
    richSettings.docs.invoice.toggles.lineNote = true;
    richSettings.docs.invoice.toggles.rateInclTax = true;
    richSettings.docs.invoice.toggles.computerGenerated = true;

    const computed = computeBill(
      [
        { itemId: 1, name: "Hpl Sheet", hsnCode: "48239019", qtyMilli: 170720, unitPricePaise: 31000, taxRateBp: 1800, discountPaise: 0 },
        { itemId: 2, name: "Ss Pipes", hsnCode: "73064000", qtyMilli: 155600, unitPricePaise: 29500, taxRateBp: 1800, discountPaise: 0 },
      ],
      { pricesIncludeTax: true },
    );
    const bill = draftBill(
      computed,
      {
        buyer: { name: "Jeyaram Steel Craft", gstin: "33ESPPM4716N1Z4", address: "Manaparai" },
        consignee: { name: "Jeyaram Site", gstin: "33ESPPM4716N1Z4", address: "Trichy" },
        dispatch: { deliveryNote: "DN-488", dispatchedThrough: "Lorry", destination: "Manaparai" },
        lines: [
          { unit: "Sqft", note: "7772: 10' x 4 1/4' : 3 Nos" },
          { unit: "kg" },
        ],
      },
      null,
    );
    const view = buildBillView(bill, profile, null);
    const dom = html(
      <InvoiceDoc
        bill={bill}
        view={view}
        shop={{ ...shop, settings: richSettings }}
        on={effectiveToggles(richSettings, "invoice", true)}
        template={template}
      />,
    );
    const text = dom.textContent ?? "";
    expect(text).toContain("Tamil Nadu, Code : 33");
    expect(text).toContain("Consignee (Ship to)");
    expect(text).toContain("Jeyaram Site");
    expect(text).toContain("DN-488");
    expect(text).toContain("Lorry");
    expect(text).toContain("7772: 10' x 4 1/4' : 3 Nos");
    expect(text).toContain("Rate (Incl. of Tax)");
    expect(text).toContain("310.00");
    expect(text).toContain("262.71");
    expect(text).toContain("E. & O.E");
    expect(dom.querySelector('[data-testid="hsn-tax-summary"]')?.textContent).toContain("48239019");
    expect(dom.querySelector('[data-testid="hsn-tax-summary"]')?.textContent).toContain("73064000");
    expect(text).toContain("Tax Amount (in words)");
    expect(text).toContain("TRICHY CANTONMENT");
    expect(text).toContain("IDIBINBB");
    expect(text).toContain("We declare that this invoice shows the actual price");
    expect(text).toContain("SUBJECT TO TRICHY JURISDICTION");
    expect(text).toContain("This is a Computer Generated Invoice");
  });
});

describe.each(["compact", "detailed"])("%s receipt", (template) => {
  const render = (paid: "cash" | "credit") => {
    const bill = makeBill({}, paid);
    return html(
      <ReceiptDoc bill={bill} view={buildBillView(bill, profile, null)} shop={shop} on={effectiveToggles(settings, "receipt", true)} template={template} />,
    );
  };

  it("is titled as a tax invoice", () => {
    expect(render("cash").textContent).toContain("Tax Invoice");
  });

  it("has no payment QR once the bill is paid", () => {
    const paid = render("cash");
    expect(paid.querySelector('[data-testid="upi-qr-code"]')).toBeNull();
    expect(paid.textContent).not.toContain("@upi");
  });
});
