// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { VerifyRecoveryKeyBox } from "./VerifyRecoveryKeyBox";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement | null = null;
let root: ReturnType<typeof createRoot> | null = null;

afterEach(() => {
  if (root) {
    act(() => root!.unmount());
    root = null;
  }
  host?.remove();
  host = null;
});

function renderBox(verifiedAt: string | null, onVerify: (k: string) => Promise<boolean>) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => {
    root!.render(<VerifyRecoveryKeyBox verifiedAt={verifiedAt} onVerify={onVerify} />);
  });
  return host;
}

describe("VerifyRecoveryKeyBox", () => {
  it("shows unverified badge when verifiedAt is null and reports mismatch then match", async () => {
    const onVerify = vi.fn(async (k: string) => k.trim() === "GOOD KEY");
    const el = renderBox(null, onVerify);

    expect(el.querySelector('[data-testid="verify-key-unverified"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="verify-key-verified"]')).toBeNull();

    // Open verify form
    act(() => {
      (el.querySelector('[data-testid="verify-key-toggle"]') as HTMLButtonElement).click();
    });

    const input = el.querySelector('[data-testid="verify-key-input"]') as HTMLInputElement;
    const submit = el.querySelector('[data-testid="verify-key-submit"]') as HTMLButtonElement;

    // Wrong key
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "BAD KEY");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      submit.click();
    });
    expect(el.querySelector('[data-testid="verify-key-mismatch"]')).not.toBeNull();

    // Right key
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
      setter.call(input, "GOOD KEY");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    await act(async () => {
      submit.click();
    });
    expect(el.querySelector('[data-testid="verify-key-ok"]')).not.toBeNull();
  });

  it("shows verified timestamp when verifiedAt is set", () => {
    const el = renderBox("2026-12-29T00:00:00.000Z", async () => true);
    expect(el.querySelector('[data-testid="verify-key-verified"]')).not.toBeNull();
    expect(el.querySelector('[data-testid="verify-key-unverified"]')).toBeNull();
  });
});
