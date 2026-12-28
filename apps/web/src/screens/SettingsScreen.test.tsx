// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it } from "vitest";

import { useAppStore } from "../store/appStore";
import { SettingsScreen } from "./SettingsScreen";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe("SettingsScreen tabs", () => {
  beforeEach(() => {
    useAppStore.setState({
      profile: {
        name: "Kaveri Mart",
        address: "12 MG Road",
        phone: "9876543210",
        gstin: "33ABCDE1234F1Z5",
        gstEnabled: true,
        pricesIncludeTax: true,
        invoicePrefix: "INV-",
        receiptFooter: "Thank you!",
        lowStockThresholdMilli: 0,
        updatedAt: "",
      },
      shopLogo: null,
      shopSignature: null,
      shopSeal: null,
    });
  });

  function renderSettings(initialUrl = "/settings") {
    const container = document.createElement("div");
    const root = createRoot(container);
    act(() => {
      root.render(
        <MemoryRouter initialEntries={[initialUrl]}>
          <SettingsScreen />
        </MemoryRouter>,
      );
    });
    return {
      container,
      unmount: () => act(() => root.unmount()),
    };
  }

  it("defaults to the Shop tab and switches across all three tabs", () => {
    const { container, unmount } = renderSettings();
    try {
      expect(container.querySelector('[data-testid="settings-save"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="documents-panel"]')).toBeNull();
      expect(container.querySelector('[data-testid="lang-en"]')).toBeNull();

      act(() => {
        (container.querySelector('[data-testid="settings-tab-documents"]') as HTMLButtonElement).click();
      });
      expect(container.querySelector('[data-testid="documents-panel"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="settings-save"]')).toBeNull();

      act(() => {
        (container.querySelector('[data-testid="settings-tab-system"]') as HTMLButtonElement).click();
      });
      expect(container.querySelector('[data-testid="lang-en"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="check-updates-btn"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="documents-panel"]')).toBeNull();

    } finally {
      unmount();
    }
  });

  it("sends old backup links to the merged tab", () => {
    const { container, unmount } = renderSettings("/settings?tab=backup");
    try {
      expect(container.querySelector('[data-testid="lang-en"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="backup-panel"]')).not.toBeNull();
    } finally {
      unmount();
    }
  });

  it("opens the tab requested in the query string", () => {
    const { container, unmount } = renderSettings("/settings?tab=documents");
    try {
      expect(container.querySelector('[data-testid="documents-panel"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="settings-save"]')).toBeNull();
    } finally {
      unmount();
    }
  });
});
