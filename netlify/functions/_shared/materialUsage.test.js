import { describe, it, expect } from "vitest";
import { buildMaterialUsage, resolveWindow } from "./materialUsage.js";

const inv = [
  { id: "osb", name: "OSB 7/16", unit: "sheet", batches: [{ rem: 40 }, { rem: 13 }] },
  { id: "tape", name: "3M Tape", unit: "roll", batches: [{ rem: 15 }] },
  { id: "vent", name: "Ridge Vent", unit: "pc", batches: [] },
];

const job = (over) => ({ po: "PO-1", status: "completed", items: [], ...over });
const window = { from: "2026-11-01", to: "2026-11-30" };

const byName = (res, name) => res.items.find((i) => i.name === name);

describe("buildMaterialUsage", () => {
  it("nets pulls against returns for lines pulled inside the window", () => {
    const res = buildMaterialUsage({
      jobs: [
        job({
          completed: "2026-11-12",
          items: [{ iid: "osb", pulled: 20, returned: 3, pulledAt: "2026-11-10" }],
        }),
      ],
      inventory: inv,
      ...window,
    });
    expect(byName(res, "OSB 7/16")).toMatchObject({ pulled: 20, returned: 3, net_used: 17 });
  });

  it("leaves out pulls dated before the window, and counts a return when it came back", () => {
    const res = buildMaterialUsage({
      jobs: [
        job({
          completed: "2026-11-03",
          items: [{ iid: "osb", pulled: 10, returned: 2, pulledAt: "2026-10-28" }],
        }),
      ],
      inventory: inv,
      ...window,
    });
    // Pulled in October, 2 came back in November: November's net is -2.
    expect(byName(res, "OSB 7/16")).toMatchObject({ pulled: 0, returned: 2, net_used: -2 });
  });

  it("dates each top-up on its own day instead of the original pull", () => {
    const res = buildMaterialUsage({
      jobs: [
        job({
          items: [
            {
              iid: "tape",
              pulled: 9, // 6 originally in October, topped up by 3 in November
              pulledAt: "2026-10-20",
              toppedUp: [{ qty: 3, at: "2026-11-05 14:02:11.1+00" }],
            },
          ],
        }),
      ],
      inventory: inv,
      ...window,
    });
    expect(byName(res, "3M Tape")).toMatchObject({ pulled: 3, net_used: 3 });
  });

  it("skips drafts, which have pulled nothing", () => {
    const res = buildMaterialUsage({
      jobs: [job({ status: "draft", items: [{ iid: "osb", pulled: 5, pulledAt: "2026-11-10" }] })],
      inventory: inv,
      ...window,
    });
    expect(res.items).toEqual([]);
  });

  it("sums across jobs, counts the jobs, and sorts heaviest use first", () => {
    const res = buildMaterialUsage({
      jobs: [
        job({ po: "A", items: [{ iid: "tape", pulled: 2, pulledAt: "2026-11-02" }] }),
        job({
          po: "B",
          items: [
            { iid: "osb", pulled: 8, pulledAt: "2026-11-04" },
            { iid: "tape", pulled: 1, pulledAt: "2026-11-04" },
          ],
        }),
      ],
      inventory: inv,
      ...window,
    });
    expect(res.items.map((i) => i.name)).toEqual(["OSB 7/16", "3M Tape"]);
    expect(byName(res, "3M Tape")).toMatchObject({ net_used: 3, jobs: 2 });
    expect(res.totals.jobs_counted).toBe(2);
  });

  it("reports on hand and how long it lasts at this window's rate", () => {
    const res = buildMaterialUsage({
      jobs: [job({ items: [{ iid: "osb", pulled: 30, pulledAt: "2026-11-15" }] })],
      inventory: inv,
      ...window,
    });
    // 30 used over 30 days = 1/day; 53 on hand.
    expect(byName(res, "OSB 7/16")).toMatchObject({ on_hand: 53, days_of_stock_left: 53 });
  });

  it("marks usage dated from a fallback job date as estimated", () => {
    const res = buildMaterialUsage({
      jobs: [job({ approved: "2026-11-08", items: [{ iid: "osb", pulled: 4 }] })],
      inventory: inv,
      ...window,
    });
    expect(byName(res, "OSB 7/16").pulled).toBe(4);
    expect(res.totals.lines_with_estimated_dates).toBe(1);
  });

  it("withholds cost unless asked to show it", () => {
    const jobs = [
      job({
        items: [{ iid: "osb", pulled: 10, returned: 0, pulledAt: "2026-11-04", priceAtPull: 12.5 }],
      }),
    ];
    expect(
      byName(buildMaterialUsage({ jobs, inventory: inv, ...window }), "OSB 7/16"),
    ).not.toHaveProperty("cost");
    expect(
      byName(buildMaterialUsage({ jobs, inventory: inv, ...window, showCost: true }), "OSB 7/16")
        .cost,
    ).toBe(125);
  });

  it("narrows to an item name", () => {
    const res = buildMaterialUsage({
      jobs: [
        job({
          items: [
            { iid: "osb", pulled: 8, pulledAt: "2026-11-04" },
            { iid: "tape", pulled: 1, pulledAt: "2026-11-04" },
          ],
        }),
      ],
      inventory: inv,
      ...window,
      itemName: "tape",
    });
    expect(res.items.map((i) => i.name)).toEqual(["3M Tape"]);
    expect(res.totals.jobs_counted).toBe(1);
  });

  it("still names an item that has since been deleted from inventory", () => {
    const res = buildMaterialUsage({
      jobs: [
        job({
          items: [
            { iid: "gone", iname: "Old Flashing", unit: "pc", pulled: 2, pulledAt: "2026-11-04" },
          ],
        }),
      ],
      inventory: inv,
      ...window,
    });
    expect(byName(res, "Old Flashing")).toMatchObject({ net_used: 2, on_hand: null });
  });
});

describe("resolveWindow", () => {
  const today = "2026-11-30";

  it("defaults to the last 30 days, today included", () => {
    expect(resolveWindow({}, today)).toEqual({ from: "2026-11-01", to: "2026-11-30", days: 30 });
  });

  it("takes a day count", () => {
    expect(resolveWindow({ days: 7 }, today)).toEqual({
      from: "2026-11-24",
      to: "2026-11-30",
      days: 7,
    });
  });

  it("takes explicit dates, and caps the span at a year", () => {
    expect(resolveWindow({ from: "2026-10-01", to: "2026-10-31" }, today).days).toBe(31);
    expect(resolveWindow({ days: 5000 }, today).days).toBe(365);
  });

  it("ignores a malformed or backwards range", () => {
    expect(resolveWindow({ from: "last month" }, today).days).toBe(30);
    expect(resolveWindow({ from: "2026-11-20", to: "2026-11-01" }, today).days).toBe(30);
  });
});
