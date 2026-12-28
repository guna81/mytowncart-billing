// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { t } from "../i18n";
import { createScanGate } from "../lib/scanGate";

const SCAN_EVERY_MS = 150;

function beep(): void {
  navigator.vibrate?.(80);
  try {
    const audio = new AudioContext();
    const tone = audio.createOscillator();
    tone.frequency.value = 1200;
    tone.connect(audio.destination);
    tone.start();
    tone.stop(audio.currentTime + 0.08);
    tone.onended = () => void audio.close();
  } catch {
    /* no sound available */
  }
}

export function BarcodeScanner({
  onCode,
  onClose,
  footer,
}: {
  onCode(code: string): void | Promise<void>;
  onClose(): void;
  footer?: ReactNode;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const trackRef = useRef<MediaStreamTrack | null>(null);
  const onCodeRef = useRef(onCode);
  onCodeRef.current = onCode;
  const [error, setError] = useState<string | null>(null);
  const [hasTorch, setHasTorch] = useState(false);
  const [torchOn, setTorchOn] = useState(false);
  // Phones stop the camera when the app goes to the background; restart it.
  const [session, setSession] = useState(0);

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible" && trackRef.current?.readyState === "ended") {
        setSession((n) => n + 1);
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, []);

  useEffect(() => {
    let stopped = false;
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const gate = createScanGate();
    setError(null);

    void (async () => {
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        });
        const video = videoRef.current;
        if (stopped || !video) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        const track = stream.getVideoTracks()[0] ?? null;
        trackRef.current = track;
        setTorchOn(false);
        const caps = track?.getCapabilities?.() as
          | { torch?: boolean; focusMode?: string[] }
          | undefined;
        setHasTorch(Boolean(caps?.torch));
        if (caps?.focusMode?.includes("continuous")) {
          try {
            await track?.applyConstraints({
              advanced: [{ focusMode: "continuous" } as MediaTrackConstraintSet],
            });
          } catch {
            /* device rejected continuous focus constraint */
          }
        }
        video.srcObject = stream;
        await video.play();
        const detector = await (await import("../lib/scanner")).createDetector();
        // Reusable 2D canvas for the WASM fallback: avoids barcode-detector/ponyfill's
        // per-tick OffscreenCanvas allocation, which yields blank frames in Android WebView.
        const canvas = detector.native ? null : document.createElement("canvas");
        const ctx = canvas?.getContext("2d", { willReadFrequently: true }) ?? null;

        const tick = async () => {
          if (stopped) return;
          try {
            if (video.readyState >= video.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0) {
              let source: ImageBitmapSource = video;
              if (canvas && ctx) {
                if (canvas.width !== video.videoWidth || canvas.height !== video.videoHeight) {
                  canvas.width = video.videoWidth;
                  canvas.height = video.videoHeight;
                }
                ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
                source = ctx.getImageData(0, 0, canvas.width, canvas.height);
              }
              const found = await detector.detect(source);
              for (const { rawValue } of found) {
                if (stopped || !rawValue || !gate(rawValue, Date.now())) continue;
                beep();
                await onCodeRef.current(rawValue);
              }
            }
          } catch (err: unknown) {
            console.error("[BarcodeScanner] detect failed", err);
            if (!stopped) setError(t("scan.failed"));
          }
          if (!stopped) timer = setTimeout(() => void tick(), SCAN_EVERY_MS);
        };
        void tick();
      } catch (err: unknown) {
        console.error("[BarcodeScanner] start failed", err);
        if (stopped) return;
        const denied = err instanceof DOMException && err.name === "NotAllowedError";
        setError(t(denied ? "scan.denied" : "scan.failed"));
      }
    })();

    return () => {
      stopped = true;
      clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [session]);

  const toggleTorch = async () => {
    const next = !torchOn;
    try {
      await trackRef.current?.applyConstraints({ advanced: [{ torch: next } as MediaTrackConstraintSet] });
      setTorchOn(next);
    } catch {
      setHasTorch(false);
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-black text-white pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
      role="dialog"
      aria-label={t("scan.title")}
      data-testid="scanner"
    >
      <div className="flex items-center justify-between gap-2 p-3">
        <p className="font-semibold">{t("scan.title")}</p>
        <div className="flex gap-2">
          {hasTorch ? (
            <button
              type="button"
              aria-pressed={torchOn}
              className="h-11 rounded-lg border border-white/40 px-4 text-sm font-semibold"
              onClick={() => void toggleTorch()}
            >
              {t("scan.torch")}
            </button>
          ) : null}
          <button
            type="button"
            data-testid="scanner-close"
            className="h-11 rounded-lg bg-white px-4 text-sm font-semibold text-gray-900"
            onClick={onClose}
          >
            {t("scan.done")}
          </button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <video ref={videoRef} className="h-full w-full object-cover" muted playsInline />
        <div className="pointer-events-none absolute left-[8%] right-[8%] top-1/2 h-32 -translate-y-1/2 rounded-xl border-2 border-white/80" />
      </div>
      <div className="min-h-24 p-3 text-center text-sm" aria-live="polite">
        {error ? <p className="text-red-300">{error}</p> : (footer ?? <p>{t("scan.hint")}</p>)}
      </div>
    </div>,
    document.body,
  );
}
