// SPDX-License-Identifier: Apache-2.0
// Phone layout: bottom tabs, card cart, pay sheet and camera scanning. The
// camera is Chromium's fake one, playing a generated EAN-13 barcode.
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "@playwright/test";
import { createItem, ensureSetup } from "./helpers";

const CODE = "8901234567890";
const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
const R = L.map((p) => [...p].map((b) => (b === "1" ? "0" : "1")).join(""));
const G = R.map((p) => [...p].reverse().join(""));
const PARITY = ["LLLLLL", "LLGLGG", "LLGGLG", "LLGGGL", "LGLLGG", "LGGLLG", "LGGGLL", "LGLGLG", "LGLGGL", "LGGLGL"];

function barcodeVideo(code: string): string {
  const digits = [...code].map(Number);
  const left = digits.slice(1, 7).map((d, i) => (PARITY[digits[0]!]![i] === "L" ? L : G)[d]).join("");
  const right = digits.slice(7).map((d) => R[d]).join("");
  const bars = `101${left}01010${right}101`;
  const [w, h, scale] = [640, 480, 4];
  const luma = Buffer.alloc(w * h, 235);
  const x0 = (w - bars.length * scale) / 2;
  for (let y = 120; y < 360; y++) {
    for (let x = 0; x < bars.length * scale; x++) {
      if (bars[Math.floor(x / scale)] === "1") luma[y * w + x0 + x] = 16;
    }
  }
  const frame = Buffer.concat([Buffer.from("FRAME\n"), luma, Buffer.alloc((w * h) / 2, 128)]);
  const path = join(tmpdir(), "mtc-barcode.y4m");
  writeFileSync(path, Buffer.concat([Buffer.from(`YUV4MPEG2 W${w} H${h} F10:1 Ip A1:1 C420jpeg\n`), frame, frame]));
  return path;
}

test.use({
  viewport: { width: 375, height: 740 },
  hasTouch: true,
  isMobile: true,
  permissions: ["camera"],
  launchOptions: {
    args: [
      "--use-fake-device-for-media-stream",
      "--use-fake-ui-for-media-stream",
      `--use-file-for-fake-video-capture=${barcodeVideo(CODE)}`,
    ],
  },
});

test("phone: unknown scan adds the item, then scanning bills it", async ({ page }, info) => {
  const shot = (name: string) => page.screenshot({ path: info.outputPath(`${name}.png`) });
  const noSideScroll = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await ensureSetup(page);
  await expect(page.getByTestId("app-sidebar")).toBeHidden();
  await expect(page.getByTestId("mobile-tabs")).toBeVisible();

  // Unknown code: offered as a new item, with the barcode filled in.
  await page.getByTestId("pos-camera").click();
  await page.getByTestId("scanner-add-item").click();
  await expect(page.getByTestId("item-barcode")).toHaveValue(CODE);
  await shot("item-form");
  await noSideScroll();
  await page.getByTestId("item-name").fill("Parle-G Gold 100g");
  await page.getByTestId("item-price").fill("25");
  await page.getByTestId("item-opening-stock").fill("100");
  await page.getByTestId("item-save").click();
  await page.waitForURL("/#/items");
  await shot("items");

  // The same packet held still is added once.
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Billing" }).click();
  await page.getByTestId("pos-camera").click();
  await expect(page.getByTestId("scanner")).toContainText("Added Parle-G Gold 100g");
  await page.waitForTimeout(2500);
  await shot("scanner");
  await page.getByTestId("scanner-close").click();
  await expect(page.locator("[data-testid^='pos-qty-']")).toHaveValue("1");
  await shot("cart");
  await noSideScroll();

  // The bill survives a trip to another tab.
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Bills" }).click();
  await shot("bills");
  await page.getByTestId("mobile-more-btn").click();
  await shot("more");
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Billing" }).click();
  await expect(page.locator("[data-testid^='pos-qty-']")).toHaveValue("1");

  await page.getByTestId("pos-mobile-pay").click();
  await shot("pay");
  await noSideScroll();
  await page.getByTestId("pos-save").click();
  await expect(page.getByTestId("pos-pay-panel")).toBeHidden();
  await expect(page.getByTestId("pos-notice")).toBeVisible();
  await shot("saved");
});

test("phone: item list scans a code", async ({ page }) => {
  await ensureSetup(page);
  await createItem(page, { name: "Butter", barcode: CODE, price: "56" });
  await page.getByTestId("items-camera").click();
  await page.waitForURL(/\/items\/\d+\/edit/);
});

test("phone: tabs stay at the bottom and other screens have a back button", async ({ page }) => {
  await ensureSetup(page);
  for (const route of ["settings", "reports", "stock", "mytowncart", "dashboard"]) {
    await page.getByTestId("mobile-more-btn").click();
    await page.getByTestId("mobile-more").locator(`a[href='#/${route}']`).click();
    await expect(page.getByTestId("mobile-back")).toBeVisible();
    await expect(page.getByTestId("mobile-more")).toBeHidden();
    // One title, in the top bar beside the back arrow.
    await expect(page.locator("#mobile-title h1")).toBeVisible();
    await expect(page.locator("main h1")).toHaveCount(1);
    await page.waitForTimeout(300);
    const bar = await page.getByTestId("mobile-tabs").boundingBox();
    expect(Math.round(bar!.y + bar!.height)).toBe(740);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await page.screenshot({ path: test.info().outputPath(`${route}.png`) });
    await page.getByTestId("mobile-back").click();
    await expect(page.getByTestId("pos-scan")).toBeVisible();
  }
});

test("phone on plain http: a photo of the barcode is read", async ({ page }) => {
  // Browsers expose no camera stream on the LAN server's http:// address.
  await page.addInitScript(() => Object.defineProperty(navigator, "mediaDevices", { value: undefined }));
  await ensureSetup(page);
  await createItem(page, { name: "Butter", barcode: CODE, price: "56" });
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Billing" }).click();
  const photo = await page.evaluate(() => {
    const L = ["0001101", "0011001", "0010011", "0111101", "0100011", "0110001", "0101111", "0111011", "0110111", "0001011"];
    const flip = (p: string) => [...p].map((b) => (b === "1" ? "0" : "1")).join("");
    const rev = (p: string) => [...p].reverse().join("");
    // 8901234567890: leading 8 means parity LGLGGL.
    const left = [..."901234"].map((d, i) => ("LGLGGL"[i] === "L" ? L[+d]! : rev(flip(L[+d]!)))).join("");
    const bars = `101${left}01010${[..."567890"].map((d) => flip(L[+d]!)).join("")}101`;
    const canvas = Object.assign(document.createElement("canvas"), { width: 480, height: 240 });
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 480, 240);
    ctx.fillStyle = "#000";
    [...bars].forEach((b, i) => b === "1" && ctx.fillRect(50 + i * 4, 40, 4, 160));
    return canvas.toDataURL("image/png").split(",")[1]!;
  });
  await page.getByTestId("pos-camera-file").setInputFiles({ name: "code.png", mimeType: "image/png", buffer: Buffer.from(photo, "base64") });
  await expect(page.locator("[data-testid^='pos-qty-']")).toHaveValue("1");
});

test("LAN phone: asks for the shop password once", async ({ page }, info) => {
  await page.addInitScript(() => Object.assign(window, { __MTC_LAN_SERVER__: true }));
  await page.route("**/api/auth", (route) =>
    route.fulfill({ status: route.request().headers()["x-mtc-key"] === "shop-pass-1" ? 204 : 401 }),
  );
  await page.route("**/api/invoke", (route) => route.fulfill({ json: null }));
  await page.goto("/#/");
  const password = page.getByLabel("Enter the shop password");
  await password.fill("wrong-pass");
  await page.getByRole("button", { name: "Open" }).click();
  await expect(page.getByRole("alert")).toHaveText("Wrong password.");
  await page.screenshot({ path: info.outputPath("lan-gate.png") });
  await password.fill("shop-pass-1");
  await page.getByRole("button", { name: "Open" }).click();
  await expect(password).toBeHidden();
  await page.reload();
  await expect(password).toBeHidden();
});

test("phone: bills, customers, stock audit and day-end fit without horizontal scroll", async ({ page }, info) => {
  const noSideScroll = async () =>
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await ensureSetup(page);
  await createItem(page, { name: "7 Colors Silky Series 60W USB to Type-C", barcode: "8901111222233", price: "300" });

  // Add a customer
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Customers" }).click();
  await page.getByTestId("customers-add").click();
  await page.getByLabel(/Name/i).fill("Guna");
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.locator("[data-testid^='customer-row-']").first()).toContainText("Guna");
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("customers-mobile.png") });

  // Create a bill
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Billing" }).click();
  await page.getByTestId("pos-scan").fill("8901111222233");
  await page.getByTestId("pos-scan").press("Enter");
  await page.getByTestId("pos-mobile-pay").click();
  await page.getByTestId("pos-save").click();
  await expect(page.getByTestId("pos-notice")).toBeVisible();

  // Bills screen
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Bills" }).click();
  await expect(page.locator("[data-testid^='bill-open-']").first()).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("bills-mobile.png") });

  // Stock Audit screen
  await page.getByTestId("mobile-more-btn").click();
  await page.getByTestId("mobile-more").locator("a[href='#/stock-audit']").click();
  await expect(page.locator("[data-testid^='audit-physical-input-']").first()).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("stock-audit-mobile.png") });

  // Day-End Closing screen
  await page.getByTestId("mobile-more-btn").click();
  await page.getByTestId("mobile-more").locator("a[href='#/day-end']").click();
  await expect(page.getByTestId("denom-2000")).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("day-end-mobile.png") });

  // Bill Detail screen
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Bills" }).click();
  await page.locator("[data-testid^='bill-open-']").first().click();
  await expect(page.getByTestId("bill-total")).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("bill-detail-mobile.png") });

  // Items screen (with item)
  await page.getByTestId("mobile-tabs").getByRole("link", { name: "Items" }).click();
  await expect(page.locator("[data-testid^='item-row-']").first()).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("items-mobile.png") });

  // Stock screen (with item)
  await page.getByTestId("mobile-more-btn").click();
  await page.getByTestId("mobile-more").locator("a[href='#/stock']").click();
  await expect(page.locator("[data-testid^='stock-']").first()).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("stock-mobile.png") });

  // Reports screen (with sales data)
  await page.getByTestId("mobile-more-btn").click();
  await page.getByTestId("mobile-more").locator("a[href='#/reports']").click();
  await expect(page.getByTestId("reports-profit-table")).toBeVisible();
  await noSideScroll();
  await page.screenshot({ path: info.outputPath("reports-mobile.png") });

  // Suppliers, Purchases, Categories, Users
  for (const route of ["categories", "suppliers", "purchases", "users"]) {
    await page.getByTestId("mobile-more-btn").click();
    await page.getByTestId("mobile-more").locator(`a[href='#/${route}']`).click();
    await page.waitForTimeout(200);
    await noSideScroll();
  }
});
