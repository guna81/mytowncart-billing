// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, unknown>();
const idbSetSpy = vi.fn(async (k: string, v: unknown) => {
  // Yield to expose concurrent races if unguarded.
  await Promise.resolve();
  store.set(k, v);
});

vi.mock("./idb", () => ({
  idbGet: async (k: string) => {
    await Promise.resolve();
    return store.get(k);
  },
  idbSet: (...args: [string, unknown]) => idbSetSpy(...args),
  idbDelete: async (k: string) => {
    store.delete(k);
  },
}));

const { hostedInvoke, _resetDeviceKeyCacheForTest } = await import("./keystore");

describe("hosted keystore", () => {
  beforeEach(() => {
    store.clear();
    idbSetSpy.mockClear();
    _resetDeviceKeyCacheForTest();
  });

  it("generates device.key only once under concurrent secret writes", async () => {
    await Promise.all([
      hostedInvoke("keychain_set", { key: "k1", value: "v1" }),
      hostedInvoke("keychain_set", { key: "k2", value: "v2" }),
      hostedInvoke("keychain_set", { key: "k3", value: "v3" }),
    ]);

    const deviceKeyWrites = idbSetSpy.mock.calls.filter(([k]) => k === "device.key");
    expect(deviceKeyWrites).toHaveLength(1);
    expect(await hostedInvoke<string | null>("keychain_get", { key: "k1" })).toBe("v1");
    expect(await hostedInvoke<string | null>("keychain_get", { key: "k2" })).toBe("v2");
    expect(await hostedInvoke<string | null>("keychain_get", { key: "k3" })).toBe("v3");
  });
});
