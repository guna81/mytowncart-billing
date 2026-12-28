// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("barcode-detector/ponyfill", () => {
  class MockPonyfill {
    options: unknown;
    constructor(options: unknown) {
      this.options = options;
    }
    detect = vi.fn(async () => [{ rawValue: "ponyfill-code" }]);
  }
  return {
    BarcodeDetector: MockPonyfill,
    prepareZXingModule: vi.fn(),
  };
});

vi.mock("zxing-wasm/reader/zxing_reader.wasm?url", () => ({
  default: "/assets/zxing_reader.wasm",
}));

import { createDetector } from "./scanner";

describe("createDetector", () => {
  const originalBarcodeDetector = (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;

  afterEach(() => {
    if (originalBarcodeDetector === undefined) {
      delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;
    } else {
      (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = originalBarcodeDetector;
    }
  });

  it("prefers native BarcodeDetector and filters to supported retail formats", async () => {
    const receivedFormats: string[][] = [];
    const detectMock = vi.fn(async () => [{ rawValue: "8901234567890" }]);

    class FakeNativeDetector {
      static async getSupportedFormats() {
        return ["qr_code", "ean_13", "code_128"];
      }
      constructor(opts?: { formats?: string[] }) {
        receivedFormats.push(opts?.formats ?? []);
      }
      detect = detectMock;
    }

    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = FakeNativeDetector;

    const detector = await createDetector();
    expect(detector.native).toBe(true);
    expect(receivedFormats).toEqual([["ean_13", "code_128"]]);
    expect(await detector.detect({} as ImageBitmapSource)).toEqual([{ rawValue: "8901234567890" }]);
  });

  it("falls back to zxing-wasm ponyfill when native BarcodeDetector is absent", async () => {
    delete (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector;

    const detector = await createDetector();
    expect(detector.native).toBe(false);
    expect(await detector.detect({} as ImageBitmapSource)).toEqual([{ rawValue: "ponyfill-code" }]);
  });

  it("falls back to zxing-wasm ponyfill when native supports no retail formats", async () => {
    class QrOnlyDetector {
      static async getSupportedFormats() {
        return ["qr_code"];
      }
      detect = vi.fn(async () => []);
    }

    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = QrOnlyDetector;

    const detector = await createDetector();
    expect(detector.native).toBe(false);
  });

  it("falls back to zxing-wasm ponyfill when native constructor throws", async () => {
    class BrokenNativeDetector {
      static async getSupportedFormats() {
        return ["ean_13"];
      }
      constructor() {
        throw new Error("init failed");
      }
      detect = vi.fn(async () => []);
    }

    (globalThis as { BarcodeDetector?: unknown }).BarcodeDetector = BrokenNativeDetector;

    const detector = await createDetector();
    expect(detector.native).toBe(false);
  });
});
