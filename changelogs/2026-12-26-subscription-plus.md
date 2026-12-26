# 2026-12-26 — MyTownCart Plus Status Display

**Summary:** Parsed MyTownCart Plus subscription status and effective cloud backup retention limits from `/api/v1/integrations/me/` and displayed a non-blocking status badge in the connected store screen.

## Changes
- `packages/connector-mytowncart/src/index.ts`: Added `MarketplaceSubscriptionStatus` and optional `subscription` + backup retention fields on `MarketplaceProfile`.
- `packages/connector-mytowncart/src/myTownCart.ts`: Parsed `subscription` and `limits.backup_*` from `GET /me/` (backwards-compatible when omitted).
- `apps/web/src/screens/MyTownCartScreen.tsx`: Rendered non-blocking `MyTownCart Plus` / `Free plan` badge, expiry date, auto-renew indicator, and cloud backup retention window in the connected account card.
- `apps/web/src/store/appStore.ts`, `apps/web/src/components/Layout.tsx`, `apps/web/src/screens/SetupWizard.tsx`, `apps/web/src/lib/autoSync.ts`: Stored `subscriptionActive` from `/me/` and displayed a compact `Plus` / `Free` pill in the sidebar shop header across all screens.
