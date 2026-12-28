// SPDX-License-Identifier: Apache-2.0
// Camera barcode reading. Loaded on demand. Prefers the browser/WebView's
// native BarcodeDetector (ML Kit on Android) and falls back to zxing-wasm
// whose .wasm is bundled with the app so scanning works offline.
import { BarcodeDetector as PonyfillBarcodeDetector, prepareZXingModule } from "barcode-detector/ponyfill";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

prepareZXingModule({
  overrides: {
    locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path),
  },
});

// Retail and label formats only: no QR, so a UPI code on the counter is ignored.
export const RETAIL_FORMATS = ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"] as const;

export interface ScannerDetector {
  native: boolean;
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue: string }>>;
}

interface NativeBarcodeDetectorCtor {
  new (options?: { formats?: string[] }): {
    detect(source: ImageBitmapSource): Promise<Array<{ rawValue: string }>>;
  };
  getSupportedFormats?: () => Promise<string[]>;
}

export const createDetector = async (): Promise<ScannerDetector> => {
  const NativeCtor = (globalThis as { BarcodeDetector?: NativeBarcodeDetectorCtor }).BarcodeDetector;
  if (typeof NativeCtor === "function") {
    try {
      const supported =
        typeof NativeCtor.getSupportedFormats === "function"
          ? await NativeCtor.getSupportedFormats()
          : [...RETAIL_FORMATS];
      const formats = RETAIL_FORMATS.filter((f) => supported.includes(f));
      if (formats.length > 0) {
        const nativeDetector = new NativeCtor({ formats });
        return {
          native: true,
          detect: (source) => nativeDetector.detect(source),
        };
      }
    } catch {
      /* fall back to zxing-wasm ponyfill */
    }
  }
  const ponyfill = new PonyfillBarcodeDetector({ formats: [...RETAIL_FORMATS] });
  return {
    native: false,
    detect: (source) => ponyfill.detect(source),
  };
};

/** Fetch the decoder ahead of time so the service worker has it for offline use. */
export const preloadDecoder = async (): Promise<void> => {
  await fetch(wasmUrl);
};
