// SPDX-License-Identifier: Apache-2.0
/**
 * Device-local Bluetooth thermal printer preference stored in localStorage
 * (intentionally not synced across devices via cloud backup).
 */

export interface BluetoothPrinterPrefs {
  address: string;
  name: string;
  paperWidthMm: 58 | 80;
}

const STORAGE_KEY = "mtc.android.btPrinter";

export function loadBluetoothPrinterPrefs(): BluetoothPrinterPrefs | null {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<BluetoothPrinterPrefs>;
    if (typeof parsed.address !== "string" || !parsed.address.trim()) return null;
    return {
      address: parsed.address.trim(),
      name: typeof parsed.name === "string" && parsed.name.trim() ? parsed.name.trim() : parsed.address.trim(),
      paperWidthMm: parsed.paperWidthMm === 80 ? 80 : 58,
    };
  } catch {
    return null;
  }
}

export function saveBluetoothPrinterPrefs(prefs: BluetoothPrinterPrefs | null): void {
  try {
    if (!prefs) {
      window.localStorage.removeItem(STORAGE_KEY);
      return;
    }
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    /* ignore storage quota/privacy failures */
  }
}
