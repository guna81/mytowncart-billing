// SPDX-License-Identifier: Apache-2.0
import { useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";

import { t } from "../i18n";
import { useIsPhone } from "../lib/phone";
import { BarcodeScanner } from "./BarcodeScanner";

/**
 * How this browser can scan: live video, or (on a plain http:// page such as the
 * LAN server, where browsers block it) a photo from the phone's camera app.
 * Desktops keep using a USB scanner, and the desktop app's CSP does not allow
 * the WebAssembly decoder.
 */
export function useScanMode(): "live" | "photo" | null {
  const phone = useIsPhone();
  const touch = window.matchMedia?.("(pointer: coarse)").matches ?? false;
  if (isTauri() || !(phone || touch)) return null;
  const media = navigator.mediaDevices as Partial<MediaDevices> | undefined;
  return media?.getUserMedia ? "live" : "photo";
}

export function ScanIcon() {
  return (
    <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true">
      <path strokeLinecap="round" strokeWidth={1.8} d="M4 8V5a1 1 0 011-1h3m8 0h3a1 1 0 011 1v3m0 8v3a1 1 0 01-1 1h-3m-8 0H5a1 1 0 01-1-1v-3M8 8v8m3-8v8m2-8v8m3-8v8" />
    </svg>
  );
}

export const scanButtonCls =
  "flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-blue-600 bg-blue-50 text-blue-700";

/** Scan one code: opens the live scanner, or asks for a photo. `onLive` replaces the one-shot scanner. */
export function ScanButton({ onCode, onLive, testId }: { onCode(code: string): void; onLive?(): void; testId: string }) {
  const mode = useScanMode();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  if (!mode) return null;

  const readPhoto = async (file: File) => {
    setBusy(true);
    try {
      const detector = await (await import("../lib/scanner")).createDetector();
      const found = await detector.detect(file);
      const code = found.find((f) => f.rawValue)?.rawValue;
      if (code) onCode(code);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button
        type="button"
        className={scanButtonCls}
        aria-label={t("scan.title")}
        data-testid={testId}
        disabled={busy}
        onClick={() => {
          setFailed(false);
          if (mode === "photo") fileRef.current?.click();
          else if (onLive) onLive();
          else setOpen(true);
        }}
      >
        {busy ? "…" : <ScanIcon />}
      </button>
      {mode === "photo" ? (
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          capture="environment"
          className="hidden"
          data-testid={`${testId}-file`}
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (file) void readPhoto(file);
          }}
        />
      ) : null}
      {failed ? (
        <button
          type="button"
          role="alert"
          className="fixed inset-x-4 top-4 z-[60] rounded-lg bg-red-600 p-3 text-sm font-semibold text-white shadow-lg"
          onClick={() => setFailed(false)}
        >
          {t("scan.no_code")}
        </button>
      ) : null}
      {open ? (
        <BarcodeScanner
          onCode={(code) => {
            setOpen(false);
            onCode(code);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
