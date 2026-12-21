// src/features/inventory/InventoryCountTab.jsx
//
// The monthly physical count, and the variance it exposes.
//
// This is the only screen in the app where a number comes from outside the system.
// Everything else is derived from inventory.batches, which means everything else
// agrees with itself by construction — an item can read -1 and nothing objects.
// Material that walks off the yard produces no event to derive from. Someone
// walking the racks with a clipboard is the only way to find it.
//
// A count is therefore a two-sided document: what the books EXPECT, computed live
// from receipts and job usage, next to what a person COUNTED. The gap is the bleed.
import { useState, useEffect, useMemo } from "react";
import { RefreshCw, Calculator, Lock, ClipboardList, AlertTriangle, Download } from "lucide-react";
import { supabase, updateRowStrict } from "@/shared/utils/supabase";
import { C, fm, tot, newestPrice } from "@/shared/utils/helpers";
import { displayNameOf } from "@/shared/utils/people";
import { applyStockCorrection } from "./AdjustStockModal";
import { resolvePersonName } from "@/shared/utils/people";
import { downloadCSV } from "@/shared/utils/csvExport";
import {
  Btn,
  Inp,
  Sel,
  SkeletonTable,
  Row,
  Stack,
  Text,
  Muted,
  Table,
  Callout,
  StatTile,
} from "@/shared/components/UIPrimitives";
import { logAction } from "@/shared/utils/logger";
import { useNotify } from "@/shared/context/NotificationContext";
import { translations } from "@/shared/utils/translations";
import {
  buildCountLines,
  summarizeCount,
  flaggedLines,
  currentPeriod,
  recentPeriods,
  periodLabel,
  periodStart,
  previousClosedCount,
  countWindow,
  cadenceOf,
  countCorrections,
  COUNT_REF_PREFIX,
  CADENCES,
  MONTHLY,
  WEEKLY,
} from "./inventoryCounts";

const spanDay = (d) =>
  d
    ? new Date(`${d}T12:00:00`).toLocaleDateString(undefined, {
        month: "short",
        day: "numeric",
        year: "numeric",
      })
    : "";

// The company's counting cadence, as a bare string ("monthly" | "weekly") rather
// than JSON. Every other settings row holds an object and is JSON.stringify'd;
// this one is a single scalar, and wrapping a scalar in JSON buys nothing but a
// parse step that can throw.
const CADENCE_SETTING_KEY = "inventory_count_cadence";

export default function InventoryCountTab({
  inv = [],
  jobs = [],
  users = [],
  user,
  companyId = null,
  perms,
  lang = "en",
  fetchLiveBatches,
  onAdjusted,
}) {
  const t = translations[lang] || translations.en;
  const { showToast } = useNotify();

  // How often this company counts: MONTHLY or WEEKLY, from
  // settings(key='inventory_count_cadence'). Null until the load below resolves,
  // which is what stops the period selector rendering a month and then snapping
  // to a week a moment later.
  const [cadence, setCadence] = useState(null);
  const [period, setPeriod] = useState(null);
  // Every count this company has ever taken. Twelve a year monthly, fifty-two
  // weekly, so loading the lot is still cheaper than the round trips needed to
  // chase one period's predecessor on every period change.
  const [counts, setCounts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(null);
  const [retryTick, setRetryTick] = useState(0);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [onlyVariance, setOnlyVariance] = useState(false);
  // What has been typed but not yet written. Keyed by inventory id. Held apart
  // from the saved row so an unsaved sheet is visibly unsaved.
  const [draft, setDraft] = useState({});
  const [dirty, setDirty] = useState(false);

  const canEdit = !!perms?.inv_edit;
  const canSeeMoney = !!perms?.inv_pricing_view;

  useEffect(() => {
    let cancelled = false;
    async function load() {
      setLoading(true);
      setLoadError(null);
      try {
        // Both in parallel. The cadence decides which period the sheet opens on,
        // so rendering before it arrives would show the wrong sheet first.
        // Both scoped to the active company explicitly. A platform admin's RLS reads
        // every company's rows: counts from other companies would mix into this
        // sheet, and two cadence rows make maybeSingle() fail back to monthly.
        if (!companyId) throw new Error("No active company.");
        const [countsRes, cadenceRes] = await Promise.all([
          supabase
            .from("inventory_counts")
            .select("*")
            .eq("company_id", companyId)
            .order("period", { ascending: false }),
          supabase
            .from("settings")
            .select("value")
            .eq("key", CADENCE_SETTING_KEY)
            .eq("company_id", companyId)
            .maybeSingle(),
        ]);
        if (countsRes.error) throw countsRes.error;
        if (!cancelled) {
          setCounts(countsRes.data || []);
          // A missing row, a failed read, or a stored value the registry no longer
          // recognises all mean "monthly" — the cadence every existing count was
          // taken at. A company that has never chosen keeps what it always had.
          const stored = cadenceRes.error ? null : cadenceRes.data?.value;
          const resolved = CADENCES.includes(stored) ? stored : MONTHLY;
          setCadence(resolved);
          setPeriod((p) => p ?? currentPeriod(resolved));
        }
      } catch (err) {
        console.error("Failed to load inventory counts:", err);
        // An empty sheet and a failed fetch look identical, and one of them means
        // "nobody has ever counted" while the other means "do not trust this".
        if (!cancelled) {
          // Still settle the cadence, or the error screen has no period to name
          // and the retry button renders against a null sheet.
          setCadence((c) => c ?? MONTHLY);
          setPeriod((p) => p ?? currentPeriod(MONTHLY));
          setLoadError(err.message || "Request failed");
          setCounts([]);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    }
    load();
    return () => {
      cancelled = true;
    };
  }, [retryTick, companyId]);

  const countRow = useMemo(() => counts.find((c) => c.period === period) || null, [counts, period]);
  // The most recent CLOSED count ending before this period starts, at whatever
  // cadence it was taken. Not the immediately-preceding period by name: that
  // dropped a good count on the floor whenever a period was skipped, and could
  // never bridge a cadence change. See previousClosedCount.
  const prevRow = useMemo(() => previousClosedCount(counts, period), [counts, period]);
  const isClosed = countRow?.status === "closed";
  // Receipts and usage are counted from the day after prevRow ended, not just
  // this period, or a gap between counts drops out of "expected". See countWindow.
  const span = useMemo(() => countWindow(period, prevRow), [period, prevRow]);

  // Typed values, saved plus unsaved, as { [iid]: { counted, at, by } }.
  const entries = useMemo(() => {
    const saved = {};
    for (const e of countRow?.entries || []) {
      if (e && e.iid != null) saved[e.iid] = e;
    }
    return { ...saved, ...draft };
  }, [countRow, draft]);

  // Switching period abandons nothing silently: the draft is period-scoped, so it
  // is cleared deliberately rather than carried onto another period's sheet.
  const changePeriod = (next) => {
    if (dirty && !window.confirm(t.cntDiscardConfirm)) return;
    setDraft({});
    setDirty(false);
    setPeriod(next);
  };

  // Switch the whole company between monthly and weekly counting.
  //
  // Closed counts are never touched or reinterpreted — a closed month stays a
  // month forever, and stays readable from the period list. All this changes is
  // the span the NEXT count covers. The chain survives the switch because
  // previousClosedCount looks backwards by date rather than by period name, so
  // the first weekly sheet still opens from the last monthly count that closed.
  //
  // An OPEN count at the old cadence is the one thing worth warning about: it is
  // left exactly as it is, still openable from the list, but it is no longer the
  // period the sheet lands on, so somebody mid-count would otherwise think their
  // typing had vanished.
  const changeCadence = async (next) => {
    if (!canEdit || next === cadence || !CADENCES.includes(next)) return;
    if (dirty && !window.confirm(t.cntDiscardConfirm)) return;

    const openAtOldCadence = counts.filter(
      (c) => c && c.status !== "closed" && cadenceOf(c.period) === cadence,
    );
    const msg = openAtOldCadence.length
      ? t.cntCadenceSwitchOpen
          .replace("{n}", openAtOldCadence.length)
          .replace("{cadence}", next === WEEKLY ? t.cntCadenceWeekly : t.cntCadenceMonthly)
      : t.cntCadenceSwitch.replace(
          "{cadence}",
          next === WEEKLY ? t.cntCadenceWeekly : t.cntCadenceMonthly,
        );
    if (!window.confirm(msg)) return;

    setSaving(true);
    try {
      // company_id is stamped by its column DEFAULT active_company_id(), so it is
      // deliberately not sent from the browser. See supabase/02.
      const { error } = await supabase.from("settings").upsert(
        {
          key: CADENCE_SETTING_KEY,
          value: next,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "company_id,key" },
      );
      if (error) throw error;

      setDraft({});
      setDirty(false);
      setCadence(next);
      setPeriod(currentPeriod(next));

      await logAction(
        user?.id ?? null,
        user?.email ?? null,
        "INV_MUTATION",
        `Switched inventory counts to ${next}.`,
        { cadence: next, previous: cadence },
        "inventory",
      );
      showToast(t.cntCadenceSaved, "success");
    } catch (err) {
      console.error("Failed to change the count cadence:", err);
      showToast(`${t.cntCadenceFail} ${err.message}`, "error");
    } finally {
      setSaving(false);
    }
  };

  // A CLOSED count renders the frozen lines it was closed with, never a fresh
  // computation. Next month's opening balance reads from those numbers, so a
  // closed sheet that quietly re-derived itself would rewrite the history every
  // later period was measured against.
  const lines = useMemo(() => {
    if (isClosed) return countRow.lines || [];
    return buildCountLines(inv, jobs, period, {
      previousLines: prevRow?.lines || [],
      entries,
      window: span,
    });
  }, [isClosed, countRow, inv, jobs, period, prevRow, entries, span]);

  const summary = useMemo(() => summarizeCount(lines), [lines]);
  const flagged = useMemo(() => flaggedLines(lines), [lines]);

  const visibleLines = useMemo(() => {
    const q = search.trim().toLowerCase();
    return lines.filter((l) => {
      if (onlyVariance && !(l.variance != null && l.variance !== 0)) return false;
      if (!q) return true;
      return `${l.name} ${l.cat}`.toLowerCase().includes(q);
    });
  }, [lines, search, onlyVariance]);

  const setCounted = (iid, value) => {
    setDraft((p) => ({
      ...p,
      [iid]: { iid, counted: value, at: new Date().toISOString(), by: user?.id || null },
    }));
    setDirty(true);
  };

  const entryArray = () =>
    Object.values(entries)
      .filter((e) => e && e.iid != null && e.counted !== "" && e.counted != null)
      .map((e) => ({
        iid: e.iid,
        counted: parseFloat(e.counted),
        at: e.at || null,
        by: e.by || null,
      }))
      .filter((e) => !Number.isNaN(e.counted));

  const saveProgress = async () => {
    if (!canEdit || isClosed) return;
    setSaving(true);
    try {
      const payload = entryArray();
      if (countRow) {
        const { error } = await updateRowStrict("inventory_counts", countRow.id, {
          entries: payload,
        });
        if (error) throw error;
        setCounts((p) => p.map((c) => (c.id === countRow.id ? { ...c, entries: payload } : c)));
      } else {
        // company_id is stamped by its column DEFAULT active_company_id(), so it
        // is deliberately not sent from the browser. See supabase/02.
        const { data, error } = await supabase
          .from("inventory_counts")
          .insert([{ period, status: "open", entries: payload, opened_by: user?.id || null }])
          .select("*")
          .single();
        if (error) throw error;
        setCounts((p) => [data, ...p]);
      }
      setDraft({});
      setDirty(false);
      showToast(t.cntSaved, "success");
    } catch (err) {
      console.error("Failed to save count progress:", err);
      showToast(`${t.cntSaveFail} ${err.message}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const closePeriod = async () => {
    if (!canEdit || isClosed) return;
    const uncounted = lines.length - summary.countedCount;
    // Closing with gaps is allowed. A yard that counted 80% of the racks still
    // learns something, and refusing to close would just push people into never
    // closing at all. But the number left uncounted has to be said out loud,
    // because those lines carry into next month's opening from the BOOK, not
    // from a count.
    const msg =
      uncounted > 0
        ? t.cntCloseConfirmPartial
            .replace("{n}", uncounted)
            .replace("{period}", periodLabel(period))
        : t.cntCloseConfirm.replace("{period}", periodLabel(period));
    if (!window.confirm(msg)) return;

    setSaving(true);
    try {
      const frozen = buildCountLines(inv, jobs, period, {
        previousLines: prevRow?.lines || [],
        entries,
        window: span,
      });
      const stamp = {
        status: "closed",
        entries: entryArray(),
        lines: frozen,
        closed_by: user?.id || null,
        closed_at: new Date().toISOString(),
      };

      let row = countRow;
      if (row) {
        const { error } = await updateRowStrict("inventory_counts", row.id, stamp);
        if (error) throw error;
        row = { ...row, ...stamp };
        setCounts((p) => p.map((c) => (c.id === row.id ? row : c)));
      } else {
        const { data, error } = await supabase
          .from("inventory_counts")
          .insert([{ period, opened_by: user?.id || null, ...stamp }])
          .select("*")
          .single();
        if (error) throw error;
        setCounts((p) => [data, ...p]);
      }

      const s = summarizeCount(frozen);
      await logAction(
        user?.id ?? null,
        user?.email ?? null,
        "INV_MUTATION",
        `Closed the ${periodLabel(period)} inventory count. ${s.countedCount} of ${frozen.length} items counted. Net variance ${s.varianceUnits} units, bleed rate ${s.bleedPct}%.`,
        {
          period,
          counted: s.countedCount,
          total: frozen.length,
          variance_units: s.varianceUnits,
          variance_value: s.varianceValue,
          bleed_pct: s.bleedPct,
        },
        "inventory",
      );

      // The count is frozen first, so the lost/extra record exists even if a
      // stock write below fails. Then Inventory is moved to what was counted,
      // item by item, as a change applied to LIVE stock (see countCorrections).
      const failed = [];
      const label = `${COUNT_REF_PREFIX} — ${periodLabel(period)}`;
      for (const { iid, delta } of countCorrections(frozen)) {
        const line = frozen.find((l) => l.iid === iid);
        try {
          const live = await fetchLiveBatches(iid);
          const before = tot({ batches: live });
          const after = Math.max(0, Math.round((before + delta) * 10000) / 10000);
          const updated = applyStockCorrection(live, after, {
            byUserId: user?.id,
            byName: displayNameOf(user),
            refLabel: label,
            fallbackPrice: newestPrice(inv.find((i) => i.id === iid)),
          });
          const { error } = await updateRowStrict("inventory", iid, { batches: updated });
          if (error) throw error;
          onAdjusted?.(iid, updated);
          await logAction(
            user?.id ?? null,
            user?.email ?? null,
            "INV_MUTATION",
            `${label}: set "${line?.name}" from ${before} to ${after} ${line?.unit || ""} (${delta > 0 ? "+" : ""}${delta} ${delta < 0 ? "lost" : "extra"}).`,
            { item_id: iid, previous_total: before, new_total: after, delta, period },
            "inventory",
          );
        } catch (err) {
          console.error(`Count could not update stock for ${iid}:`, err);
          failed.push(line?.name || iid);
        }
      }

      setDraft({});
      setDirty(false);
      if (failed.length)
        showToast(t.cntStockApplyFail.replace("{items}", failed.join(", ")), "error");
      else showToast(t.cntClosed, "success");
    } catch (err) {
      console.error("Failed to close the count:", err);
      showToast(`${t.cntCloseFail} ${err.message}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const exportCsv = () => {
    const headers = [
      "Item",
      "Category",
      "Unit",
      "Opening",
      "Opening source",
      "Received",
      "Adjusted",
      "Pulled",
      "Returned",
      "Net used",
      "Other hand corrections",
      "Expected",
      "Counted",
      "Variance",
      ...(canSeeMoney ? ["Unit price", "Variance value"] : []),
    ];
    // Raw values: downloadCSV quotes and escapes only what needs it. Counted and
    // variance stay blank when null, because an uncounted line is not a zero.
    const rows = lines.map((l) => [
      l.name,
      l.cat,
      l.unit,
      l.opening,
      l.openingSource,
      l.received,
      l.adjusted,
      l.pulled,
      l.returned,
      l.used,
      l.corrections ?? "",
      l.expected,
      l.counted ?? "",
      l.variance ?? "",
      ...(canSeeMoney
        ? [l.price, l.variance == null ? "" : (l.variance * l.price).toFixed(2)]
        : []),
    ]);
    downloadCSV(`inventory-count-${period}.csv`, headers, rows);
  };

  const periodOptions = useMemo(() => {
    if (!cadence) return [];
    // 18 months or 26 weeks — roughly a season and a half either way, rather than
    // 18 weeks, which would only reach back four months.
    const recent = recentPeriods(currentPeriod(cadence), cadence === WEEKLY ? 26 : 18);
    // Any period already counted but outside the rolling window still has to be
    // reachable, INCLUDING counts taken at the other cadence before a switch.
    // Dropping those would make a company's own history unopenable.
    const extra = counts.map((c) => c.period).filter((p) => !recent.includes(p));
    return (
      [...new Set([...recent, ...extra])]
        // By start DATE, not by string: "2026-W05" sorts after "2026-12" lexically,
        // so a company that switched cadence would get its list shuffled.
        .sort((a, b) => String(periodStart(b)).localeCompare(String(periodStart(a))))
    );
  }, [counts, cadence]);

  const tile = (value, label, tone) => (
    <StatTile
      variant="borderLeft"
      color={tone}
      value={value}
      label={label}
      style={{ minWidth: 150 }}
    />
  );

  if (loading)
    return (
      <SkeletonTable
        rows={8}
        cols={["30%", "14%", "14%", "14%", "14%", "14%"]}
        label={t.cntLoading}
      />
    );

  if (loadError) {
    return (
      <Callout
        tone="danger"
        bordered
        pad={9}
        color={C.rust}
        style={{ borderRadius: "var(--radius-lg)", textAlign: "center" }}
      >
        <Text weight="bold" style={{ marginBottom: 6 }}>
          {t.cntLoadFailTitle}
        </Text>
        <Text size="sm" style={{ marginBottom: 14 }}>
          {t.cntLoadFailBody} ({loadError})
        </Text>
        <Btn v="primary" sz="sm" onClick={() => setRetryTick((n) => n + 1)}>
          <RefreshCw size={13} aria-hidden="true" /> {t.cntRetry}
        </Btn>
      </Callout>
    );
  }

  return (
    <div>
      <Row gap={4} align="flex-end" justify="space-between" wrap style={{ marginBottom: 16 }}>
        <div>
          <Row
            as="h2"
            style={{
              margin: 0,
              fontSize: "var(--text-xl)",
              fontWeight: "var(--weight-black)",
              color: C.navy,
            }}
          >
            <Calculator size={18} aria-hidden="true" /> {t.cntTitle}
          </Row>
          <Muted as="p" size="sm" style={{ margin: "4px 0 0", maxWidth: 620, lineHeight: 1.45 }}>
            {t.cntSubtitle}
          </Muted>
        </div>
        <Row wrap>
          {canEdit && (
            <Sel
              value={cadence || MONTHLY}
              onChange={(e) => changeCadence(e.target.value)}
              aria-label={t.cntCadenceAria}
              disabled={saving}
              style={{ width: "auto" }}
            >
              {CADENCES.map((c) => (
                <option key={c} value={c}>
                  {c === WEEKLY ? t.cntCadenceWeekly : t.cntCadenceMonthly}
                </option>
              ))}
            </Sel>
          )}
          <Sel
            value={period}
            onChange={(e) => changePeriod(e.target.value)}
            aria-label={t.cntPeriodAria}
            style={{ width: "auto" }}
          >
            {periodOptions.map((p) => {
              const row = counts.find((c) => c.period === p);
              const mark = row ? (row.status === "closed" ? " ✓" : " …") : "";
              return (
                <option key={p} value={p}>
                  {periodLabel(p)}
                  {mark}
                </option>
              );
            })}
          </Sel>
          <Btn v="ghost" sz="sm" onClick={exportCsv}>
            <Download size={13} aria-hidden="true" /> {t.cntExport}
          </Btn>
        </Row>
      </Row>

      <Row gap={4} align="stretch" wrap style={{ marginBottom: 16 }}>
        {tile(`${summary.countedCount}/${summary.total}`, t.cntTileCounted, C.blue)}
        {tile(
          `${summary.varianceUnits > 0 ? "+" : ""}${summary.varianceUnits}`,
          t.cntTileVariance,
          summary.varianceUnits < 0 ? C.rd : summary.varianceUnits > 0 ? C.am : C.gr,
        )}
        {tile(
          `${summary.bleedPct > 0 ? "+" : ""}${summary.bleedPct}%`,
          t.cntTileBleed,
          summary.bleedPct < 0 ? C.rd : C.gr,
        )}
        {canSeeMoney &&
          tile(fm(summary.shrinkValue), t.cntTileValue, summary.shrinkValue < 0 ? C.rd : C.gr)}
      </Row>

      {/* The bleed rate is a ratio of two numbers people will be asked to defend,
          so say what they are rather than making it a black box. */}
      <Callout size="xs" color={C.sub} style={{ marginBottom: 16, lineHeight: 1.6 }}>
        {t.cntFormula}
      </Callout>

      {isClosed ? (
        <Callout
          tone="info"
          bordered
          icon={Lock}
          size="sm"
          color={C.navy}
          style={{ marginBottom: 16 }}
        >
          <strong>{t.cntClosedBanner.replace("{period}", periodLabel(period))}</strong>{" "}
          {t.cntClosedBannerBody}
        </Callout>
      ) : (
        <Callout
          tone="warn"
          bordered
          icon={ClipboardList}
          size="sm"
          color={C.navy}
          style={{ marginBottom: 16 }}
        >
          {t.cntOpenBanner}
          {prevRow?.status === "closed"
            ? ` ${t.cntOpeningFromCount
                .replace("{period}", periodLabel(prevRow.period))
                .replace("{from}", spanDay(span?.start))
                .replace("{to}", spanDay(span?.end))}`
            : ` ${t.cntOpeningFromBook}`}
        </Callout>
      )}

      {flagged.length > 0 && (
        <Callout
          tone="danger"
          bordered
          pad={6}
          style={{ borderRadius: "var(--radius-lg)", marginBottom: 16 }}
        >
          <Row
            gap={2}
            style={{
              fontWeight: "var(--weight-extrabold)",
              color: C.rd,
              marginBottom: 8,
              fontSize: "var(--text-base)",
            }}
          >
            <AlertTriangle size={14} aria-hidden="true" />{" "}
            {t.cntFlaggedTitle.replace("{n}", flagged.length)}
          </Row>
          <Stack gap={1}>
            {flagged.slice(0, 8).map((l) => (
              <Row
                key={l.iid}
                gap={5}
                align="stretch"
                justify="space-between"
                style={{ fontSize: "var(--text-sm)" }}
              >
                <Text as="span" weight="bold" color={C.navy}>
                  {l.name}
                </Text>
                <Text as="span" weight="bold" color={C.rd} style={{ whiteSpace: "nowrap" }}>
                  {l.variance > 0 ? "+" : ""}
                  {l.variance} {l.unit}
                  {canSeeMoney ? ` · ${fm(l.variance * l.price)}` : ""}
                </Text>
              </Row>
            ))}
          </Stack>
        </Callout>
      )}

      <Row gap={4} wrap style={{ marginBottom: 14 }}>
        <Inp
          placeholder={t.cntSearch}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          style={{ flex: 1, minWidth: 200, maxWidth: 320 }}
        />
        <Row
          as="label"
          gap={2}
          style={{
            fontSize: "var(--text-sm)",
            color: C.navy,
            fontWeight: "var(--weight-semibold)",
            cursor: "pointer",
          }}
        >
          <input
            type="checkbox"
            checked={onlyVariance}
            onChange={(e) => setOnlyVariance(e.target.checked)}
          />
          {t.cntOnlyVariance}
        </Row>
        {/* Pushes the save/close actions to the far end of the row. */}
        <span aria-hidden="true" className="sw-grow" />
        {canEdit && !isClosed && (
          <>
            <Btn
              v={dirty ? "primary" : "ghost"}
              sz="sm"
              onClick={saveProgress}
              disabled={saving || !dirty}
            >
              {saving ? t.cntSaving : dirty ? t.cntSaveProgress : t.cntAllSaved}
            </Btn>
            <Btn v="gold" sz="sm" onClick={closePeriod} disabled={saving}>
              <Lock size={13} aria-hidden="true" /> {t.cntClosePeriod}
            </Btn>
          </>
        )}
      </Row>

      <Table pad="md" maxHeight={640} style={{ border: `1px solid ${C.lg}`, borderRadius: 8 }}>
        <thead className="mrr-thead-sticky">
          <tr>
            {[
              t.cntColItem,
              t.cntColOpening,
              t.cntColReceived,
              t.cntColUsed,
              t.cntColCorrections,
              t.cntColExpected,
              t.cntColCounted,
              t.cntColVariance,
              ...(canSeeMoney ? [t.cntColValue] : []),
            ].map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {visibleLines.map((l) => {
            const v = l.variance;
            const off = v != null && v !== 0;
            return (
              <tr key={l.iid} style={{ background: off ? (v < 0 ? C.rB : C.aB) : "transparent" }}>
                <td>
                  <Text weight="bold" color={C.navy}>
                    {l.name}
                  </Text>
                  <Muted size="2xs">
                    {l.cat}
                    {/* An item whose book balance is already negative is not a
                          counting problem, it is a prior over-pull. Flag it here
                          so the counter knows before they start hunting. */}
                    {l.onHand < 0 && (
                      <Text as="span" weight="bold" color={C.rd}>
                        {" "}
                        · {t.cntNegativeBook.replace("{n}", l.onHand)}
                      </Text>
                    )}
                  </Muted>
                </td>
                <Text as="td" style={{ whiteSpace: "nowrap" }}>
                  {l.opening}
                  <Muted as="span" size="2xs">
                    {" "}
                    {l.openingSource === "counted" ? t.cntOpeningCounted : t.cntOpeningDerived}
                  </Muted>
                </Text>
                <Text as="td" color={C.gr} style={{ whiteSpace: "nowrap" }}>
                  +{l.received}
                </Text>
                {/* Net of returns, so it can be negative in a month where more
                      came back than went out. Rendering a bare "−" prefix would
                      print "−-3" there. */}
                <Text as="td" color={C.am} style={{ whiteSpace: "nowrap" }}>
                  {l.used < 0 ? `+${Math.abs(l.used)}` : `−${l.used}`}
                </Text>
                {/* Every Adjust Stock since the last count, up or down, so
                      opening + received − used + this = expected on screen. Closed
                      sheets from before this column carry no `corrections`. */}
                {(() => {
                  const hand =
                    Math.round(((l.adjusted || 0) + (l.corrections || 0)) * 10000) / 10000;
                  return (
                    <Text as="td" color={hand ? C.navy : C.sub} style={{ whiteSpace: "nowrap" }}>
                      {hand > 0 ? `+${hand}` : hand < 0 ? `−${Math.abs(hand)}` : "0"}
                    </Text>
                  );
                })()}
                <Text as="td" weight="bold" color={C.navy} style={{ whiteSpace: "nowrap" }}>
                  {l.expected} {l.unit}
                </Text>
                <td>
                  {canEdit && !isClosed ? (
                    <Inp
                      type="number"
                      value={entries[l.iid]?.counted ?? ""}
                      placeholder="—"
                      onChange={(e) => setCounted(l.iid, e.target.value)}
                      style={{ width: 84, padding: "4px 8px" }}
                      aria-label={`${t.cntColCounted} ${l.name}`}
                    />
                  ) : (
                    <Text as="span" weight="bold">
                      {l.counted == null ? "—" : l.counted}
                    </Text>
                  )}
                </td>
                <Text
                  as="td"
                  weight="black"
                  color={v == null ? C.sub : v < 0 ? C.rd : v > 0 ? C.am : C.gr}
                  style={{ whiteSpace: "nowrap" }}
                >
                  {v == null ? "—" : `${v > 0 ? "+" : ""}${v}`}
                </Text>
                {canSeeMoney && (
                  <Text
                    as="td"
                    color={v == null ? C.sub : v < 0 ? C.rd : C.navy}
                    style={{ whiteSpace: "nowrap" }}
                  >
                    {v == null ? "—" : fm(v * l.price)}
                  </Text>
                )}
              </tr>
            );
          })}
          {visibleLines.length === 0 && (
            <tr>
              <Text
                as="td"
                colSpan={canSeeMoney ? 9 : 8}
                color={C.sub}
                style={{ padding: 28, textAlign: "center", fontStyle: "italic" }}
              >
                {t.cntNoRows}
              </Text>
            </tr>
          )}
        </tbody>
      </Table>

      {dirty && (
        <Text size="xs" weight="bold" color={C.am} style={{ marginTop: 10 }}>
          {t.cntUnsaved}
        </Text>
      )}
      {isClosed && countRow?.closed_at && (
        <Muted style={{ marginTop: 10 }}>
          {t.cntClosedOn} {new Date(countRow.closed_at).toLocaleDateString()} ·{" "}
          {resolvePersonName(users, countRow.closed_by, t)}
        </Muted>
      )}
    </div>
  );
}
