# 2026-12-27: Make billing.mytowncart.com/download/ canonical

Summary: Update canonical metadata, sitemap, and hosted app link so `https://billing.mytowncart.com/download/` is the primary billing download page.

## Changes
- `site/download/index.html`: Update `canonical`, `og:url`, `sitemap` link, and JSON-LD `url`/`downloadUrl` from `https://www.mytowncart.com/billing` to `https://billing.mytowncart.com/download/`.
- `site/sitemap.xml`: Add `https://billing.mytowncart.com/download/` to the billing site sitemap.
- `apps/web/src/lib/hosted/mode.ts`: Point `BILLING_LANDING_URL` to `https://billing.mytowncart.com/download/`.

## Follow-ups
- Push to `main` to deploy the updated site to Cloudflare Pages (pairs with the `/billing` 301 redirect in `my-town-cart`).
