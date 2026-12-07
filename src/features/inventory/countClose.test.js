// Closing a count makes the Inventory tab match the shelf, and records each gap
// as material lost or extra so Reports can say how much is disappearing.
import { describe, it, expect, vi } from "vitest";

vi.mock("@/shared/utils/supabase", () => ({
  supabase: {},
  updateRowStrict: vi.fn(),
  getAccessToken: vi.fn(),
}));

const { countCorrections, movementByItem, buildCountLines, bleedReport, COUNT_REF_PREFIX } =
  await import("./inventoryCounts");
const { applyStockCorrection } = await import("./AdjustStockModal");
const { batchKind, tot } = await import("@/shared/utils/helpers");

const receipt = (rcvd, qty, rem = qty) => ({
  id: `b_${rcvd}_${qty}`,
  rcvd,
  qty,
  price: 10,
  rem,
  ref: "PO-1",
  by: "u1",
});

describe("countCorrections", () => {
  it("lists only counted lines that differ from Inventory, with the change to apply", () => {
    const lines = [
      { iid: "lost", counted: 30, expected: 34, variance: -4 },
      { iid: "extra", counted: 12, expected: 10, variance: 2 },
      { iid: "match", counted: 5, expected: 5, variance: 0 },
      { iid: "skipped", counted: null, expected: 9, variance: null },
    ];
    expect(countCorrections(lines)).toEqual([
      { iid: "lost", delta: -4 },
      { iid: "extra", delta: 2 },
    ]);
  });
});

describe("the stock change a closed count writes", () => {
  it("sets stock to the counted number, and is labelled as the count", () => {
    const live = [receipt("2026-11-01", 34)];
    const out = applyStockCorrection(live, 36, {
      byUserId: "u1",
      refLabel: `${COUNT_REF_PREFIX} — Week 49`,
    });
    expect(tot({ batches: out })).toBe(36);
    const added = out.find((b) => b.ref.startsWith(COUNT_REF_PREFIX));
    expect(batchKind(added)).toBe("count");
  });

  it("is not counted again as received or adjusted on the next sheet", () => {
    // Week 49 closed with 36 counted and wrote +2 on Dec 7. Week 50 opens from 36;
    // reading the +2 as a delivery would expect 38.
    const item = {
      id: "t",
      name: "3M Tape",
      batches: [
        receipt("2026-11-01", 34),
        { ...receipt("2026-12-07", 2), id: "b_count", ref: `${COUNT_REF_PREFIX} — Week 49` },
      ],
    };
    expect(movementByItem(item, "2026-W50")).toEqual({ received: 0, adjusted: 0, shortfall: 0 });
    const [line] = buildCountLines([item], [], "2026-W50", {
      previousLines: [{ iid: "t", counted: 36 }],
    });
    expect(line.expected).toBe(36);
    expect(line.corrections).toBe(0);
  });

  it("keeps the old Manual Adjustment label when no other is given", () => {
    const out = applyStockCorrection([receipt("2026-11-01", 1)], 3, { byUserId: "u1" });
    expect(out.at(-1).ref).toBe("Manual Adjustment");
  });
});

describe("bleedReport", () => {
  const counts = [
    {
      period: "2026-W49",
      status: "closed",
      lines: [
        { iid: "t", name: "3M Tape", unit: "roll", counted: 30, variance: -4, price: 25 },
        { iid: "n", name: "Nails", unit: "box", counted: 12, variance: 2, price: 40 },
        { iid: "v", name: "Vent", unit: "ea", counted: null, variance: null, price: 9 },
      ],
    },
    {
      period: "2026-10",
      status: "closed",
      lines: [{ iid: "t", name: "3M Tape", unit: "roll", counted: 40, variance: -1, price: 25 }],
    },
    { period: "2026-W50", status: "open", lines: [] },
  ];

  it("totals lost and extra per closed count, newest first", () => {
    const r = bleedReport(counts);
    expect(r.periods.map((p) => p.period)).toEqual(["2026-W49", "2026-10"]);
    expect(r.periods[0]).toMatchObject({
      lostUnits: 4,
      lostValue: 100,
      extraUnits: 2,
      extraValue: 80,
      netValue: -20,
      itemsCounted: 2,
    });
  });

  it("totals every closed count together", () => {
    const r = bleedReport(counts);
    expect(r.totals).toMatchObject({ lostValue: 125, extraValue: 80, netValue: -45, counts: 2 });
  });

  it("ranks items by the value lost across all counts", () => {
    const r = bleedReport(counts);
    expect(r.items[0]).toMatchObject({ iid: "t", name: "3M Tape", lostUnits: 5, lostValue: 125 });
    expect(r.items[1]).toMatchObject({ iid: "n", extraUnits: 2, extraValue: 80, lostUnits: 0 });
  });
});
