// netlify/functions/_shared/materialUsage.js
//
// How much of each item went out to jobs over a date range: A.N.V.I.L.'s
// get_material_usage tool, and the number a monthly order would be sized from.
//
// Pure: jobs and inventory rows in, a report out. Nothing is fetched or written.
//
// HOW A MOVE IS DATED
//
// The rules are the stock count's (src/features/inventory/inventoryCounts.js,
// pullDateOf / returnDateOf), copied rather than imported because that module
// reaches its helpers through the browser bundle's "@/" alias, which the
// functions bundler does not resolve. If the two ever disagree, a usage answer in
// chat and the month's reconciliation would give different numbers for the same
// month, so change both together.
//
//   - A pull is dated by the line's `pulledAt`, stamped the day the material left.
//     Rows older than that stamp fall back through the job's own dates; those are
//     counted (dropping them would understate usage) but reported as estimated.
//   - A top-up (supabase/57) adds to `pulled` on an existing line and records
//     itself in `toppedUp` with its own timestamp. It is dated THERE, not at the
//     original pull: a line pulled in October and topped up in November used the
//     top-up in November. The inventoryCounts version does not split these yet.
//   - A return is dated when the job completed, which is when returns are booked.
//     It counts in the window it came BACK, so a window can show negative net use
//     for an item pulled before it and returned inside it. That is the honest
//     answer for that window, not an error.

const DAY_MS = 86400000;
const MAX_DAYS = 365;
const DEFAULT_DAYS = 30;

const num = (v) => {
  const n = parseFloat(String(v));
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n) => Math.round(n * 100) / 100;

// Every date this code meets is either "YYYY-MM-DD" or starts with it (ISO
// timestamps, and Postgres' now()::text). The first ten characters are the day.
const dayOf = (v) => {
  const s = String(v || "").slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
};

const addDays = (day, n) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

const spanDays = (from, to) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS) + 1;

/**
 * The window to report on, from what the model asked for. Inclusive at both ends:
 * "the last 30 days" on the 30th is the 1st through the 30th.
 * @param {{ from?: string, to?: string, days?: number }} input
 * @param {string} today YYYY-MM-DD
 */
export function resolveWindow(input, today) {
  const from = dayOf(input?.from);
  const to = dayOf(input?.to) || today;
  if (from && from <= to) {
    const days = spanDays(from, to);
    if (days <= MAX_DAYS) return { from, to, days };
    return { from: addDays(to, -(MAX_DAYS - 1)), to, days: MAX_DAYS };
  }
  const asked = Number(input?.days);
  const days =
    Number.isFinite(asked) && asked >= 1 ? Math.min(Math.floor(asked), MAX_DAYS) : DEFAULT_DAYS;
  return { from: addDays(today, -(days - 1)), to: today, days };
}

const fallbackPullDate = (job) =>
  job?.pulledAt ||
  job?.approved ||
  job?.completed ||
  job?.completedAt ||
  job?.created ||
  job?.createdAt;

const returnDate = (job, line) =>
  job?.completed || job?.completedAt || line?.pulledAt || fallbackPullDate(job);

/**
 * @param {Object} args
 * @param {Object[]} args.jobs        Rows from `jobs` (items/materials, dates, po, status).
 * @param {Object[]} args.inventory   Rows from `inventory` (id, name, unit, batches).
 * @param {string}   args.from        YYYY-MM-DD, inclusive.
 * @param {string}   args.to          YYYY-MM-DD, inclusive.
 * @param {string}  [args.itemName]   Only items whose name contains this.
 * @param {boolean} [args.showCost]   Include material cost. Off unless the caller may see prices.
 */
export function buildMaterialUsage({ jobs, inventory, from, to, itemName, showCost = false }) {
  const inWindow = (d) => {
    const day = dayOf(d);
    return !!day && day >= from && day <= to;
  };

  const rows = new Map();
  const rowFor = (line) => {
    let r = rows.get(line.iid);
    if (!r) {
      r = {
        pulled: 0,
        returned: 0,
        cost: 0,
        jobs: new Set(),
        lineName: line.iname || line.name,
        lineUnit: line.unit,
      };
      rows.set(line.iid, r);
    }
    return r;
  };

  let estimated = 0;

  for (const job of jobs || []) {
    if (!job || job.status === "draft") continue;
    const jobKey = job.id || job.po;
    for (const line of job.items || job.materials || []) {
      if (!line?.iid) continue;
      const price = num(line.priceAtPull);
      const pulled = num(line.pulled);
      const returned = num(line.returned);

      const topUps = (Array.isArray(line.toppedUp) ? line.toppedUp : []).filter(
        (t) => num(t?.qty) > 0,
      );
      const topUpTotal = Math.min(
        topUps.reduce((s, t) => s + num(t.qty), 0),
        pulled,
      );
      const basePulled = pulled - topUpTotal;
      const baseDate = line.pulledAt || fallbackPullDate(job);

      let outQty = 0;
      let usedFallback = false;
      if (basePulled > 0 && inWindow(baseDate)) {
        outQty += basePulled;
        usedFallback = !line.pulledAt;
      }
      for (const t of topUps) {
        if (inWindow(t.at || baseDate)) outQty += num(t.qty);
      }
      const backQty = returned > 0 && inWindow(returnDate(job, line)) ? returned : 0;

      if (!outQty && !backQty) continue;
      if (usedFallback) estimated += 1;
      const r = rowFor(line);
      r.pulled += outQty;
      r.returned += backQty;
      r.cost += (outQty - backQty) * price;
      r.jobs.add(jobKey);
    }
  }

  const invById = new Map((inventory || []).map((i) => [i.id, i]));
  const days = spanDays(from, to);
  const needle = itemName ? String(itemName).toLowerCase() : null;

  // Counted over the items actually reported, so "tape" narrows the job count too.
  const jobsCounted = new Set();

  const items = [...rows.entries()]
    .map(([iid, r]) => {
      const item = invById.get(iid);
      const onHand = item ? round2((item.batches || []).reduce((s, b) => s + num(b.rem), 0)) : null;
      const net = round2(r.pulled - r.returned);
      const perDay = net / days;
      return {
        _jobs: r.jobs,
        name: item?.name || r.lineName || "Unknown item",
        unit: item?.unit || r.lineUnit || null,
        pulled: round2(r.pulled),
        returned: round2(r.returned),
        net_used: net,
        jobs: r.jobs.size,
        on_hand: onHand,
        // How long what is on the shelf lasts if the next stretch looks like this
        // one. Null when nothing was used, rather than "forever".
        days_of_stock_left: onHand !== null && perDay > 0 ? Math.floor(onHand / perDay) : null,
        ...(showCost ? { cost: round2(r.cost) } : {}),
      };
    })
    .filter((i) => !needle || i.name.toLowerCase().includes(needle))
    .sort((a, b) => b.net_used - a.net_used || a.name.localeCompare(b.name))
    .map(({ _jobs, ...item }) => {
      for (const j of _jobs) jobsCounted.add(j);
      return item;
    });

  return {
    from,
    to,
    days,
    items,
    totals: {
      items_used: items.length,
      jobs_counted: jobsCounted.size,
      lines_with_estimated_dates: estimated,
      ...(showCost ? { cost: round2(items.reduce((s, i) => s + i.cost, 0)) } : {}),
    },
  };
}
