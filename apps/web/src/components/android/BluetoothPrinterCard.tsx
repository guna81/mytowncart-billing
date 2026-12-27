// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState } from "react";

import { t } from "../../i18n";
import {
  isBluetoothSupported,
  listBluetoothPrinters,
  printBluetoothEscPos,
  type BluetoothPrinterDevice,
} from "../../lib/android/bridge";
import {
  loadBluetoothPrinterPrefs,
  saveBluetoothPrinterPrefs,
  type BluetoothPrinterPrefs,
} from "../../lib/android/printerPrefs";
import { formatTestPageEscPos } from "../../print/escpos";
import { useAppStore } from "../../store/appStore";

export function BluetoothPrinterCard() {
  const profile = useAppStore((s) => s.profile);
  const [selected, setSelected] = useState<BluetoothPrinterPrefs | null>(() =>
    loadBluetoothPrinterPrefs(),
  );
  const [printers, setPrinters] = useState<BluetoothPrinterDevice[]>([]);
  const [loading, setLoading] = useState(false);
  const [testing, setTesting] = useState(false);
  const [btOff, setBtOff] = useState(false);
  const [status, setStatus] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const refreshPrinters = useCallback(async () => {
    setLoading(true);
    setStatus(null);
    try {
      const support = await isBluetoothSupported();
      if (!support.supported) {
        setStatus({ kind: "error", text: t("android.printer.unsupported") });
        setPrinters([]);
        return;
      }
      setBtOff(!support.enabled);
      if (!support.enabled) {
        setPrinters([]);
        return;
      }
      const list = await listBluetoothPrinters();
      setPrinters(list);
    } catch (err) {
      setStatus({
        kind: "error",
        text: err instanceof Error ? err.message : t("android.printer.scan_failed"),
      });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshPrinters();
  }, [refreshPrinters]);

  const choosePrinter = (device: BluetoothPrinterDevice) => {
    const next: BluetoothPrinterPrefs = {
      address: device.address,
      name: device.name,
      paperWidthMm: selected?.paperWidthMm ?? 58,
    };
    saveBluetoothPrinterPrefs(next);
    setSelected(next);
    setStatus({ kind: "ok", text: t("android.printer.saved", { name: next.name }) });
  };

  const clearPrinter = () => {
    saveBluetoothPrinterPrefs(null);
    setSelected(null);
    setStatus(null);
  };

  const setPaperWidth = (width: 58 | 80) => {
    if (!selected) return;
    const next: BluetoothPrinterPrefs = { ...selected, paperWidthMm: width };
    saveBluetoothPrinterPrefs(next);
    setSelected(next);
  };

  const printTest = async () => {
    if (!selected) return;
    setTesting(true);
    setStatus(null);
    try {
      const bytes = formatTestPageEscPos(profile?.name || "MyTownCart Billing", selected.paperWidthMm);
      await printBluetoothEscPos(selected.address, bytes);
      setStatus({ kind: "ok", text: t("android.printer.test_ok") });
    } catch (err) {
      setStatus({
        kind: "error",
        text: err instanceof Error ? err.message : t("android.printer.test_failed"),
      });
    } finally {
      setTesting(false);
    }
  };

  return (
    <section
      className="rounded-xl border border-gray-200 bg-white p-5 shadow-xs space-y-4 text-sm"
      data-testid="android-bt-printer-card"
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold text-gray-800">{t("android.printer.title")}</h2>
          <p className="text-xs text-gray-500 mt-0.5">{t("android.printer.subtitle")}</p>
        </div>
        <button
          type="button"
          onClick={() => void refreshPrinters()}
          disabled={loading}
          className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
          data-testid="android-bt-refresh"
        >
          {loading ? t("common.loading") : t("android.printer.refresh")}
        </button>
      </div>

      {btOff ? (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {t("android.printer.bt_off")}
        </div>
      ) : null}

      {selected ? (
        <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-xs text-blue-700 font-medium">{t("android.printer.selected")}</p>
              <p className="font-semibold text-gray-900 truncate">{selected.name}</p>
              <p className="text-[11px] font-mono text-gray-500">{selected.address}</p>
            </div>
            <button
              type="button"
              onClick={clearPrinter}
              className="text-xs font-medium text-gray-600 hover:text-red-600 underline"
              data-testid="android-bt-clear"
            >
              {t("android.printer.disconnect")}
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-1 border-t border-blue-200/70">
            <div className="flex items-center gap-2">
              <span className="text-xs text-gray-700">{t("android.printer.paper_width")}</span>
              {([58, 80] as const).map((w) => (
                <button
                  key={w}
                  type="button"
                  onClick={() => setPaperWidth(w)}
                  className={`rounded-md px-2.5 py-1 text-xs font-semibold border ${
                    selected.paperWidthMm === w
                      ? "bg-blue-600 text-white border-blue-600"
                      : "bg-white text-gray-700 border-gray-300"
                  }`}
                >
                  {w}mm
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={() => void printTest()}
              disabled={testing}
              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
              data-testid="android-bt-test-print"
            >
              {testing ? t("android.printer.printing") : t("android.printer.test_print")}
            </button>
          </div>
        </div>
      ) : (
        <p className="text-xs text-gray-600">{t("android.printer.none_selected")}</p>
      )}

      {printers.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-gray-700">{t("android.printer.paired_list")}</p>
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200">
            {printers.map((d) => {
              const active = selected?.address === d.address;
              return (
                <li key={d.address} className="flex items-center justify-between gap-2 px-3 py-2">
                  <div className="min-w-0">
                    <p className="font-medium text-gray-800 truncate">{d.name}</p>
                    <p className="text-[11px] font-mono text-gray-500">{d.address}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => choosePrinter(d)}
                    disabled={active}
                    className={`rounded-md px-2.5 py-1 text-xs font-semibold ${
                      active
                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        : "bg-white text-blue-700 border border-blue-200 hover:bg-blue-50"
                    }`}
                  >
                    {active ? t("android.printer.in_use") : t("android.printer.use")}
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ) : !loading && !btOff ? (
        <p className="text-xs text-gray-500">{t("android.printer.no_paired")}</p>
      ) : null}

      {status ? (
        <p
          className={`text-xs rounded-lg px-3 py-2 ${
            status.kind === "ok"
              ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
              : "bg-red-50 text-red-700 border border-red-200"
          }`}
        >
          {status.text}
        </p>
      ) : null}
    </section>
  );
}
