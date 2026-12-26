# 2026-12-26 — Pending Payments & Dues Visibility

**Summary:** Added pending payment visibility across Customers, Dashboard, and Bills so shopkeepers can see outstanding customer dues and partial/credit bills at a glance.

## Changes

### Storage (`packages/storage`)
- [ledger.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/packages/storage/src/ledger.ts): Added `computeCustomerBalances` using the shared ledger rules (active bill credit minus customer payments minus credit notes applied to credit bills).
- [repository.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/packages/storage/src/repository.ts) & [types.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/packages/storage/src/types.ts): Added `getCustomerOutstandingBalances()` to `BillingRepository` and optional `creditPaise` to `BillSummary`.
- [memory.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/packages/storage/src/memory.ts) & [tauri.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/packages/storage/src/tauri.ts): Implemented batch `getCustomerOutstandingBalances()` (no N+1 queries) and populated `creditPaise` in `listBills()`.
- [memory.test.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/packages/storage/test/memory.test.ts): Added tests verifying batch outstanding balances across split bills, voided bills, customer payments, and credit notes, plus `listBills().creditPaise`.

### Web UI (`apps/web`)
- [CustomersScreen.tsx](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/apps/web/src/screens/CustomersScreen.tsx): Added an **Outstanding Balance** column, a **Pending dues** filter pill with count badge (also accessible via `/customers?pending=1`), a **Total pending** summary badge, and immediate balance refresh when recording a payment inside the Ledger dialog.
- [DashboardScreen.tsx](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/apps/web/src/screens/DashboardScreen.tsx): Added a **Pending Dues** card displaying total receivables, count of customers owing, top 5 owing customers, and a link to `/customers?pending=1`.
- [BillsScreen.tsx](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/apps/web/src/screens/BillsScreen.tsx): Added **All bills / Credit & partial** filter tabs and `Partial · ₹X credit` / `Credit` badges on active bills with credit portions.
- [en.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/apps/web/src/i18n/en.ts), [ta.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/apps/web/src/i18n/ta.ts), [hi.ts](file:///Users/guna/Desktop/Development/my-town-cart/mytowncart-billing/apps/web/src/i18n/hi.ts): Added English, Tamil, and Hindi translations for all new labels.

## Follow-ups
- None. Existing e2e selectors (`customer-ledger-*`, `dashboard-today-credit`, `bills-search`) remain intact.
