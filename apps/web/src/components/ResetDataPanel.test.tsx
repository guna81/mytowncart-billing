// SPDX-License-Identifier: Apache-2.0
// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ResetDataPanel } from "./ResetDataPanel";

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const mockInvoke = vi.fn();
const mockCreateFullBackup = vi.fn();
const mockHasRecoveryKey = vi.fn();

vi.mock("../lib/tauri", () => ({ isInTauri: () => true }));
vi.mock("../lib/shell", () => ({ invoke: (...args: unknown[]) => mockInvoke(...args) }));
vi.mock("../lib/cryptoStore", () => ({
  hasRecoveryKey: () => mockHasRecoveryKey(),
  createRecoveryKey: vi.fn(async () => "AAAA-BBBB"),
  revealRecoveryKey: vi.fn(async () => "AAAA-BBBB"),
}));
vi.mock("../lib/fullBackup", () => ({
  resolveBackupFolder: async () => "/backups",
  createFullBackup: (folder: string) => mockCreateFullBackup(folder),
}));
vi.mock("@mytowncart-billing/storage", () => ({ getSessionToken: () => "sess-1" }));
vi.mock("@mytowncart-billing/backup", () => ({ openFolder: vi.fn() }));

function q<T extends HTMLElement>(id: string): T | null {
  return document.querySelector<T>(`[data-testid="${id}"]`);
}

function setInputValue(input: HTMLInputElement, value: string) {
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  nativeSetter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function click(el: HTMLElement | null) {
  await act(async () => {
    el?.click();
  });
}

describe("ResetDataPanel", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(async () => {
    vi.clearAllMocks();
    mockHasRecoveryKey.mockResolvedValue(true);
    mockInvoke.mockResolvedValue(undefined);
    mockCreateFullBackup.mockResolvedValue({
      folder: "/backups",
      file: "mytowncart-backup.mtcb",
      path: "/backups/mytowncart-backup.mtcb",
      itemCount: 12,
      photoCount: 3,
    });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root.render(<ResetDataPanel />);
    });
    await click(q("reset-data-open"));
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
  });

  it("warns and keeps the reset locked until a backup is made and RESET is typed", async () => {
    expect(q("reset-data-warning")?.textContent).toContain("cannot be undone");
    const confirm = q<HTMLButtonElement>("reset-data-confirm-btn")!;
    const input = q<HTMLInputElement>("reset-confirm-input")!;
    expect(confirm.disabled).toBe(true);
    expect(input.disabled).toBe(true);

    await click(q("reset-backup-now"));
    expect(mockCreateFullBackup).toHaveBeenCalledWith("/backups");
    expect(q("reset-backup-done")?.textContent).toContain("12 items, 3 photos");
    expect(input.disabled).toBe(false);
    expect(confirm.disabled).toBe(true);

    await act(async () => setInputValue(input, "reset please"));
    expect(confirm.disabled).toBe(true);
    await act(async () => setInputValue(input, "RESET"));
    expect(confirm.disabled).toBe(false);

    await click(confirm);
    expect(mockInvoke).toHaveBeenCalledWith("reset_all_data", {
      removeRecoveryKey: false,
      session: "sess-1",
    });
    expect(mockInvoke).toHaveBeenCalledWith("restart_app");
    expect(q("reset-data-done")).not.toBeNull();
  });

  it("allows an explicit no-backup reset and passes the remove-key choice", async () => {
    await click(q("reset-skip-backup"));
    await click(q("reset-remove-key"));
    await act(async () => setInputValue(q<HTMLInputElement>("reset-confirm-input")!, "RESET"));
    await click(q("reset-data-confirm-btn"));
    expect(mockCreateFullBackup).not.toHaveBeenCalled();
    expect(mockInvoke).toHaveBeenCalledWith("reset_all_data", {
      removeRecoveryKey: true,
      session: "sess-1",
    });
  });

  it("shows the error and does not restart when the reset fails", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("login required"));
    await click(q("reset-skip-backup"));
    await act(async () => setInputValue(q<HTMLInputElement>("reset-confirm-input")!, "RESET"));
    await click(q("reset-data-confirm-btn"));
    expect(q("reset-error")?.textContent).toContain("login required");
    expect(mockInvoke).not.toHaveBeenCalledWith("restart_app");
  });

  it("prompts a manual restart when the database was already deleted before an error", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("restart_required:cannot delete photos"));
    await click(q("reset-skip-backup"));
    await act(async () => setInputValue(q<HTMLInputElement>("reset-confirm-input")!, "RESET"));
    await click(q("reset-data-confirm-btn"));
    expect(q("reset-error")?.textContent).toContain("cannot delete photos");
    expect(q("reset-data-done")).not.toBeNull();
    expect(mockInvoke).not.toHaveBeenCalledWith("restart_app");
  });
});
