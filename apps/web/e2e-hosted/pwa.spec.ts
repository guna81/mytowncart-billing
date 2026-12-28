// SPDX-License-Identifier: Apache-2.0
/**
 * Hosted web app PWA checks: manifest, icons, standalone meta tags,
 * service worker registration, offline badge, Settings PWA card, and install banner flow.
 */
import { expect, test } from "@playwright/test";

test.describe("Hosted web app PWA", () => {
  test("exposes valid manifest, icons, and standalone meta tags", async ({ page, request }) => {
    await page.goto("/");

    // Standalone & PWA head tags injected in hosted mode
    await expect(page.locator('link[rel="manifest"]')).toHaveAttribute("href", "./manifest.webmanifest");
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute("content", "#1d4ed8");
    await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute("content", "yes");
    await expect(page.locator('meta[name="mobile-web-app-capable"]')).toHaveAttribute("content", "yes");
    await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute("href", "./pwa/apple-touch-icon-180.png");

    // Fetch and validate manifest.webmanifest
    const manifestRes = await request.get("/manifest.webmanifest");
    expect(manifestRes.ok()).toBe(true);
    const manifest = (await manifestRes.json()) as {
      id: string;
      name: string;
      short_name: string;
      display: string;
      start_url: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
      shortcuts: Array<{ name: string; url: string }>;
    };

    expect(manifest.id).toBe("./");
    expect(manifest.name).toBe("MyTownCart Billing");
    expect(manifest.display).toBe("standalone");
    expect(manifest.icons.some((i) => i.sizes === "192x192" && i.purpose === "any")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "any")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "192x192" && i.purpose === "maskable")).toBe(true);
    expect(manifest.icons.some((i) => i.sizes === "512x512" && i.purpose === "maskable")).toBe(true);
    expect(manifest.shortcuts.length).toBeGreaterThanOrEqual(3);

    // Every referenced icon + apple-touch-icon must exist and return HTTP 200
    for (const icon of manifest.icons) {
      const res = await request.get(`/${icon.src}`);
      expect(res.ok(), `icon ${icon.src} should return 200`).toBe(true);
    }
    const appleRes = await request.get("/pwa/apple-touch-icon-180.png");
    expect(appleRes.ok()).toBe(true);
  });

  test("registers service worker, shows offline banner, Settings PWA card, and install prompt in demo mode", async ({
    page,
    context,
  }) => {
    await page.goto("/");

    // Wait for service worker to register and become ready
    const swScope = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return reg.scope;
    });
    expect(swScope).toContain("localhost:5180/");

    // Enter no-login demo mode and unlock the demo owner PIN (1234)
    await page.getByTestId("hosted-demo").click();
    await expect(page.getByTestId("app-sidebar")).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("sidebar-download-apps")).toBeVisible();
    await expect(page.getByTestId("sidebar-download-desktop")).toHaveAttribute(
      "href",
      "https://billing.mytowncart.com/download/#download",
    );
    await expect(page.getByTestId("sidebar-download-mobile")).toHaveAttribute(
      "href",
      "https://billing.mytowncart.com/download/#download",
    );
    const pinHeading = page.getByRole("heading", { name: "Terminal Locked" });
    if (await pinHeading.isVisible({ timeout: 2_000 }).catch(() => false)) {
      await page.getByPlaceholder("••••").fill("1234");
      await page.getByRole("button", { name: "Unlock" }).click();
      await expect(pinHeading).toBeHidden();
    }

    // Trigger a synthetic beforeinstallprompt event
    await page.evaluate(() => {
      const ev = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
        prompt: () => Promise<void>;
        userChoice: Promise<{ outcome: string; platform: string }>;
      };
      ev.prompt = async () => {};
      ev.userChoice = Promise.resolve({ outcome: "dismissed", platform: "web" });
      window.dispatchEvent(ev);
    });

    await expect(page.getByTestId("pwa-install-banner")).toBeVisible();

    // Dismissing the banner hides it and persists dismissal
    await page.getByTestId("pwa-install-dismiss-btn").click();
    await expect(page.getByTestId("pwa-install-banner")).toBeHidden();

    // Offline banner reacts to network status
    await context.setOffline(true);
    await expect(page.getByTestId("pwa-offline-banner")).toBeVisible();
    await context.setOffline(false);
    await expect(page.getByTestId("pwa-offline-banner")).toBeHidden();

    // Settings → Data & app tab renders the hosted PWA install & updates card
    await page.goto("/#/settings");
    await page.getByTestId("settings-tab-system").click();
    await expect(page.getByTestId("pwa-settings-card")).toBeVisible();
    await expect(page.getByTestId("pwa-settings-install-btn")).toBeVisible();
    await expect(page.getByTestId("pwa-check-updates-btn")).toBeVisible();
  });
});
