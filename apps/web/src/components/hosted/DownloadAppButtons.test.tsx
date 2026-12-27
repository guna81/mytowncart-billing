// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tauriMock = vi.hoisted(() => ({
  isTauri: vi.fn(() => false),
}));

const modeMock = vi.hoisted(() => ({
  isAndroidApp: vi.fn(() => false),
  DESKTOP_DOWNLOAD_URL: "https://billing.mytowncart.com/download/#download",
}));

vi.mock("@tauri-apps/api/core", () => tauriMock);
vi.mock("../../lib/hosted/mode", () => modeMock);

import { DownloadAppButtons } from "./DownloadAppButtons";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function q<T extends HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

describe("DownloadAppButtons", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    tauriMock.isTauri.mockReturnValue(false);
    modeMock.isAndroidApp.mockReturnValue(false);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("renders nothing inside the Tauri desktop app", async () => {
    tauriMock.isTauri.mockReturnValue(true);
    await act(async () => {
      root.render(<DownloadAppButtons />);
    });
    expect(q("sidebar-download-apps")).toBeNull();
  });

  it("renders nothing inside the Capacitor Android APK", async () => {
    modeMock.isAndroidApp.mockReturnValue(true);
    await act(async () => {
      root.render(<DownloadAppButtons />);
    });
    expect(q("sidebar-download-apps")).toBeNull();
  });

  it("renders Desktop and Mobile links to the download page in expanded web mode", async () => {
    await act(async () => {
      root.render(<DownloadAppButtons />);
    });
    expect(q("sidebar-download-apps")).not.toBeNull();

    const desktop = q<HTMLAnchorElement>("sidebar-download-desktop");
    const mobile = q<HTMLAnchorElement>("sidebar-download-mobile");
    expect(desktop).not.toBeNull();
    expect(mobile).not.toBeNull();
    expect(desktop?.getAttribute("href")).toBe(modeMock.DESKTOP_DOWNLOAD_URL);
    expect(mobile?.getAttribute("href")).toBe(modeMock.DESKTOP_DOWNLOAD_URL);
    expect(desktop?.getAttribute("target")).toBe("_blank");
    expect(mobile?.getAttribute("target")).toBe("_blank");
    expect(desktop?.textContent).toContain("Desktop");
    expect(mobile?.textContent).toContain("Mobile");
  });

  it("renders accessible icon-only links to the download page in collapsed sidebar mode", async () => {
    await act(async () => {
      root.render(<DownloadAppButtons collapsed />);
    });
    const desktop = q<HTMLAnchorElement>("sidebar-download-desktop");
    const mobile = q<HTMLAnchorElement>("sidebar-download-mobile");
    expect(desktop).not.toBeNull();
    expect(mobile).not.toBeNull();
    expect(desktop?.getAttribute("aria-label")).toBeTruthy();
    expect(mobile?.getAttribute("aria-label")).toBeTruthy();
    expect(desktop?.getAttribute("href")).toBe(modeMock.DESKTOP_DOWNLOAD_URL);
    expect(mobile?.getAttribute("href")).toBe(modeMock.DESKTOP_DOWNLOAD_URL);
  });
});
