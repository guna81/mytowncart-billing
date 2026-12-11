// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { t } from "./index";

describe("t() plurals", () => {
  it("uses the singular for exactly one", () => {
    expect(t("audit.applied", { count: 1 })).toBe("Adjusted 1 item in inventory.");
    expect(t("audit.applied", { count: 3 })).toBe("Adjusted 3 items in inventory.");
    expect(t("audit.applied", { count: 0 })).toBe("Adjusted 0 items in inventory.");
  });
});
