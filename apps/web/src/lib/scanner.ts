// SPDX-License-Identifier: Apache-2.0
// Camera barcode reading. Loaded on demand. The decoder's .wasm is bundled with
// the app (the library's default is a CDN), so scanning works offline.
import { BarcodeDetector, prepareZXingModule } from "barcode-detector/ponyfill";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

prepareZXingModule({
  overrides: {
    locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path),
  },
});

// Retail and label formats only: no QR, so a UPI code on the counter is ignored.
export const createDetector = () =>
  new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "itf"] });

/** Fetch the decoder ahead of time so the service worker has it for offline use. */
export const preloadDecoder = async (): Promise<void> => {
  await fetch(wasmUrl);
};
