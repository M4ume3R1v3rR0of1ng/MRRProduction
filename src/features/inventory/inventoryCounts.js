// src/features/inventory/inventoryCounts.js
//
// Stock reconciliation: what the books SAY should be on the shelf versus what
// someone physically counted, and the gap between them. Monthly or weekly — see
// the cadence block below.
//
// That gap is the whole point. Every other number in this app is derived from the
// books, so the books can never disagree with themselves — an item reads -1 and the
// system is perfectly consistent about it. Only a physical count introduces an
// outside fact, and only then can "we are losing about 3% of our ridge vent" be
// said at all.
//
// Everything here is pure. The batch list and the job list are the inputs; nothing
// is fetched, nothing is written. That keeps the arithmetic testable, which matters
// because these numbers accuse people of losing material.

import { formatDay, parseDay, tot, newestPrice, batchKind } from "@/shared/utils/helpers";

// ─────────────────────────────────────────────────────────────────────────────
// CADENCE
//
// A period is either a calendar month, "2026-10", or an ISO week, "2026-W41".
// The STRING SHAPE IS the cadence — there is no separate column or flag saying
// which kind a row is, because two sources of truth for that would be one too
// many. cadenceOf() reads it back off any period string.
//
// ONE CADENCE AT A TIME, per company, stored in settings(key =
// 'inventory_count_cadence'). Weekly and monthly counts deliberately do NOT
// coexist as parallel chains: a week sits inside a month, so the same receipts
// and the same job usage would be reconciled twice, and "last period's counted
// number" — the one input the whole chain depends on — would have two answers.
// See the same warning in supabase/20_inventory_counts.sql.
//
// Switching cadence is safe and does not need a cutover: the chain looks
// backwards by DATE (see previousClosedCount), not by period name, so the first
// weekly count after a switch still opens from the last monthly count that
// closed before it.
// ─────────────────────────────────────────────────────────────────────────────

export const MONTHLY = "monthly";
export const WEEKLY = "weekly";
export const CADENCES = [MONTHLY, WEEKLY];

const MONTH_RE = /^(\d{4})-(0[1-9]|1[0-2])$/;
const WEEK_RE = /^(\d{4})-W(0[1-9]|[1-4]\d|5[0-3])$/;

// Which kind of period this string is, or null if it is neither. Anything
// reading a stored period goes through this rather than sniffing for a "W".
export const cadenceOf = (period) => {
  const p = String(period ?? "");
  if (MONTH_RE.test(p)) return MONTHLY;
  if (WEEK_RE.test(p)) return WEEKLY;
  return null;
};

const DAY_MS = 86400000;

// Monday-as-0 index. JS getDay() is Sunday-as-0, and every ISO week calculation
// below counts from Monday, so doing this conversion in one place is what keeps
// the off-by-one out of the rest of the file.
const mondayIndex = (date) => (date.getDay() + 6) % 7;

// The ISO year and week number a date falls in.
//
// ISO 8601 weeks run Monday to Sunday, and week 1 is the week containing the
// first Thursday of January. The consequence worth knowing: the ISO YEAR is not
// always the calendar year. 2026-12-31 is a Thursday, so it belongs to week 53
// of 2026; but 2027-01-01 (Friday) is in that SAME week, and is therefore
// "2026-W53", not "2027-W01". Deriving the year from getFullYear() instead of
// from the week's own Thursday is the classic way to file a day into a week that
// does not contain it.
export function isoWeekParts(date) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  // Step to the Thursday of this week; whichever year that Thursday is in is the
  // ISO year, by definition of week 1 above.
  d.setDate(d.getDate() - mondayIndex(d) + 3);
  const isoYear = d.getFullYear();
  const jan4 = new Date(isoYear, 0, 4);
  const week1Thursday = new Date(isoYear, 0, 4 - mondayIndex(jan4) + 3);
  const week = 1 + Math.round((d - week1Thursday) / (7 * DAY_MS));
  return { isoYear, week };
}

// The Monday that starts a given ISO week. The inverse of isoWeekParts.
export function isoWeekStart(isoYear, week) {
  const jan4 = new Date(isoYear, 0, 4);
  const week1Monday = new Date(isoYear, 0, 4 - mondayIndex(jan4));
  week1Monday.setDate(week1Monday.getDate() + (week - 1) * 7);
  return week1Monday;
}

// A date to the period that contains it, at the cadence asked for.
//
// Derived through formatDay(parseDay(x)) rather than by slicing the raw string.
// Batch dates are already local calendar days, but job timestamps are UTC ISO
// strings — slicing those directly files a job completed at 8pm on Jan 31 (which
// is Feb 1 in UTC) into February, and period-boundary work is exactly when
// someone is watching these numbers.
export const periodOf = (d, cadence = MONTHLY) => {
  if (!d) return null;
  const day = parseDay(formatDay(parseDay(d)));
  if (cadence === WEEKLY) {
    const { isoYear, week } = isoWeekParts(day);
    return `${isoYear}-W${String(week).padStart(2, "0")}`;
  }
  return formatDay(day).slice(0, 7);
};

export const currentPeriod = (cadence = MONTHLY) => periodOf(new Date(), cadence);

// First and last calendar day of a period, as "YYYY-MM-DD".
//
// These are what make the rest of the file cadence-blind: every "is this date in
// this period" question becomes a string comparison against these two bounds,
// and ISO-format dates compare correctly as strings.
export const periodStart = (period) => {
  const kind = cadenceOf(period);
  if (kind === WEEKLY) {
    const [, y, w] = WEEK_RE.exec(String(period));
    return formatDay(isoWeekStart(Number(y), Number(w)));
  }
  if (kind === MONTHLY) {
    const [, y, m] = MONTH_RE.exec(String(period));
    return formatDay(new Date(Number(y), Number(m) - 1, 1));
  }
  return null;
};

export const periodEnd = (period) => {
  const kind = cadenceOf(period);
  if (kind === WEEKLY) {
    const [, y, w] = WEEK_RE.exec(String(period));
    const d = isoWeekStart(Number(y), Number(w));
    d.setDate(d.getDate() + 6); // Monday + 6 = Sunday
    return formatDay(d);
  }
  if (kind === MONTHLY) {
    const [, y, m] = MONTH_RE.exec(String(period));
    // Day 0 of the NEXT month is the last day of this one, which avoids having to
    // know which months have 31 days or whether February is leaping.
    return formatDay(new Date(Number(y), Number(m), 0));
  }
  return null;
};

// Does `period` contain the day `d`? The cadence-general replacement for
// comparing periodOf(d) against a period string, which only worked while every
// period was the same kind.
export const periodContains = (period, d) => {
  if (!d) return false;
  const start = periodStart(period);
  const end = periodEnd(period);
  if (!start || !end) return false;
  const day = formatDay(parseDay(d));
  return day >= start && day <= end;
};

// Shift a period by n of its own units: months for a month, weeks for a week.
//
// "2026-01" shifted by -1 gives "2025-12"; "2026-W01" shifted by -1 gives
// "2025-W53". Both go via a real date rather than by decrementing the number in
// the string, which is what keeps week 1 and January from underflowing into a
// week 0 or a month 0 that do not exist.
export const shiftPeriod = (period, n) => {
  const kind = cadenceOf(period);
  if (kind === WEEKLY) {
    const d = parseDay(periodStart(period));
    d.setDate(d.getDate() + n * 7);
    return periodOf(d, WEEKLY);
  }
  if (kind === MONTHLY) {
    const [, y, m] = MONTH_RE.exec(String(period));
    // Day 1 keeps the arithmetic away from the 31st-of-February class of bug.
    return formatDay(new Date(Number(y), Number(m) - 1 + n, 1)).slice(0, 7);
  }
  return period;
};

export const periodLabel = (period) => {
  const kind = cadenceOf(period);
  if (kind === WEEKLY) {
    const [, , w] = WEEK_RE.exec(String(period));
    const start = parseDay(periodStart(period));
    const end = parseDay(periodEnd(period));
    const sameMonth = start.getMonth() === end.getMonth();
    const from = start.toLocaleDateString("en-US", { month: "short", day: "numeric" });
    const to = end.toLocaleDateString(
      "en-US",
      sameMonth ? { day: "numeric" } : { month: "short", day: "numeric" },
    );
    return `Week ${Number(w)} · ${from}–${to}, ${end.getFullYear()}`;
  }
  if (kind === MONTHLY) {
    const [, y, m] = MONTH_RE.exec(String(period));
    return new Date(Number(y), Number(m) - 1, 1).toLocaleDateString("en-US", {
      month: "long",
      year: "numeric",
    });
  }
  return period;
};

// The last N periods, newest first, ending at `endPeriod`. Stays at whatever
// cadence `endPeriod` is.
export const recentPeriods = (endPeriod, n) =>
  Array.from({ length: n }, (_, i) => shiftPeriod(endPeriod, -i));

// The count whose counted numbers open `period`.
//
// WHY THIS IS NOT shiftPeriod(period, -1)
//
// It used to be, as an exact string match on the immediately preceding period,
// and that had two failure modes which both ended the same way — silently
// re-deriving the opening balance from the book, discarding a physical count
// that exists:
//
//   1. A SKIPPED PERIOD. Nobody counted in September, so October looked for
//      "2026-09", found nothing, and ignored August's perfectly good count.
//   2. A CADENCE SWITCH. The first weekly count looks for last week, which never
//      existed because the company was counting monthly until yesterday.
//
// So: the most recent CLOSED count that ended before this period begins,
// whatever cadence it was taken at. Open counts are excluded because their
// `lines` are empty until close (see supabase/20) — only a frozen
// reconciliation carries counted numbers worth opening from.
export function previousClosedCount(counts, period) {
  const start = periodStart(period);
  if (!start) return null;
  let best = null;
  let bestEnd = null;
  for (const c of counts || []) {
    if (!c || c.status !== "closed") continue;
    const end = periodEnd(c.period);
    if (!end || end >= start) continue;
    if (bestEnd === null || end > bestEnd) {
      best = c;
      bestEnd = end;
    }
  }
  return best;
}

// The stretch of days a count sheet reconciles: from the day after the count that
// opens it, through the end of this period.
//
// WHY NOT JUST THE PERIOD. The opening balance is the last CLOSED count, which can
// be weeks back: a company that closed October and then switched to weekly opens
// week 49 from October's numbers. Counting only week 49's pulls and receipts on
// top of that threw away all of November — "nothing was used" while the shelf was
// visibly emptier, and every line read as missing material. Movement has to cover
// every day since the count the opening came from, or opening + movement is not
// what should be on the shelf.
//
// With no earlier count (or one that does not end before this period) it is just
// the period itself.
export function countWindow(period, prevCount) {
  const start = periodStart(period);
  const end = periodEnd(period);
  if (!start || !end) return null;
  const prevEnd = prevCount ? periodEnd(prevCount.period) : null;
  if (prevEnd && prevEnd < start) {
    const d = parseDay(prevEnd);
    d.setDate(d.getDate() + 1);
    return { start: formatDay(d), end };
  }
  return { start, end };
}

// A period string or a { start, end } window, to { start, end }.
const toWindow = (periodOrWindow) =>
  periodOrWindow && typeof periodOrWindow === "object"
    ? periodOrWindow
    : { start: periodStart(periodOrWindow), end: periodEnd(periodOrWindow) };

const windowContains = (w, d) => {
  if (!d || !w?.start || !w?.end) return false;
  const day = formatDay(parseDay(d));
  return day >= w.start && day <= w.end;
};

// ── When a job line moved ────────────────────────────────────────────────────
//
// Pulls and returns are two events on different days, and a job that pulls in
// January and closes in February straddles a period boundary. Dating both to the
// same timestamp would move a whole month's usage into the wrong month.
//
// `pulledAt` is stamped at pull time. Older rows predate it, so fall back through
// the job dates that do exist. The fallback is approximate by nature; it is still
// far better than dropping the line, which would silently understate usage.
export const pullDateOf = (job, line) =>
  line?.pulledAt ||
  job?.pulledAt ||
  job?.approved ||
  job?.completed ||
  job?.completedAt ||
  job?.created ||
  job?.createdAt ||
  null;

export const returnDateOf = (job, line) =>
  job?.completed || job?.completedAt || pullDateOf(job, line);

// Net material that left the yard for jobs in this period, per inventory id.
// Returns are subtracted in the period they came BACK, not the period they went out.
// `period` may also be a { start, end } window (see countWindow).
export function usageByItem(jobs, period) {
  const w = toWindow(period);
  const out = new Map();
  const add = (iid, field, qty) => {
    if (!iid || !qty) return;
    const row = out.get(iid) || { pulled: 0, returned: 0 };
    row[field] += qty;
    out.set(iid, row);
  };

  for (const job of jobs || []) {
    if (!job) continue;
    // Drafts have not pulled anything. Everything else can have, including jobs
    // reopened after close.
    if (job.status === "draft") continue;
    for (const line of job.items || job.materials || []) {
      if (!line || !line.iid) continue;
      const pulled = parseFloat(line.pulled) || 0;
      const returned = parseFloat(line.returned) || 0;
      if (pulled && windowContains(w, pullDateOf(job, line))) add(line.iid, "pulled", pulled);
      if (returned && windowContains(w, returnDateOf(job, line)))
        add(line.iid, "returned", returned);
    }
  }
  return out;
}

// Receipts and upward corrections dated inside the period, per inventory id.
//
// Downward corrections leave NO row: Adjust Stock walks the existing batches down
// in place. So a write-off is invisible here by construction, and lands in the
// variance instead. That is the honest outcome — an unexplained write-off and an
// unexplained disappearance are the same event as far as the shelf is concerned.
export function movementByItem(item, period) {
  const w = toWindow(period);
  let received = 0;
  let adjusted = 0;
  let shortfall = 0;
  for (const b of item?.batches || []) {
    if (!windowContains(w, b?.rcvd)) continue;
    const qty = parseFloat(b?.qty) || 0;
    const kind = batchKind(b);
    if (kind === "receipt") received += qty;
    else if (kind === "adjustment") adjusted += qty;
    else if (kind === "shortfall") shortfall += Math.abs(qty);
  }
  return { received, adjusted, shortfall };
}

const round = (n) => Math.round((n + Number.EPSILON) * 10000) / 10000;

// Build the count sheet for one period.
//
//   opening      last closed count's COUNTED number when there is one. With no
//                prior count, today's stock rolled backwards through the movements.
//   expected     what the Inventory tab shows (the item's batch balance).
//   corrections  expected − (opening + received + adjusted − used): changes the
//                movement cannot explain, such as stock lowered by hand.
//   variance     counted − expected. Negative means the shelf holds less than
//                Inventory says.
//
// `entries` is what people have typed so far, as { [iid]: { counted, at, by } }.
// Lines with nothing typed carry counted: null, which is NOT the same as zero —
// "nobody has counted this yet" must never render as "we have none".
//
// `window` (from countWindow) is the stretch of days movement is counted over. It
// must start the day after the count `previousLines` came from; it defaults to the
// period itself.
export function buildCountLines(
  inv,
  jobs,
  period,
  { previousLines = [], entries = {}, window = null } = {},
) {
  const span = window || toWindow(period);
  const usage = usageByItem(jobs, span);
  const prevCounted = new Map(
    (previousLines || [])
      .filter((l) => l && l.iid != null && l.counted != null)
      .map((l) => [l.iid, parseFloat(l.counted) || 0]),
  );

  return (inv || [])
    .filter(Boolean)
    .map((item) => {
      const { received, adjusted, shortfall } = movementByItem(item, span);
      const u = usage.get(item.id) || { pulled: 0, returned: 0 };
      const used = u.pulled - u.returned;
      const onHand = tot(item);

      const hasPrior = prevCounted.has(item.id);
      const opening = hasPrior
        ? prevCounted.get(item.id)
        : round(onHand - received - adjusted + used);

      // Expected is the Inventory tab, full stop. It already carries every
      // receipt, job pull, return and Adjust Stock, in both directions. Rebuilding
      // it from the last closed count plus movement could not see a stock level
      // lowered by hand (Adjust Stock walks batches down and leaves no row), so a
      // shelf that matched Inventory exactly read as rolls lost.
      //
      // The movement columns stay, as the story since the last count. Whatever
      // they cannot explain — hand corrections, a count never applied to stock —
      // is `corrections`, so the line still adds up on screen:
      //   opening + received + adjusted − used + corrections = expected.
      const expected = round(onHand);
      const corrections = round(onHand - (opening + received + adjusted - used));

      const entry = entries?.[item.id];
      const counted =
        entry &&
        entry.counted !== "" &&
        entry.counted != null &&
        !Number.isNaN(parseFloat(entry.counted))
          ? parseFloat(entry.counted)
          : null;

      return {
        iid: item.id,
        name: item.name,
        cat: item.cat || "",
        unit: item.unit || "",
        price: newestPrice(item),
        openingSource: hasPrior ? "counted" : "derived",
        opening,
        received: round(received),
        adjusted: round(adjusted),
        pulled: round(u.pulled),
        returned: round(u.returned),
        used: round(used),
        shortfall: round(shortfall),
        onHand: round(onHand),
        corrections,
        expected,
        counted,
        variance: counted == null ? null : round(counted - expected),
        countedAt: entry?.at || null,
        countedBy: entry?.by || null,
      };
    })
    .sort((a, b) => (a.name || "").localeCompare(b.name || "", undefined, { numeric: true }));
}

// Bleed rate: the share of everything that passed through the yard this period
// which cannot be accounted for.
//
// The denominator is throughput (opening + received + adjusted), not the closing
// balance. Measured against the closing balance, an item that turns over completely
// each month produces a meaningless percentage — and those fast movers are exactly
// where material goes missing.
//
// Only counted lines participate. An uncounted item contributes nothing to either
// side, so a half-finished sheet reports the bleed of the half that was counted
// rather than pretending the rest balanced.
export function summarizeCount(lines) {
  const counted = (lines || []).filter((l) => l && l.counted != null);
  const throughput = counted.reduce(
    (s, l) => s + Math.max(0, l.opening + l.received + l.adjusted),
    0,
  );
  const variance = counted.reduce((s, l) => s + (l.variance || 0), 0);
  const shrinkUnits = counted.reduce((s, l) => s + Math.min(0, l.variance || 0), 0);
  const value = counted.reduce((s, l) => s + (l.variance || 0) * (l.price || 0), 0);
  const shrinkValue = counted.reduce(
    (s, l) => s + Math.min(0, l.variance || 0) * (l.price || 0),
    0,
  );

  return {
    total: (lines || []).length,
    countedCount: counted.length,
    // Signed. Negative is material lost, positive is material found.
    varianceUnits: round(variance),
    varianceValue: round(value),
    shrinkUnits: round(shrinkUnits),
    shrinkValue: round(shrinkValue),
    throughput: round(throughput),
    // Percent of throughput unaccounted for. Negative = bleeding.
    bleedPct: throughput > 0 ? round((variance / throughput) * 100) : 0,
    // How far off the books were in EITHER direction. A yard that is 5 over on one
    // item and 5 under on another nets to zero, which reads as perfect control and
    // is not. This is the number that says how well the counts are being kept.
    absVarianceUnits: round(counted.reduce((s, l) => s + Math.abs(l.variance || 0), 0)),
  };
}

// The label on the stock change a closed count writes. batchKind reads it back as
// "count", which movementByItem skips: the next sheet opens from the counted
// number, so reading the change as a delivery would count it twice.
export const COUNT_REF_PREFIX = "Inventory Count";

// What closing a count does to the Inventory tab: every counted line that differs
// from it moves by its variance, so stock lands on what was counted. Applied to
// LIVE stock as a change rather than written as an absolute number, so a pull made
// on another device since the sheet loaded is not undone.
export function countCorrections(lines) {
  return (lines || [])
    .filter((l) => l && l.counted != null && l.variance != null && l.variance !== 0)
    .map((l) => ({ iid: l.iid, delta: l.variance }));
}

// Material lost and extra across closed counts, for Reports.
//
// Per count: units and value lost (counted below Inventory) and extra (counted
// above it), and the net. Per item, across every closed count: the same, ranked
// by value lost, so the items that keep disappearing come first. Valued at the
// price frozen on each line when the count closed.
export function bleedReport(counts) {
  const closed = (counts || []).filter((c) => c && c.status === "closed");
  const periods = [];
  const items = new Map();
  const totals = { lostUnits: 0, lostValue: 0, extraUnits: 0, extraValue: 0, counts: 0 };

  for (const c of closed) {
    const p = { period: c.period, lostUnits: 0, lostValue: 0, extraUnits: 0, extraValue: 0 };
    let itemsCounted = 0;
    for (const l of c.lines || []) {
      if (!l || l.counted == null || l.variance == null) continue;
      itemsCounted += 1;
      const v = parseFloat(l.variance) || 0;
      const value = v * (parseFloat(l.price) || 0);
      const it = items.get(l.iid) || {
        iid: l.iid,
        name: l.name,
        unit: l.unit || "",
        lostUnits: 0,
        lostValue: 0,
        extraUnits: 0,
        extraValue: 0,
      };
      if (v < 0) {
        p.lostUnits -= v;
        p.lostValue -= value;
        it.lostUnits -= v;
        it.lostValue -= value;
      } else if (v > 0) {
        p.extraUnits += v;
        p.extraValue += value;
        it.extraUnits += v;
        it.extraValue += value;
      }
      items.set(l.iid, it);
    }
    for (const k of ["lostUnits", "lostValue", "extraUnits", "extraValue"]) {
      p[k] = round(p[k]);
      totals[k] += p[k];
    }
    p.netValue = round(p.extraValue - p.lostValue);
    p.itemsCounted = itemsCounted;
    totals.counts += 1;
    periods.push(p);
  }

  for (const k of ["lostUnits", "lostValue", "extraUnits", "extraValue"])
    totals[k] = round(totals[k]);
  totals.netValue = round(totals.extraValue - totals.lostValue);

  return {
    // Newest first, by the day each period starts (see bleedTrend for why not by name).
    periods: periods.sort((a, b) =>
      String(periodStart(b.period)).localeCompare(String(periodStart(a.period))),
    ),
    items: [...items.values()]
      .filter((i) => i.lostUnits || i.extraUnits)
      .map((i) => ({
        ...i,
        lostUnits: round(i.lostUnits),
        lostValue: round(i.lostValue),
        extraUnits: round(i.extraUnits),
        extraValue: round(i.extraValue),
        netValue: round(i.extraValue - i.lostValue),
      }))
      .sort((a, b) => b.lostValue - a.lostValue || b.lostUnits - a.lostUnits),
    totals,
  };
}

// Items whose variance is worth chasing, worst first. A tolerance keeps rounding
// on bulk goods (nails by the pound) out of a list meant to be acted on.
export function flaggedLines(lines, { tolerancePct = 2, minUnits = 1 } = {}) {
  return (lines || [])
    .filter((l) => {
      if (!l || l.variance == null || l.variance === 0) return false;
      const base = Math.max(1, l.opening + l.received + l.adjusted);
      return (
        Math.abs(l.variance) >= minUnits && (Math.abs(l.variance) / base) * 100 >= tolerancePct
      );
    })
    .sort((a, b) => Math.abs(b.variance * (b.price || 1)) - Math.abs(a.variance * (a.price || 1)));
}

// Bleed across several closed periods for one item, oldest first — the trend that
// separates "someone miscounted once" from "this walks off every month".
export function bleedTrend(closedCounts, iid) {
  return (
    (closedCounts || [])
      .filter((c) => c && c.status === "closed")
      .map((c) => {
        const line = (c.lines || []).find((l) => l && l.iid === iid && l.counted != null);
        return line
          ? {
              period: c.period,
              variance: line.variance,
              value: round((line.variance || 0) * (line.price || 0)),
            }
          : null;
      })
      .filter(Boolean)
      // By START DATE, not by string. A company that switched cadence has both
      // shapes in its history, and "2026-W05" sorts after "2026-12" lexically —
      // which would draw the trend line in the wrong order across the switch.
      .sort((a, b) => String(periodStart(a.period)).localeCompare(String(periodStart(b.period))))
  );
}
