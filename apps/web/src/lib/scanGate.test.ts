// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";

import { createScanGate } from "./scanGate";

describe("createScanGate", () => {
  it("counts a code once while it stays in view", () => {
    const gate = createScanGate(1500);
    expect(gate("A", 0)).toBe(true);
    for (let t = 200; t <= 5000; t += 200) expect(gate("A", t)).toBe(false);
  });

  it("counts it again after it has been out of view", () => {
    const gate = createScanGate(1500);
    gate("A", 0);
    expect(gate("A", 1600)).toBe(true);
  });

  it("tracks codes separately", () => {
    const gate = createScanGate(1500);
    gate("A", 0);
    expect(gate("B", 100)).toBe(true);
    expect(gate("A", 200)).toBe(false);
  });
});
