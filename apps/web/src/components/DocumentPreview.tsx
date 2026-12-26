// SPDX-License-Identifier: Apache-2.0
/** The real templates drawn with sample data, so a switch shows its effect at once. */
import { effectiveToggles, type DocType, type DocumentSettings } from "@mytowncart-billing/core";
import type { BillDetail, CreditNote, ShopProfile } from "@mytowncart-billing/storage";
import { buildBillView } from "../print/billView";
import { InvoiceDoc } from "../print/InvoiceTemplates";
import { ChallanDoc, CreditNoteDoc, PaymentReceiptDoc } from "../print/OtherDocs";
import type { Shop } from "../print/parts";
import { ReceiptDoc } from "../print/ReceiptDoc";
import { useAppStore } from "../store/appStore";

const WHEN = "2026-01-15T11:30:00+05:30";

function sampleBill(profile: ShopProfile | null, settings: DocumentSettings): BillDetail {
  const gst = Boolean(profile?.gstEnabled) && settings.gstScheme === "regular";
  return {
    id: 1, number: "INV-0001", fy: "2025-26", status: "active", customerId: null, customerName: "Sample Customer",
    subtotalPaise: gst ? 20000 : 23600, taxPaise: gst ? 3600 : 0, totalPaise: 23600, discountPaise: 1000,
    roundOffPaise: 0, notes: "", createdAt: WHEN, voidedAt: null, voidReason: null,
    snapshotJson: JSON.stringify({
      buyer: { name: "Sample Customer", phone: "90000 00000", address: "1 Sample Street", gstin: "33AABCS1429B1ZB" },
      consignee: { name: "Sample Site / Warehouse", phone: "90000 00001", address: "2 Industrial Estate", gstin: "33AABCS1429B1ZB" },
      dispatch: { deliveryNote: "DN-101", paymentTerms: "Immediate", dispatchedThrough: "Road", destination: "Trichy" },
      gstScheme: settings.gstScheme, cashier: "Owner", tenderedPaise: 25000,
      fields: settings.billFields.filter(Boolean).map((label) => ({ label, value: "—" })),
      lines: [{ unit: "pcs", mrpPaise: 13500, batchNo: "B12", expiryDate: "2027-05-31", serial: "SN-001", note: "10' x 4' : 2 Nos", attributes: { Brand: "Sample" } }],
    }),
    lines: [{
      id: 1, billId: 1, lineNo: 1, itemId: 1, nameSnapshot: "Sample item", qtyMilli: 2000, unitPricePaise: 12300,
      taxRateBp: gst ? 1800 : 0, taxPaise: gst ? 3600 : 0, totalPaise: 23600, discountPaise: 1000, hsnCode: "1234",
    }],
    payments: [{ id: 1, billId: 1, mode: "cash", amountPaise: 23600 }],
  };
}

export function DocumentPreview({ type, settings }: { type: DocType; settings: DocumentSettings }) {
  const profile = useAppStore((s) => s.profile);
  const logo = useAppStore((s) => s.shopLogo);
  const signature = useAppStore((s) => s.shopSignature);
  const seal = useAppStore((s) => s.shopSeal);
  const shop: Shop = { profile, settings, logo, signature, seal };
  const bill = sampleBill(profile, settings);
  const view = buildBillView(bill, profile, null);
  const on = effectiveToggles(settings, type, view.gst);
  const template = settings.docs[type].template;
  const narrow = type === "receipt" || template === "slip" || (type === "creditNote" && template === "simple");
  const creditNote: CreditNote = {
    id: 1, billId: 1, number: "CN-2025-26-0001", fy: "2025-26", reason: "Sample return", createdAt: WHEN,
    subtotalPaise: view.taxablePaise, taxPaise: bill.taxPaise, totalPaise: bill.totalPaise,
    lines: bill.lines.map((l) => ({ ...l, creditNoteId: 1 })),
  };

  return (
    <div className="overflow-auto rounded-lg bg-gray-100 p-3" data-testid="doc-preview">
      <div className={`mx-auto bg-white p-4 text-gray-900 shadow ${narrow ? (settings.paperWidth === 58 ? "w-[220px]" : "w-[300px]") : "w-[720px] [zoom:0.65]"}`}>
        {type === "receipt" ? (
          <ReceiptDoc bill={bill} view={view} shop={shop} on={on} template={template} />
        ) : type === "creditNote" ? (
          <CreditNoteDoc creditNote={creditNote} bill={bill} view={view} shop={shop} on={on} template={template} />
        ) : type === "challan" ? (
          <ChallanDoc bill={bill} view={view} shop={shop} on={on} template={template} />
        ) : type === "paymentReceipt" ? (
          <PaymentReceiptDoc
            payment={{ number: "RC-0001", customerName: "Sample Customer", amountPaise: 50000, mode: "cash", date: WHEN, balancePaise: 12000 }}
            shop={shop} on={on} template={template}
          />
        ) : (
          <InvoiceDoc bill={bill} view={view} shop={shop} on={on} template={template} proforma={type === "proforma"} />
        )}
      </div>
    </div>
  );
}
