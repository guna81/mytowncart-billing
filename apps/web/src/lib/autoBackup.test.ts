// SPDX-License-Identifier: Apache-2.0
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BACKUP_SETTINGS_KEY } from "@mytowncart-billing/backup";

const mocks = vi.hoisted(() => ({
  isInTauri: vi.fn(() => true),
  hasRecoveryKey: vi.fn(async () => true),
  createFullBackup: vi.fn(async (folder: string) => ({
    folder,
    file: "mytowncart-2026-12-18.mtcb",
    path: `${folder}/mytowncart-2026-12-18.mtcb`,
    itemCount: 1,
    photoCount: 0,
  })),
  checkAndRunDesktopCloudBackup: vi.fn(async () => false),
  getAppSetting: vi.fn<(k: string) => Promise<string | null>>(async () => null),
}));

vi.mock("./tauri", () => ({ isInTauri: mocks.isInTauri }));
vi.mock("./cryptoStore", () => ({ hasRecoveryKey: mocks.hasRecoveryKey }));
vi.mock("./fullBackup", () => ({ createFullBackup: mocks.createFullBackup }));
vi.mock("./desktopCloudBackup", () => ({
  checkAndRunDesktopCloudBackup: mocks.checkAndRunDesktopCloudBackup,
}));
vi.mock("./shell", () => ({ invoke: vi.fn() }));
vi.mock("./repository", () => ({
  getRepository: () => ({ getAppSetting: mocks.getAppSetting }),
}));

import {
  _resetAutoBackupForTest,
  AUTO_BACKUP_CHECK_MS,
  checkAndRunAutoBackup,
  DAY_END_COOLDOWN_MS,
  startDesktopAutoBackupScheduler,
  triggerDayEndBackup,
} from "./autoBackup";

describe("desktop autoBackup", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-18T12:00:00Z"));
    _resetAutoBackupForTest();
    vi.clearAllMocks();
    mocks.isInTauri.mockReturnValue(true);
    mocks.hasRecoveryKey.mockResolvedValue(true);
    mocks.getAppSetting.mockImplementation(async (k) =>
      k === BACKUP_SETTINGS_KEY
        ? JSON.stringify({ folder: "/backups", lastSuccessAt: "2026-12-16T12:00:00Z", sameDrive: false })
        : null,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("skips when last backup is within 24 hours unless forced", async () => {
    mocks.getAppSetting.mockResolvedValueOnce(
      JSON.stringify({ folder: "/backups", lastSuccessAt: "2026-12-18T10:00:00Z", sameDrive: false }),
    );
    expect(await checkAndRunAutoBackup()).toBe(false);
    expect(mocks.createFullBackup).not.toHaveBeenCalled();

    mocks.getAppSetting.mockResolvedValueOnce(
      JSON.stringify({ folder: "/backups", lastSuccessAt: "2026-12-18T10:00:00Z", sameDrive: false }),
    );
    expect(await checkAndRunAutoBackup({ force: true })).toBe(true);
    expect(mocks.createFullBackup).toHaveBeenCalledOnce();
  });

  it("deduplicates concurrent backup calls", async () => {
    let resolveBackup!: () => void;
    mocks.createFullBackup.mockImplementationOnce(
      () => new Promise((r) => {
        resolveBackup = () => r({ folder: "/backups", file: "a.mtcb", path: "/backups/a.mtcb", itemCount: 0, photoCount: 0 });
      }),
    );
    const p1 = checkAndRunAutoBackup();
    const p2 = checkAndRunAutoBackup();
    await vi.advanceTimersByTimeAsync(0);
    resolveBackup();
    expect(await Promise.all([p1, p2])).toEqual([true, true]);
    expect(mocks.createFullBackup).toHaveBeenCalledOnce();
  });

  it("runs day-end backup with cooldown and triggers forced cloud backup", async () => {
    expect(await triggerDayEndBackup()).toBe(true);
    expect(mocks.checkAndRunDesktopCloudBackup).toHaveBeenCalledWith({ force: true });
    expect(await triggerDayEndBackup()).toBe(false);
    expect(mocks.createFullBackup).toHaveBeenCalledOnce();

    vi.advanceTimersByTime(DAY_END_COOLDOWN_MS + 1);
    expect(await triggerDayEndBackup()).toBe(true);
    expect(mocks.createFullBackup).toHaveBeenCalledTimes(2);
  });

  it("schedules immediate and hourly checks and cleans up on stop", async () => {
    const stop = startDesktopAutoBackupScheduler();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.createFullBackup).toHaveBeenCalledTimes(1);
    expect(mocks.checkAndRunDesktopCloudBackup).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_CHECK_MS);
    expect(mocks.createFullBackup).toHaveBeenCalledTimes(2);
    stop();

    await vi.advanceTimersByTimeAsync(AUTO_BACKUP_CHECK_MS * 2);
    expect(mocks.createFullBackup).toHaveBeenCalledTimes(2);
  });
});
