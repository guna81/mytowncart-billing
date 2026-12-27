# Mobile UI fixes across billing app screens (2026-12-27)

Fixed mobile overflow, table clipping, and layout issues across the billing web app below 768px while keeping desktop layouts unchanged.

## Changes

- **LAN password gate** (`apps/web/src/components/LanGate.tsx`): Centered card layout with app branding header, lock icon, show/hide password toggle, focus ring, and styled error alert box.
- **Bills** (`apps/web/src/screens/BillsScreen.tsx`): Added a phone card list via `useIsPhone()` showing bill number, total, customer, date, status/credit badges, and view action.
- **Bill Detail** (`apps/web/src/screens/BillDetailScreen.tsx`): Replaced the 6-column line items table with phone cards, made the totals summary card full-width on phones, and allowed invoice print/template controls to wrap cleanly.
- **Items** (`apps/web/src/screens/ItemsScreen.tsx`): Organized mobile header actions into a clean full-width "+ New item" button and 2×2 utility grid, and replaced the `min-w-[56rem]` table with phone cards showing thumbnail, price, stock, barcode, badges, and Edit/Archive actions.
- **Customers** (`apps/web/src/screens/CustomersScreen.tsx`): Aligned header title and "Add customer" action on one row on phones, added a phone card list with balance, loyalty points pill, and Ledger/Edit/Delete actions, and stacked the ledger dialog summary strip cleanly on phones.
- **Stock** (`apps/web/src/screens/StockScreen.tsx`): Replaced the Current Stock and Expiring Batches tables with phone cards supporting inline expandable movement history and Adjust actions.
- **Physical Stock-Take & Audit** (`apps/web/src/screens/StockAuditScreen.tsx`): Made the audit/reorder tab switcher full-width on phones, replaced overflowing audit and reorder tables with phone cards featuring accessible physical count inputs and live variance badges, and docked the "Apply Discrepancies" bar cleanly above the mobile bottom tab bar.
- **Day-End Closing & Cash Drawer** (`apps/web/src/screens/DayEndScreen.tsx`): Switched the denomination counter to a single-column list on phones so note labels, count inputs, and subtotals never overflow or overlap, made header date/print controls fit cleanly, and added a phone card layout for past closures.
- **Categories, Suppliers, Purchases, Purchase Form, Users, Reports** (`CategoriesScreen.tsx`, `SuppliersScreen.tsx`, `PurchasesScreen.tsx`, `PurchaseFormScreen.tsx`, `UsersScreen.tsx`, `ReportsScreen.tsx`): Added `useIsPhone()` card layouts for wide tables (categories, suppliers, purchases, purchase line items, staff users, audit log, and profit & margins breakdown) and hid redundant desktop back links where `MobileBack` is shown.
- **Tests** (`apps/web/e2e/mobile.spec.ts`): Added mobile viewport regression assertions verifying zero horizontal overflow across all updated screens.

## Follow-ups

- None.
