# 2026-12-25: Printed documents rebuilt (templates, switches, GST fixes)

Summary: two templates per document, on/off switches with shop-type presets, signature and seal images, new proforma / delivery challan / payment receipt, and fixes to money and GST on printed bills.

## Behaviour changes to tell users about
- The payment QR appears only after a UPI ID is entered (Settings > Documents). It was built from the phone number before. It is not printed on paid or void bills.
- A shop with GST off, or on the composition scheme, no longer charges tax on new bills.
- The "Classic" A4 invoice is replaced by "GST grid".

## Fixes
- Credit notes refund what was charged, not the list price, and cannot exceed it per item.
- Discount is no longer subtracted twice in the printed totals; CGST/SGST totals equal the line columns.
- GSTR-1: customer and HSN now reach the export (B2B was empty and every HSN was 9999 in the app); IGST, place of supply and units are reported.

## Changes
- `packages/core`: `documents.ts` (settings, presets, switches, bill snapshot), `creditLinesFromBill`, GSTR-1.
- `packages/storage`, `apps/desktop`: `bills.snapshot_json` (migration 0020), per-item refund cap, report data fields.
- `apps/web/src/print`: `billView.ts`, `parts.tsx`, `InvoiceTemplates.tsx`, `ReceiptDoc.tsx`, `OtherDocs.tsx`, `draft.ts`.
- `apps/web`: Documents settings panel with live preview, signature/seal upload, POS (serial numbers, extra bill fields, place of supply, proforma, buyer-details warning), challan on bill detail, payment receipt on customer payment, en/hi/ta strings.

## Known limits / follow-ups
- Nothing printed on real thermal or A4 printers.
- Hindi and Tamil strings need a native reader.
- Held bills do not keep serial numbers.
- Proforma is not saved; a challan is printed from a saved bill only.
- GSTR-1 has no separate B2C-large table.
- Two browser tests fail here and on the last commit: `stock-audit`, `ui-open-issues` (add item keyboard).

## Later the same day
- Printed dates use one format (`25 Dec 2026`) instead of the device locale.
- Compact receipt: quantity and price wrap together, not mid-way.
- Settings > Documents: each template button shows a small drawing of the layout.
