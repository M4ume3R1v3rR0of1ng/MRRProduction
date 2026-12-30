import { describe, it, expect } from "vitest";
import { buildLowStockPush } from "../send-alert.js";
import { buildLowStockDigestPush } from "../anvil-lowstock-notice.js";

describe("low-stock push text", () => {
  it("names the item and how much is left against its line", () => {
    expect(
      buildLowStockPush({
        itemName: "OSB 7/16",
        currentStock: 4,
        unit: "sheets",
        alertThreshold: 10,
      }),
    ).toEqual({
      title: "Low stock: OSB 7/16",
      body: "4 sheets left, below the low-stock line of 10 sheets.",
    });
  });

  it("copes with a missing unit", () => {
    expect(buildLowStockPush({ itemName: "Caulk", currentStock: 0, alertThreshold: 5 }).body).toBe(
      "0 left, below the low-stock line of 5.",
    );
  });

  it("counts the Monday items", () => {
    expect(buildLowStockDigestPush("MRR", 1).body).toMatch(/^1 item is at or below/);
    expect(buildLowStockDigestPush("MRR", 7)).toEqual({
      title: "MRR: Monday low-stock list",
      body: "7 items are at or below the low-stock line. Open Inventory to reorder.",
    });
  });
});
