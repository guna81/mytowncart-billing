# 2026-12-26: B2B GST invoice details (consignee, dispatch, HSN summary, declaration)

Summary: Added the B2B GST invoice information requested by clients (consignee/ship-to, dispatch & reference fields, per-line description notes, separate HSN/SAC & unit columns, Rate Incl./Excl. of Tax, HSN-wise tax summary with tax amount in words, bank branch & SWIFT, declaration, jurisdiction, and computer-generated note) across settings, POS, and printed documents.

## Changes
- `packages/core/src/documents.ts`: Added `consignee`, `dispatchDetails`, `lineNote`, `rateInclTax`, and `computerGenerated` toggles; extended `BankDetails` (`branch`, `swift`), `DocumentSettings` (`declaration`, `jurisdiction`), `BillSnapshot` (`consignee`, `dispatch`), and `SnapshotLine` (`note`); added `gstStateLabel()`.
- `apps/web/src/print/billView.ts`: Computed `sellerState`, `buyerState`, `consignee`, `consigneeState`, `dispatch`, `rateExclPaise`, `rateInclPaise`, `note`, `hsnTaxRows`, and `totalTaxPaise`.
- `apps/web/src/print/parts.tsx`, `InvoiceTemplates.tsx`, `OtherDocs.tsx`, `ReceiptDoc.tsx`: Rendered state name & code under Seller/Consignee/Buyer, Consignee & Dispatch blocks, dedicated HSN/SAC, Unit (`per`), and Rate (Incl. of Tax) columns, multi-line item notes, HSN/SAC-wise tax summary table with Total row, `E. & O.E`, Tax Amount in words, Bank Branch/SWIFT, Declaration, Jurisdiction, and Computer-generated invoice footer.
- `apps/web/src/components/DocumentsPanel.tsx`, `DocumentPreview.tsx`: Added inputs for Bank Branch, SWIFT, Declaration, and Jurisdiction, plus sample B2B preview data.
- `apps/web/src/screens/PosScreen.tsx`: Added optional per-line description/dimension note input and collapsible Consignee (Ship to) and Dispatch & Reference sections when those toggles are enabled.
- `apps/web/src/i18n/{en,hi,ta}.ts`: Added English, Hindi, and Tamil labels for all new fields and toggles.
- `packages/core/test/documents.test.ts`, `apps/web/src/print/InvoiceTemplates.test.tsx`: Added unit tests covering settings persistence, HSN summary, rate incl./excl. tax, consignee, dispatch, and footer fields.

## Follow-ups
- Invoice number format remains `<prefix><0001>` (kept in sync with the desktop Rust formatter); FY continues to be printed separately on the invoice.

## Follow-up additions (same day)
- **Custom display units (`Sqft`, `Nos`, `ft`, `m`, `Box`, etc.)**:
  - Added `COMMON_UNITS`, `defaultUnitLabel`, `resolveUnitLabel`, `suggestedUnitKindForLabel` in `packages/core/src/quantity.ts`.
  - Added SQLite migration `0021_item_unit_label.sql` (`items.unit_label`) and wired `unitLabel` through `apps/desktop/src-tauri/src/{db,repo}.rs` and `packages/storage/src/{types,memory,tauri}.ts`.
  - Added `Display unit` input with datalist in `apps/web/src/screens/ItemFormScreen.tsx` (auto-switches `count` to decimal-capable `weight`/`volume` when a fractional unit like `Sqft` is chosen) and inline editable unit input per POS line in `apps/web/src/screens/PosScreen.tsx`.
- **Editable POS unit rate**: Made unit price editable per line in `apps/web/src/screens/PosScreen.tsx` (`pos-rate-*`) with live recomputation.
- **One-click B2B / Wholesale preset**: Added `"b2b"` preset in `packages/core/src/documents.ts` enabling consignee, dispatch details, line notes, rate incl. tax, computer-generated footer, and FY invoice suffix.
- **Custom invoice date & optional FY suffix (`NC-0488/26-27`)**:
  - Added `fyShortLabel` and optional `suffix` to `formatInvoiceNumber` (TS) and `format_invoice_number_with_suffix` (Rust), controlled by `DocumentSettings.invoiceFySuffix` in `DocumentsPanel.tsx`.
  - Added `Invoice date` date picker in `PosScreen.tsx` (`pos-invoice-date`), automatically computing the matching FY and `createdAt` timestamp.
