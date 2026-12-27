// @vitest-environment happy-dom
// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  bytesToBase64,
  isBluetoothSupported,
  listBluetoothPrinters,
  printBluetoothEscPos,
  shareNativeTextFile,
} from "./bridge";
import { loadBluetoothPrinterPrefs, saveBluetoothPrinterPrefs } from "./printerPrefs";
import { hostedClientName, isAndroidApp } from "../hosted/mode";

describe("Android Capacitor bridge & printer prefs", () => {
  afterEach(() => {
    delete (window as unknown as { Capacitor?: unknown }).Capacitor;
    window.localStorage.clear();
  });

  it("detects Capacitor Android runtime and client name", () => {
    expect(isAndroidApp()).toBe(false);
    expect(hostedClientName()).toBe("MyTownCart Billing (web)");

    (window as unknown as { Capacitor: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => "android",
    };

    expect(isAndroidApp()).toBe(true);
    expect(hostedClientName()).toBe("MyTownCart Billing (android)");
  });

  it("encodes ESC/POS bytes to base64 and invokes BluetoothPrinter plugin", async () => {
    const printEscPos = vi.fn().mockResolvedValue({ ok: true });
    const listPairedPrinters = vi.fn().mockResolvedValue({
      printers: [{ name: "MTP-II", address: "00:11:22:33:44:55", bonded: true }],
    });
    const isSupported = vi.fn().mockResolvedValue({ supported: true, enabled: true });
    const shareTextFile = vi.fn().mockResolvedValue({ ok: true });

    (window as unknown as { Capacitor: unknown }).Capacitor = {
      isNativePlatform: () => true,
      getPlatform: () => "android",
      Plugins: {
        BluetoothPrinter: { isSupported, listPairedPrinters, printEscPos },
        FileShare: { shareTextFile },
      },
    };

    expect(await isBluetoothSupported()).toEqual({ supported: true, enabled: true });
    expect(await listBluetoothPrinters()).toEqual([
      { name: "MTP-II", address: "00:11:22:33:44:55", bonded: true },
    ]);

    const sample = new Uint8Array([0x1b, 0x40, 0x48, 0x69]);
    await printBluetoothEscPos("00:11:22:33:44:55", sample);
    expect(printEscPos).toHaveBeenCalledWith({
      address: "00:11:22:33:44:55",
      dataBase64: bytesToBase64(sample),
    });

    expect(await shareNativeTextFile("report.csv", "a,b\n1,2", "text/csv")).toBe(true);
    expect(shareTextFile).toHaveBeenCalledWith({
      filename: "report.csv",
      content: "a,b\n1,2",
      mimeType: "text/csv",
    });
  });

  it("persists and clears device-local Bluetooth printer preferences", () => {
    expect(loadBluetoothPrinterPrefs()).toBeNull();
    saveBluetoothPrinterPrefs({
      address: "AA:BB:CC:DD:EE:FF",
      name: "Everycom EC-58",
      paperWidthMm: 80,
    });
    expect(loadBluetoothPrinterPrefs()).toEqual({
      address: "AA:BB:CC:DD:EE:FF",
      name: "Everycom EC-58",
      paperWidthMm: 80,
    });
    saveBluetoothPrinterPrefs(null);
    expect(loadBluetoothPrinterPrefs()).toBeNull();
  });
});
