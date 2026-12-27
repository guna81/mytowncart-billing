// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetPwaForTest,
  applyPwaUpdate,
  checkForPwaUpdate,
  detectIosSafari,
  dismissInstallBanner,
  initPwa,
  promptInstall,
  usePwaState,
} from "./pwa";

// Helper to read current snapshot outside a React component by subscribing briefly
// or testing exported functions directly. We'll render a tiny hook consumer via React or
// verify via module behavior + DOM events.
import { renderToStaticMarkup } from "react-dom/server";
import { createElement } from "react";

function readPwaState() {
  let latest: ReturnType<typeof usePwaState> | undefined;
  function Probe() {
    latest = usePwaState();
    return null;
  }
  renderToStaticMarkup(createElement(Probe));
  return latest!;
}

describe("hosted PWA controller", () => {
  beforeEach(() => {
    window.localStorage.clear();
    _resetPwaForTest();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("detects iOS Safari and excludes iOS Chrome/Firefox", () => {
    expect(
      detectIosSafari(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
        5,
      ),
    ).toBe(true);
    expect(
      detectIosSafari(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
        5,
      ),
    ).toBe(true);
    expect(
      detectIosSafari(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15",
        0,
      ),
    ).toBe(false);
    expect(
      detectIosSafari(
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/125.0.0.0 Mobile/15E148 Safari/604.1",
        5,
      ),
    ).toBe(false);
  });

  it("captures beforeinstallprompt and completes promptInstall()", async () => {
    initPwa();
    expect(readPwaState().canInstall).toBe(false);

    const promptMock = vi.fn().mockResolvedValue(undefined);
    const ev = new Event("beforeinstallprompt", { cancelable: true }) as Event & {
      prompt: () => Promise<void>;
      userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
    };
    ev.prompt = promptMock;
    ev.userChoice = Promise.resolve({ outcome: "accepted", platform: "web" });

    window.dispatchEvent(ev);
    expect(ev.defaultPrevented).toBe(true);
    expect(readPwaState().canInstall).toBe(true);

    const outcome = await promptInstall();
    expect(promptMock).toHaveBeenCalledTimes(1);
    expect(outcome).toBe("accepted");
    expect(readPwaState().canInstall).toBe(false);
    expect(readPwaState().isInstalled).toBe(true);
  });

  it("persists install banner dismissal in localStorage", () => {
    expect(readPwaState().installDismissed).toBe(false);
    dismissInstallBanner();
    expect(readPwaState().installDismissed).toBe(true);
    expect(window.localStorage.getItem("mtc.pwa.install_dismissed_at")).toBeTruthy();

    // Resetting in-memory state should still read the snooze from localStorage.
    _resetPwaForTest();
    expect(readPwaState().installDismissed).toBe(true);
  });

  it("posts SKIP_WAITING on applyPwaUpdate and detects waiting worker on checkForPwaUpdate", async () => {
    const postMessage = vi.fn();
    const waiting = { postMessage } as unknown as ServiceWorker;
    const mockReg: {
      waiting: ServiceWorker | null;
      update: ReturnType<typeof vi.fn>;
    } = {
      waiting: null,
      update: vi.fn().mockImplementation(async () => {
        mockReg.waiting = waiting;
      }),
    };
    const reg = mockReg as unknown as ServiceWorkerRegistration;

    _resetPwaForTest({ registration: reg });
    expect(readPwaState().updateReady).toBe(false);

    const result = await checkForPwaUpdate();
    expect(result).toBe("update_ready");
    expect(readPwaState().updateReady).toBe(true);

    applyPwaUpdate();
    expect(postMessage).toHaveBeenCalledWith({ type: "SKIP_WAITING" });
  });

  it("tracks online and offline window events", () => {
    initPwa();
    window.dispatchEvent(new Event("offline"));
    expect(readPwaState().isOnline).toBe(false);
    window.dispatchEvent(new Event("online"));
    expect(readPwaState().isOnline).toBe(true);
  });
});
