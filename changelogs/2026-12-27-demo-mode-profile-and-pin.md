# 2026-12-27 — Demo mode auto-login, generic profile, and PIN hint

**Date:** 2026-12-27  
**Summary:** Fixed hosted "Try a demo" locking immediately on startup, replaced personal shop/owner names in demo seed data with generic demo names, and added a demo PIN hint inside the PIN lock modal.

## Changes

- `packages/storage/src/seed.ts`:
  - Exported `DEMO_OWNER_PIN` (`"1234"`) and `DEMO_CASHIER_PIN` (`"5678"`).
  - Renamed `DEMO_SHOP_PROFILE` from `"GKS Mobiles and Computer"` to `"Demo Electronics & Mobiles"` (and updated `receiptFooter`).
  - Renamed seeded demo users from `"Guna (Owner)"` / `"Rajesh (Cashier)"` to `"Demo Owner"` / `"Demo Cashier"`.
- `packages/storage/test/seed.test.ts`:
  - Updated expected demo shop profile name to `"Demo Electronics & Mobiles"`.
- `apps/web/src/components/hosted/HostedGate.tsx`:
  - Auto-signed in the seeded demo owner into `useAppStore` (`currentUser`, `loginRequired: true`, `isLocked: false`) during demo boot so users land directly on the POS screen instead of hitting Terminal Locked.
- `apps/web/src/components/DemoDataPanel.tsx`:
  - Auto-signed in the demo owner if no user is active after loading demo data from Settings.
- `apps/web/src/components/PinLockModal.tsx`:
  - Displayed a demo PIN hint banner inside the modal when `isDemo()` is true (`Owner: 1234 · Cashier: 5678`, or `Demo Owner PIN: 1234` for owner-only supervisor approvals).
- `apps/web/src/i18n/en.ts`, `apps/web/src/i18n/ta.ts`, `apps/web/src/i18n/hi.ts`:
  - Added localized strings `users.demo_pins_hint` and `users.demo_pin_owner_hint`.

## Verification

- `pnpm --filter @mytowncart-billing/storage typecheck && pnpm --filter @mytowncart-billing/web typecheck` — passed.
- `pnpm --filter @mytowncart-billing/storage test` — 58/58 passed.
- `pnpm --filter @mytowncart-billing/web test` — 332/332 passed.
