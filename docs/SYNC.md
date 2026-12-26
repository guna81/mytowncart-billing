# Marketplace sync (B2 + B5)

How local data reaches MyTownCart and how the marketplace reaches back. The
decision log entries that this implements are `DECISIONS.md` B3-1, B5-1 and
B4-2; the connector contract is `packages/connector-mytowncart/src/index.ts`.

## Connection

The seller opens **MyTownCart**, clicks *Connect*, and the app shows a
device-code panel:

1. The app POSTs to create a connect session and displays a user code plus a
   link to `mytowncart.com`.
2. The seller approves on the website while signed in.
3. The app polls until a `ConnectionToken` arrives and stores it:
   - desktop: OS keychain, key `mytowncart.integration`;
   - browser dev: module memory only.

Scopes requested: `catalog`, `stock`, `orders` (`CONNECT_SCOPES`). Revoking
on the website leads to `unauthorized` / `expired_token` on the next call,
which clears the connection and asks the seller to reconnect.

**Never** put the token in SQLite, `localStorage`, a log, or a diagnostics
event. `redact()` drops token-shaped strings before an event is recorded.

## Reading the comparison

`reconcile()` in `packages/core/src/sync.ts` compares linked local items with
the last successfully read remote values, producing stock, price and availability
differences. A difference is not proof of its cause or of an unconsumed feed event.
"Local wins" is the default answer for each row (BR5); the seller can also choose
the remote value.

Stock decisions use the conditional stock protocol described below, not catalog
republishing. Price and visibility decisions retain the metadata reconciliation
path. A catalog snapshot is only a display aid, not a stock revision guarantee.

## What is sent, and when

| Data | Trigger | Sent |
|---|---|---|
| Catalog (item changes) | *Publish* on the MyTownCart screen | name, barcode, price, MRP, stock, category mapping, visibility |
| Photos | *Upload photos* (pending list) | the stored JPEG/PNG/WebP bytes, as the main image |
| Stock deltas | bounded sync runs | immutable, ordered whole-unit source movements |
| Stock feed | periodic and manual sync runs, by cursor | nothing (read only) |

No bills, customers, addresses or payment details are ever sent.

## Stock push: the outbox

Every sale, void and adjustment on a remote-linked item also writes an
`outbox` row in the same transaction as the ledger movement
(`bill:<billId>:<movementId>` or `adj:<movementId>`). The outbox is the source
of truth for "what the marketplace still needs to hear".

- **Reasons:** sales, voids, adjustments, purchases and returns can enqueue
  movements. Each source keeps its reason; the connector maps `sale` to backend
  `pos_sale`. Opening stock and imports are not enqueued as movements.
- **Whole units only.** A delta that is not a multiple of 1000 thousandths
  (e.g. a by-weight correction) stays local. Pushing a truncated number would
  look like a real sale online. The Rust `enqueue_movement` and the memory
  adapter both apply this rule.
- **Ordered delivery & batching.** One persisted delivery owns one exact source row.
  Sale/void pairs are not netted: their order matters when stock clamps at zero.
  An unresolved predecessor blocks later movements for that item, not other items.
  Eligible movements across distinct items are batched into a single `POST /stock/`
  request (up to `bulkMax`) per round while preserving strict per-item ordering.
- **Stable idempotency.** Payload and key are persisted before network I/O and
  reused after a lost response, restart or expired claim. Claim tokens fence local
  settlement; they do not cancel an already dispatched HTTP request. Backend
  duplicate checks and version-2 generation fences protect remote mutations.
- **Backoff.** Retry scheduling preserves the stored payload and source boundary.
  Attempts use exponential backoff, capped at 30 minutes; later sales cannot be
  folded into an uncertain delivery. Each run is bounded.
- **Settlement.** A matching claim atomically acknowledges the delivery and exact
  source. Permanent errors and unknown/clamped outcomes remain visible for review
  rather than being blindly replayed or discarded.
- **Quarantine.** Clamped deliveries or unrecoverable delivery errors quarantine
  the outbox row (`status = 'quarantined'`) with `quarantine_reason` recorded for review.

## Stock pull

`connector.pullStock(cursor)` returns movements made online (online orders
cancel sales, order cancellations restock, remote adjustments) plus
`nextCursor`. The app applies each batch through
`applyStockPull(expectedCursor, nextCursor, moves)`:

- the captured starting cursor must still match; concurrent stale pages are
  rejected for a later retry;
- the cursor and the movements are **one transaction** — a crash either
  applies both or neither;
- each move becomes a movement with
  `reason = online_order | order_cancel | remote_adjustment` and
  `ref_type = remote`;
- unknown external ids are reported back and skipped.

The pull loop stops at the final page or its page cap. When immediate
continuation is unavailable, it persists the cursor and resumes after pacing.
Stock synchronization uses a transactional sequence, epoch and bounded
committed watermark; every backend stock writer participates in the same lock order.
A new epoch requires an explicit baseline/bootstrap. A reconciled item's
movements through its snapshot watermark are suppressed locally, while other
items' movements still apply. Baseline suppression and cursor advancement are
transactional.

## Billing catalogs

Offline-only Billing uses its own items. When a shop is signed in, Billing uses a local
copy of that shop's MyTownCart catalog. The connection is cached so a running app can
continue billing offline. Sales and stock adjustments queue locally and resume
after reconnecting. Connected devices apply stock movements from other devices
and exclude their own movements from the feed.

**Pulling is automatic; publishing is always manual.**

- *Pull:* MyTownCart listings (including products made in the seller app) are
  imported automatically on start, on reconnect, when the window regains focus
  and at least every 5 minutes. Imports keep the listing's barcode and MRP.
  MyTownCart provides the name, price and description for linked items, unless
  the item was edited in Billing (see *Editing a linked item* below).
- *Publish:* every item made in Billing, signed in or not, starts as
  **Local only**. Only the owner's **Items → Publish**, or **Save in Billing &
  MyTownCart** in the item form, queues it; the next sync (or reconnect, if
  offline) creates it on MyTownCart as a **hidden** listing, then uploads the
  item's photos in the same sync; the first photo makes it live. An item with
  no photo stays hidden, because MyTownCart shows nothing without a photo. An item needs
  a mapped marketplace category before it can be created.

**Editing a linked item.** The item form has two save buttons for the owner
when signed in:

- **Save in Billing** changes the item here only. If the name, price or
  description changed, Billing keeps its own values for that item from then on:
  the pull no longer copies MyTownCart's name, price or description over them.
  The Items list marks it **Billing-only changes**.
- **Save in Billing & MyTownCart** saves here and sends the name, price, MRP,
  barcode and description to the existing listing at the next sync (right away
  when online). Stock is never sent this way. Until the send succeeds the pull
  leaves those fields alone, so an edit made offline is kept; the Items list
  shows **Sending changes…** or MyTownCart's error. After a successful send the
  item goes back to following MyTownCart.
  Photos that MyTownCart doesn't have yet are uploaded too. As on MyTownCart,
  the first photo of a listing that was hidden for having none makes it
  visible; a listing that already had photos keeps its Show/Hide setting.

Both are remembered in the app setting `catalog.billing_edits`. The MyTownCart
category, removing photos there, and grouped variants are still edited in
MyTownCart.

If MyTownCart rejects the saved session and it cannot be renewed (including during
a hosted background cloud backup), the sidebar shows **MyTownCart: sign in again**
without force-reloading active POS tabs. Billing keeps working from the cached
catalog and keeps queued work until the seller signs in again.

Restoring a desktop or hosted cloud backup clears the saved `catalog.device` ID so
a restored copy on another device mints its own `device_id` and never echo-suppresses
the original device's stock movements.

The background process still uses durable stock delivery and recovery records.
The Billing screen no longer offers per-field decisions.

## Reconcile

`SyncPanel` lists `listReconcileRows()`: price differences, stock
differences, items that vanished remotely (`missing_remote`) and items still
active remotely although deactivated locally (`remote_inactive`). For each
row the seller picks:

- **Local wins** for stock uses an explicit backend absolute-set operation with
  expected remote revision, item identity, epoch and generation. Ordinary catalog
  publication cannot perform this stock decision.
- **Pull** for stock establishes a coherent remote baseline and records a local
  adjustment. The selected item's earlier feed movements are suppressed through
  the returned watermark, preventing a represented online order being deducted
  again. Other items' movements remain eligible.

Stock intent is persisted before the request, including its immutable operation
key and local source boundary. Lost responses recover the same operation rather
than sending a new set. Local settlement is atomic with baseline and exact-source
resolution; later sales must be preserved, never overwritten. Backend revision
conflicts require a fresh explicit decision. Generation fences reject stale
requests dispatched before the resolution. If rebasing later local sales onto a
lower remote baseline would produce negative stock, settlement fails closed and
retains the immutable committed result in a needs-review record. The seller can
explicitly approve a reasoned, linked recovery decision with a zero baseline.
That child operation captures a new local source boundary and fresh remote
conditions; it does not replace or rekey the original operation. Its successful
local settlement absorbs only the captured sources, preserves later sales and
records the shortage correction separately. A further negative rebase requires
another explicit linked review. The original shortage is historical evidence;
the approved shortage is recalculated against current stock when the child is
captured. Even if subsequent purchases cover that historical shortage, choosing
this action is still an explicit **new zero baseline**, not a promise to retain
current stock or an automatic retry of the old local settlement. A correction is
never silently clamped or queued behind sales that would exhaust the old remote baseline. Do not discard the
original operation or retry its request with a new key.

Before the first stock feed pull, explicitly bootstrap all linked items using the
chosen local or marketplace stock baseline. Partial bootstrap remains visible and
resumable; the global cursor changes epoch only after all linked items are covered.
Only items with a marketplace link (a remote product or variant id) are
bootstrapped; a `local_only` item that merely carries a content hash is skipped,
because the marketplace answers `unknown_item` (404) for the whole snapshot batch
if any requested id is not linked. The setup buttons ask for confirmation through
the native Tauri dialog (`confirmAction` in `lib/shell.ts`; `window.confirm` is
replaced by an async stub in the desktop shell and cannot be used for this), and
setup progress and errors are shown on the Settings tab under the buttons. The
Audited stock recovery form appears only when an item needing review exists;
completed baselines show as history only.

Every stock push carries the item's epoch, variant and generation from its last snapshot; a push without a current fence is rejected by the marketplace.

Metadata differences use `remote.seen`, refreshed on sync and ignored after seven
days, plus a fresh preflight. Price/availability operations are not blocked by
unrelated pending stock; a metadata preflight is not a distributed lock.

## Online orders

Billing does not list online orders. Fulfilment stays in the MyTownCart seller
app; billing only keeps the stock effect (through the stock pull). The old
`remote_orders` cache and `pullOrders` were removed (migration 0013).

## Scheduling

Auto-sync is opt-in and runs from the application root, not only while the
Sync panel is open. The stock-poll interval is configurable to 2, 5 or 15
minutes (default 2). Local changes request a debounced stock push; they do not
trigger a full catalog read. Full catalog and photo work runs on startup and
at the first periodic tick at least 15 minutes after the last successful full
run; failures and the selected interval can make this longer. *Sync now* runs
a full sync. The last outcome is stored as `sync.last` in `app_settings`.

## Rate limit and common messages

`GET stock/` and `GET orders/` are normally paced per token (120 seconds by
default); *Sync now* sends `force=1` for stock pulls. The server provides a
bounded continuation for a multi-page stock pull; without a grant, Billing
saves each page's cursor and resumes after the poll interval. A 429 is displayed
as waiting and retried using the server's `Retry-After` when available.
The saved `sync.auto_enabled`, `sync.details_enabled`, and `sync.list_enabled`
preferences are persisted across restarts and control background auto-sync,
detail pulls, and imports from MyTownCart.
The desktop window runs marketplace sync: the LAN host does not expose all commands needed for a browser
client to complete a sync. See `LAN.md` for the supported LAN workflows.

Desktop webviews share a process-local sync/reconciliation lock; a stuck owner
requires application restart. This lock is only an optimization. Durable database
claims, immutable keys, local transactions and backend generation fences provide
the operation-level protections; a mutex alone cannot fence another process or an
already dispatched request.

**Rollout and verification:** Migration 0016 adds shortage recovery schema and linked
recovery decisions. PostgreSQL concurrency and migration tests must pass before
claiming production readiness. Passing mocked, memory or SQLite tests is not
proof of the remote transaction guarantees.

## Failure rules

- **Never block the sale.** Local bills and movements are written first.
- **Network errors** never lose data; the outbox keeps the rows.
- **Bad tokens** stop the run and ask for a reconnect.
- **Unexpected remote data** (unknown item, malformed move) is skipped and
  listed as a problem for the seller, not retried forever.
- **Browser build**: `syncAvailable()` is false; the panel explains that sync
  needs the desktop app.
