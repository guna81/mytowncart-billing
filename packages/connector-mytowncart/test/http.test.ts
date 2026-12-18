// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { Http, MarketplaceError } from "../src/http";

function makeHttp(fetch: ConstructorParameters<typeof Http>[0]["fetch"]): Http {
  return new Http({
    baseUrl: "https://api.example/api/v1/integrations",
    appVersion: "0.1.9",
    fetch,
  });
}

describe("Http.download timeout", () => {
  it("aborts a stalled fetch after timeoutMs", async () => {
    let sawSignal: AbortSignal | null | undefined;
    const http = makeHttp((_url, init) => {
      sawSignal = init?.signal;
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
      });
    });

    await expect(http.download("https://media.example/a.webp", 1024, 20)).rejects.toMatchObject({
      name: "MarketplaceError",
      code: "network_error",
      message: "Photo download timed out.",
      status: 0,
    });
    expect(sawSignal?.aborted).toBe(true);
  });

  it("aborts a stalled body read after timeoutMs", async () => {
    const http = makeHttp((_url, init) => {
      const fakeResponse = {
        ok: true,
        status: 200,
        headers: new Headers(),
        arrayBuffer: () =>
          new Promise<ArrayBuffer>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
          }),
      } as unknown as Response;
      return Promise.resolve(fakeResponse);
    });

    await expect(http.download("https://media.example/a.webp", 1024, 20)).rejects.toBeInstanceOf(MarketplaceError);
  });

  it("returns bytes when download finishes before timeout", async () => {
    const payload = new Uint8Array([1, 2, 3, 4]);
    const http = makeHttp(async () => new Response(payload, { status: 200 }));
    expect(await http.download("https://media.example/a.webp", 1024, 500)).toEqual(payload);
  });
});
