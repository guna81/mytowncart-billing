// SPDX-License-Identifier: Apache-2.0
/**
 * Hosted web app (D13): sign-in is mandatory, data survives a reload
 * (IndexedDB), backups are encrypted before upload, and a fresh browser
 * restores the shop on sign-in (managed key) or with the seller's own
 * recovery key (private mode).
 */
import { createHash } from "node:crypto";
import { expect, test, type BrowserContext, type Page, type Route } from "@playwright/test";

const API = "http://localhost:9000";
const SCOPES = ["products:write", "stock:write", "stock:read", "orders:read", "backups:write"];

interface Stored {
  id: string;
  bytes: Buffer;
  meta: Record<string, unknown>;
  createdAt: string;
}

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "*",
  "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
};

function json(route: Route, body: unknown, status = 200) {
  return route.fulfill({ status, contentType: "application/json", headers: cors, body: JSON.stringify(body) });
}

function wire(b: Stored) {
  return {
    id: b.id, size_bytes: b.bytes.length, sha256: b.meta.sha256, app_version: b.meta.app_version,
    schema_version: b.meta.schema_version, crypto_params: b.meta.crypto_params, created_at: b.createdAt,
  };
}

/** A fake MyTownCart: OAuth 2.1 + PKCE flow + backups, shared across browser contexts. */
function fakeServer() {
  const backups: Stored[] = [];
  const pending = new Map<string, Record<string, unknown>>();
  const uploads: Buffer[] = [];
  const backupOwners = new Map<string, string>();
  const drafts: Record<string, unknown>[] = [];
  const keySetting: { mode: string | null; key: string | null } = { mode: null, key: null };
  const oauthClients = new Map<string, { redirectUris: string[] }>();
  const oauthCodes = new Map<string, { clientId: string; redirectUri: string; challenge: string; scope: string }>();
  let n = 0;
  let clientSeq = 0;
  let codeSeq = 0;

  let sellerId = "s1";

  async function install(context: BrowserContext) {
    await context.route(`${API}/**`, async (route) => {
      const req = route.request();
      const url = new URL(req.url());
      const path = url.pathname.replace("/api/v1/integrations", "");
      const method = req.method();
      const authenticatedShop = req.headers().authorization === "Bearer mtc_s2" ? "s2" : "s1";
      if (method === "OPTIONS") return route.fulfill({ status: 204, headers: cors });
      if (path === "/oauth/register/" && method === "POST") {
        const body = req.postDataJSON() as { redirect_uris: string[] };
        const clientId = `client-${++clientSeq}`;
        oauthClients.set(clientId, { redirectUris: body.redirect_uris });
        return json(route, { client_id: clientId, redirect_uris: body.redirect_uris }, 201);
      }
      if (path === "/oauth/authorize/" && method === "GET") {
        const clientId = url.searchParams.get("client_id") ?? "";
        const redirectUri = url.searchParams.get("redirect_uri") ?? "";
        const state = url.searchParams.get("state") ?? "";
        const challenge = url.searchParams.get("code_challenge") ?? "";
        const methodParam = url.searchParams.get("code_challenge_method") ?? "";
        const scope = url.searchParams.get("scope") ?? "";
        const client = oauthClients.get(clientId);
        expect(client?.redirectUris).toContain(redirectUri);
        expect(methodParam).toBe("S256");
        expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
        const code = `auth-code-${++codeSeq}`;
        oauthCodes.set(code, { clientId, redirectUri, challenge, scope });
        const back = new URL(redirectUri);
        back.searchParams.set("code", code);
        if (state) back.searchParams.set("state", state);
        return route.fulfill({ status: 302, headers: { Location: back.toString() } });
      }
      if (path === "/oauth/token/" && method === "POST") {
        const body = req.postDataJSON() as {
          grant_type: string;
          client_id: string;
          code?: string;
          redirect_uri?: string;
          code_verifier?: string;
        };
        if (body.grant_type === "authorization_code") {
          const auth = oauthCodes.get(body.code ?? "");
          expect(auth).toBeTruthy();
          expect(auth!.clientId).toBe(body.client_id);
          expect(auth!.redirectUri).toBe(body.redirect_uri);
          const expectedChallenge = createHash("sha256")
            .update(body.code_verifier ?? "")
            .digest("base64url");
          expect(expectedChallenge).toBe(auth!.challenge);
          oauthCodes.delete(body.code ?? "");
          return json(route, {
            access_token: sellerId === "s2" ? "mtc_s2" : "mtc_test",
            token_type: "Bearer",
            expires_in: 3600,
            refresh_token: "mtr_test",
            scope: SCOPES.join(" "),
          });
        }
        return json(route, { error: "unsupported_grant_type" }, 400);
      }
      if (path === "/oauth/revoke/" && method === "POST") {
        return json(route, {}, 200);
      }
      if (path === "/me/") {
        return json(route, {
          seller: {
            id: authenticatedShop,
            name: authenticatedShop === "s1" ? "Test Kirana" : "Second shop",
            is_approved: true,
            phone: "9876543210",
            address: "12 MG Road, Chennai",
            image_url: null,
          },
          scopes: SCOPES,
          api_version: "v1",
          min_billing_app_version: "0.0.1",
          limits: { bulk_max_items: 100, image_max_bytes: 5242880, min_poll_interval: 120, backup_max_bytes: 52428800 },
        });
      }
      if (path === "/api/v1/products/categories/") {
        return json(route, { results: [{ id: "category-1", name: "Snacks", parent: null, is_active: true }], next: null });
      }
      if (path === "/products/" && method === "GET") return json(route, { results: [], next: null });
      if (path === "/products/bulk-upsert/" && method === "POST") {
        const { items } = req.postDataJSON() as { items: Record<string, unknown>[] };
        drafts.push(...items);
        return json(route, { results: items.map((item) => ({
          external_id: item.external_id, product_id: "product-1", variant_id: "variant-1",
          status: "created", visible: false, error: null,
        })) });
      }
      if (path === "/stock/snapshot/") {
        const { external_ids } = req.postDataJSON() as { external_ids: string[] };
        return json(route, { epoch: "epoch", watermark: 1, items: external_ids.map((external_id) => ({
          external_id, variant_id: "variant-1", stock: 0, revision: 1, generation: 1,
        })) });
      }
      if (path === "/stock/" && method === "GET") {
        return json(route, { epoch: "epoch", watermark: 1, next_cursor: 1, movements: [], has_more: false });
      }
      if (path === "/backups/key/" && method === "GET") {
        if (keySetting.mode === null) return json(route, { code: "no_key", message: "No backup key yet." }, 404);
        return json(route, keySetting.mode === "managed" ? keySetting : { mode: "private" });
      }
      if (path === "/backups/key/" && method === "PUT") {
        const body = req.postDataJSON() as { mode: string; key?: string; replace?: boolean };
        const same = keySetting.mode === body.mode && (body.mode === "private" || keySetting.key === body.key);
        if (keySetting.mode !== null && !body.replace && !same) {
          return json(route, { code: "key_exists", mode: keySetting.mode, message: "exists" }, 409);
        }
        keySetting.mode = body.mode;
        keySetting.key = body.mode === "managed" ? body.key! : null;
        return json(route, { mode: body.mode });
      }
      if (path === "/backups/" && method === "GET") {
        return json(route, { results: [...backups].reverse().filter((backup) => backupOwners.get(backup.id) === authenticatedShop).map(wire) });
      }
      if (path === "/backups/" && method === "POST") {
        const id = `b${++n}`;
        pending.set(id, req.postDataJSON() as Record<string, unknown>);
        return json(route, { id, upload_url: `${API}/api/v1/integrations/backups/${id}/blob/`, upload_method: "PUT" }, 201);
      }
      const blob = path.match(/^\/backups\/(b\d+)\/blob\/$/);
      if (blob && method === "PUT") {
        const bytes = req.postDataBuffer() ?? Buffer.alloc(0);
        uploads.push(bytes);
        const meta = pending.get(blob[1]!)!;
        expect(req.headers()["authorization"]).toBe("Bearer mtc_test");
        expect(bytes.length).toBe(meta.size_bytes);
        const stored = { id: blob[1]!, bytes, meta, createdAt: new Date().toISOString() };
        backups.push(stored);
        backupOwners.set(stored.id, authenticatedShop);
        return json(route, wire(stored));
      }
      if (blob && method === "GET") {
        const found = backups.find((b) => b.id === blob[1]);
        return route.fulfill({ status: 200, contentType: "application/octet-stream", headers: cors, body: found!.bytes });
      }
      if (url.pathname.startsWith("/seller/connect")) {
        return route.fulfill({ status: 200, contentType: "text/html", body: "<p>approve</p>" });
      }
      return json(route, { message: "not mocked", code: "not_found" }, 404);
    });
  }

  return { useShop(id: string) { sellerId = id; }, install, backups, uploads, keySetting, drafts };
}

async function signIn(page: Page) {
  await page.goto("/");
  await expect(page.getByTestId("hosted-brand-logo")).toBeVisible();
  await page.getByTestId("hosted-signin").click();
  // OAuth redirects back and lands straight on POS (or restore) using the MyTownCart profile.
}

async function backUpFromSettings(page: Page) {
  await page.goto("/#/settings?tab=system");
  await page.getByTestId("hosted-backup-now").click();
  await expect(page.getByTestId("hosted-last-backup")).not.toHaveText(/Not backed up/);
}

test("sign in, bill, back up encrypted, reload, and restore automatically in a fresh browser", async ({ browser }) => {
  const server = fakeServer();

  // --- First browser: new shop seeded from MyTownCart profile (no setup wizard) ---
  const first = await browser.newContext();
  await server.install(first);
  const page = await first.newPage();
  await signIn(page);
  await expect(page.getByTestId("pos-scan")).toBeVisible();
  await expect(page.getByTestId("setup-shop-name")).toHaveCount(0);
  await expect(page.getByTestId("hosted-key-setup")).toHaveCount(0);
  // MyTownCart now keeps the shop's key.
  expect(server.keySetting.mode).toBe("managed");

  // Data is in IndexedDB: a reload goes straight back to the shop.
  await page.reload();
  await expect(page.getByTestId("pos-scan")).toBeVisible();

  await backUpFromSettings(page);
  expect(server.backups).toHaveLength(1);
  // The backup itself is ciphertext.
  expect(server.uploads[0]!.includes(Buffer.from("Test Kirana"))).toBe(false);
  expect(server.uploads[0]!.subarray(0, 5).toString()).toBe("MTCB1");

  // A second tab in the same browser works concurrently without overwriting data.
  const second = await first.newPage();
  await second.goto("/");
  await expect(second.getByTestId("pos-scan")).toBeVisible();
  await second.goto("/#/categories");
  await second.getByTestId("category-add-btn").click();
  await second.getByTestId("category-modal-name").fill("Tab Two Category");
  await second.getByTestId("category-modal-save").click();
  await expect(second.locator("body")).toContainText("Tab Two Category");
  // Tab 1 sees Tab 2's write without losing existing shop data.
  await page.goto("/#/categories");
  await expect(page.locator("body")).toContainText("Tab Two Category");
  await first.close();

  // --- Fresh browser: signing in brings the shop back ----------------------
  const fresh = await browser.newContext();
  await server.install(fresh);
  const page2 = await fresh.newPage();
  await signIn(page2);
  await expect(page2.getByTestId("pos-scan")).toBeVisible();
  await page2.goto("/#/settings");
  await expect(page2.locator("body")).toContainText("Test Kirana");
  await fresh.close();
});

test("private mode: the seller keeps the key and restores with it", async ({ browser }) => {
  const server = fakeServer();

  const first = await browser.newContext();
  await server.install(first);
  const page = await first.newPage();
  await signIn(page);
  await expect(page.getByTestId("pos-scan")).toBeVisible();

  await page.goto("/#/settings?tab=system");
  await page.getByTestId("hosted-use-private").click();
  const keyBox = page.getByTestId("hosted-key");
  await expect(keyBox).toBeVisible();
  const key = (await keyBox.textContent())!.trim();
  expect(key).toMatch(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
  await page.getByTestId("hosted-key-confirm").fill(key);
  await page.getByTestId("hosted-key-ack").check();
  await page.getByTestId("hosted-key-continue").click();
  await expect(page.getByTestId("hosted-use-managed")).toBeVisible();
  // The server's copy is gone.
  expect(server.keySetting).toEqual({ mode: "private", key: null });
  await page.getByTestId("hosted-backup-now").click();
  await expect.poll(() => server.backups.length).toBeGreaterThan(0);
  await first.close();

  const fresh = await browser.newContext();
  await server.install(fresh);
  const page2 = await fresh.newPage();
  await signIn(page2);
  await expect(page2.getByTestId("hosted-restore")).toBeVisible();

  await page2.getByTestId("hosted-restore-key").fill("AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA");
  await page2.getByTestId("hosted-restore").click();
  await expect(page2.getByTestId("hosted-restore-error")).toContainText(/does not open/);

  await page2.getByTestId("hosted-restore-key").fill(key.toLowerCase());
  await page2.getByTestId("hosted-restore").click();
  await expect(page2.getByTestId("pos-scan")).toBeVisible();
  await page2.goto("/#/settings");
  await expect(page2.locator("body")).toContainText("Test Kirana");
  await expect(page2.locator("body")).toContainText("12 MG Road, Chennai");
  await page2.getByTestId("settings-tab-system").click();
  await expect(page2.getByTestId("hosted-use-managed")).toBeVisible();
  await fresh.close();
});

test("demo mode needs no sign-in and keeps nothing", async ({ page }) => {
  await page.goto("/");
  await page.getByTestId("hosted-demo").click();
  await expect(page.getByTestId("hosted-demo-banner")).toBeVisible();
  await expect(page.getByTestId("pos-scan")).toBeVisible();
  await page.getByRole("button", { name: "Exit demo" }).click();
  await expect(page.getByTestId("hosted-signin")).toBeVisible();
});


test("an item saved offline stays local after reconnect until the owner publishes it", async ({ browser }) => {
  const server = fakeServer();
  const context = await browser.newContext();
  await server.install(context);
  const page = await context.newPage();
  await signIn(page);
  await expect(page.getByTestId("pos-scan")).toBeVisible();
  await page.goto("/#/categories");
  await page.getByTestId("category-add-btn").click();
  await page.getByTestId("category-modal-name").fill("Snacks");
  await page.getByTestId("category-modal-save").click();
  await expect(page.getByText("Snacks", { exact: true })).toBeVisible();

  await page.goto("/#/items/new");
  await expect(page.getByTestId("item-name")).toBeVisible();
  await context.setOffline(true);
  await page.getByTestId("item-name").fill("Offline biscuits");
  await page.getByTestId("item-price").fill("12");
  const category = page.locator("select").filter({ has: page.locator("option", { hasText: /^Snacks$/ }) }).first();
  await category.selectOption({ label: "Snacks" });
  await page.getByTestId("item-save").click();
  await expect(page.getByText("Offline biscuits")).toBeVisible();
  expect(server.drafts).toHaveLength(0);

  await context.setOffline(false);
  // Reconnecting runs a sync, but publishing is never automatic.
  await page.waitForTimeout(5000);
  expect(server.drafts).toHaveLength(0);
  await expect(page.getByTestId("item-status-1")).toHaveText("Local only");

  await page.getByTestId("item-publish-1").click();
  await expect.poll(() => server.drafts).toEqual([
    expect.objectContaining({ name: "Offline biscuits", create_hidden: true, is_active: false }),
  ]);
  await expect(page.getByTestId("item-status-1")).toContainText(/hidden/i);
  await context.close();
});

test("logging out preserves shop data and rejects a different shop", async ({ browser }) => {
  const server = fakeServer();
  const context = await browser.newContext();
  await server.install(context);
  const page = await context.newPage();
  await signIn(page);
  await expect(page.getByTestId("pos-scan")).toBeVisible();
  await page.goto("/#/categories");
  await page.getByTestId("category-add-btn").click();
  await page.getByTestId("category-modal-name").fill("Saved shop category");
  await page.getByTestId("category-modal-save").click();
  await expect(page.getByText("Saved shop category")).toBeVisible();
  await page.goto("/#/mytowncart");
  await page.getByTestId("hosted-sign-out").click();
  await expect(page.getByTestId("hosted-signin")).toBeVisible();

  server.useShop("s2");
  await signIn(page);
  await expect(page.getByTestId("hosted-other-shop")).toBeVisible();
  await expect(page.getByTestId("pos-scan")).toHaveCount(0);

  server.useShop("s1");
  await page.goto("/");
  await signIn(page);
  await expect(page.getByTestId("pos-scan")).toBeVisible();
  await page.goto("/#/categories");
  await expect(page.getByText("Saved shop category")).toBeVisible();
  await context.close();
});

test("an existing local item stays local until the owner publishes it", async ({ browser }) => {
  const server = fakeServer();
  const context = await browser.newContext();
  await server.install(context);
  const page = await context.newPage();
  await signIn(page);
  await expect(page.getByTestId("pos-scan")).toBeVisible();
  const itemId = await page.evaluate(async (modulePath) => {
    const { getRepository } = await import(modulePath);
    const repo = getRepository();
    await repo.setAppSetting("catalog.connected", "0");
    const categoryId = await repo.upsertCategory({ name: "Snacks" });
    const id = await repo.upsertItem({
      name: "Previously local biscuits", barcode: "123456", categoryId, unitKind: "count",
      pricePaise: 1200, mrpPaise: 0, taxRateBp: 0, openingStockMilli: 5000, isActive: true,
    });
    await repo.setAppSetting("catalog.connected", "1");
    return id as number;
  }, "/src/lib/repository.ts");
  await page.goto("/#/items");
  await expect(page.getByTestId(`item-status-${itemId}`)).toHaveText("Local only");
  expect(server.drafts).toHaveLength(0);
  await context.setOffline(true);
  await page.getByTestId(`item-publish-${itemId}`).click();
  await expect(page.getByTestId(`item-status-${itemId}`)).toHaveText("Waiting to publish");
  expect(server.drafts).toHaveLength(0);
  await context.setOffline(false);
  await expect(page.getByTestId(`item-status-${itemId}`)).toContainText(/hidden/i);
  expect(server.drafts).toEqual([expect.objectContaining({ name: "Previously local biscuits", create_hidden: true, is_active: false })]);
  await context.close();
});
