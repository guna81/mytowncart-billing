// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from "vitest";
import { generateGstr1Dataset, type ReportBill } from "../src";

const bill = (placeOfSupply: string): ReportBill => ({
  id: 1, number: "INV-1", status: "active", createdAt: "2026-01-01T10:00:00+05:30",
  subtotalPaise: 10000, taxPaise: 1800, totalPaise: 11800,
  snapshotJson: JSON.stringify({ placeOfSupply, lines: [{ unit: "kg" }] }),
  lines: [{ itemId: 1, nameSnapshot: "Rice", qtyMilli: 1000, totalPaise: 11800, taxPaise: 1800, hsnCode: "1006" }],
  payments: [],
});

describe("GSTR-1 from saved bill details", () => {
  it("reports IGST and the other state for an inter-state sale", () => {
    const data = generateGstr1Dataset([bill("29")], new Map(), [], "33");
    expect(data.hsnRows[0]).toMatchObject({ hsnCode: "1006", uqc: "KGS", integratedTax: "18.00", centralTax: "0.00" });
    expect(data.b2csRows[0]).toMatchObject({ placeOfSupply: "29", ratePct: "18%" });
  });

  it("splits CGST and SGST within the shop's state", () => {
    const data = generateGstr1Dataset([bill("33")], new Map(), [], "33");
    expect(data.hsnRows[0]).toMatchObject({ integratedTax: "0.00", centralTax: "9.00", stateTax: "9.00" });
  });
});
