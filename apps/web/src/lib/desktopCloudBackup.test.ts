// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MarketplaceError } from "@mytowncart-billing/connector-mytowncart";

const mocks = vi.hoisted(() => ({
  isInTauri: vi.fn(() => true),
  loadConnection: vi.fn(async () => ({
    token: "tok",
    sellerName: "Shop",
    sellerIsApproved: true,
    scopes: ["products:write", "backups:write"],
  })),
  hasRecoveryKey: vi.fn(async () => true),
  revealRecoveryKey: vi.fn(async () => "AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA"),
  encryptMasterBackup: vi.fn(async () => new Uint8Array([1, 2, 3, 4])),
  uploadBackup: vi.fn(async () => ({
    id: "bk-1",
    sizeBytes: 4,
    sha256: "abc",
    appVersion: "0.1.9",
    schemaVersion: 5,
    cryptoParams: { format: "desktop-mtbd-v2" },
    createdAt: "2026-12-18T12:00:00Z",
    completedAt: "2026-12-18T12:00:00Z",
  })),
  listBackups: vi.fn(async () => []),
  putBackupKey: vi.fn(async () => undefined),
  getBackupKey: vi.fn(async (): Promise<{ mode: "managed"; key: Uint8Array } | { mode: "private" } | null> => null),
  settings: new Map<string, string>(),
}));

vi.mock("./tauri", () => ({ isInTauri: mocks.isInTauri }));
vi.mock("./connection", () => ({ loadConnection: mocks.loadConnection }));
vi.mock("./cryptoStore", () => ({
  hasRecoveryKey: mocks.hasRecoveryKey,
  revealRecoveryKey: mocks.revealRecoveryKey,
  encryptMasterBackup: mocks.encryptMasterBackup,
}));
vi.mock("./marketplace", () => ({
  getConnector: () => ({
    uploadBackup: mocks.uploadBackup,
    listBackups: mocks.listBackups,
    putBackupKey: mocks.putBackupKey,
    getBackupKey: mocks.getBackupKey,
  }),
}));
vi.mock("./shell", () => ({ invoke: vi.fn(), invokeRaw: vi.fn() }));
vi.mock("./repository", () => ({
  getRepository: () => ({
    getAppSetting: async (k: string) => mocks.settings.get(k) ?? null,
    setAppSetting: async (k: string, v: string) => {
      mocks.settings.set(k, v);
    },
  }),
}));

import {
  _resetDesktopCloudBackupForTest,
  checkAndRunDesktopCloudBackup,
  DESKTOP_CLOUD_BACKUP_FORMAT,
  disableManagedDesktopKey,
  enableManagedDesktopKey,
  fetchManagedDesktopKey,
  getDesktopCloudSettings,
  setDesktopCloudEnabled,
  uploadDesktopCloudBackup,
} from "./desktopCloudBackup";

describe("desktopCloudBackup", () => {
  beforeEach(() => {
    _resetDesktopCloudBackupForTest();
    mocks.settings.clear();
    vi.clearAllMocks();
    mocks.isInTauri.mockReturnValue(true);
    mocks.hasRecoveryKey.mockResolvedValue(true);
    mocks.loadConnection.mockResolvedValue({
      token: "tok",
      sellerName: "Shop",
      sellerIsApproved: true,
      scopes: ["products:write", "backups:write"],
    });
  });

  it("skips background run when disabled", async () => {
    expect(await checkAndRunDesktopCloudBackup()).toBe(false);
    expect(mocks.uploadBackup).not.toHaveBeenCalled();
  });

  it("uploads with desktop-mtbd-v2 format and records lastSuccessAt when enabled", async () => {
    await setDesktopCloudEnabled(true);
    expect(await checkAndRunDesktopCloudBackup()).toBe(true);
    expect(mocks.uploadBackup).toHaveBeenCalledWith(
      expect.any(Uint8Array),
      expect.objectContaining({
        cryptoParams: expect.objectContaining({ format: DESKTOP_CLOUD_BACKUP_FORMAT }),
      }),
    );
    const saved = await getDesktopCloudSettings();
    expect(saved.enabled).toBe(true);
    expect(saved.lastSuccessAt).not.toBeNull();
  });

  it("rejects manual upload when backups:write scope is missing", async () => {
    mocks.loadConnection.mockResolvedValueOnce({
      token: "tok",
      sellerName: "Shop",
      sellerIsApproved: true,
      scopes: ["products:write"],
    });
    await expect(uploadDesktopCloudBackup()).rejects.toThrow("missing_backup_scope");
  });

  it("respects retryAfterSeconds after a 429 error", async () => {
    await setDesktopCloudEnabled(true);
    mocks.uploadBackup.mockRejectedValueOnce(new MarketplaceError("rate_limited", "wait", 429, 60));
    expect(await checkAndRunDesktopCloudBackup()).toBe(false);
    expect(await checkAndRunDesktopCloudBackup()).toBe(false);
    expect(mocks.uploadBackup).toHaveBeenCalledOnce();
  });

  it("can opt in to managed desktop key escrow and switch back to private", async () => {
    const initial = await getDesktopCloudSettings();
    expect(initial.keyMode).toBe("private");

    const managed = await enableManagedDesktopKey();
    expect(managed.keyMode).toBe("managed");
    expect(mocks.putBackupKey).toHaveBeenCalledWith(
      { mode: "managed", key: expect.any(Uint8Array) },
      { replace: true },
    );

    const priv = await disableManagedDesktopKey();
    expect(priv.keyMode).toBe("private");
    expect(mocks.putBackupKey).toHaveBeenCalledWith({ mode: "private" }, { replace: true });
  });

  it("fetches server managed key when available and returns null in private mode", async () => {
    const raw = new Uint8Array(20).fill(7);
    mocks.getBackupKey.mockResolvedValueOnce({ mode: "managed", key: raw });
    expect(await fetchManagedDesktopKey()).toEqual(raw);

    mocks.getBackupKey.mockResolvedValueOnce({ mode: "private" });
    expect(await fetchManagedDesktopKey()).toBeNull();
  });
});
