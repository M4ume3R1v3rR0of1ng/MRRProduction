// src/features/inventory/InventoryView.jsx
import { useState, useMemo, useEffect } from "react";
import {
  Package,
  LayoutTemplate,
  Plus,
  Grid3x3,
  Calculator,
  Search,
  AlertOctagon,
  Star,
  Library,
  PackageCheck,
} from "lucide-react";
import { supabase, updateRowStrict } from "@/shared/utils/supabase";
import { C, fm, tot, newestPrice } from "@/shared/utils/helpers";
import {
  Btn,
  Inp,
  Sel,
  StatusDot,
  PageHeader,
  CardGrid,
  Row,
  Muted,
  Text,
  Tabs,
  Stack,
  Card,
  Meter,
  EmptyState,
} from "@/shared/components/UIPrimitives";
import { logAction } from "@/shared/utils/logger";
import { useNotify } from "@/shared/context/NotificationContext";
import { translations } from "@/shared/utils/translations";
import { useStickySort } from "@/shared/hooks/useStickySort";
import { uploadPhotoToBucket } from "@/shared/utils/storageBucketUpload";
import JobTemplatesModal from "./JobTemplatesModal";
import BulkReceiveModal from "./BulkReceiveModal";
import ItemDetailModal from "./ItemDetailModal";
import ItemFormModal from "./ItemFormModal";
import ReceiveBatchModal from "./ReceiveBatchModal";
import AdjustStockModal from "./AdjustStockModal";
import BatchCorrectionModal from "./BatchCorrectionModal";
import AddFromLibraryModal from "./AddFromLibraryModal";
import InventoryCountTab from "./InventoryCountTab";
import ReorderTab from "./ReorderTab";
import useAnvilPro from "./useAnvilPro";

export default function InventoryView({
  inv = [],
  setInv,
  jobs = [],
  setJobs,
  users,
  user,
  companyId = null,
  perms,
  inventorySearchQuery,
  setInventorySearchQuery,
  lang = "en",
  onOpenJob,
}) {
  const t = translations[lang] || translations.en;
  // "catalog" is the live stock grid; "count" is the monthly physical count and
  // the variance it exposes. They share this screen because they are the same
  // subject seen two ways: what the books say, and whether the books are true.
  const [tab, setTab] = useState("catalog");
  // For what to SHOW only. The reorder endpoints re-check Pro on the server.
  const anvilPro = useAnvilPro();
  const [srch, setSrch] = useState(inventorySearchQuery);
  const [cat, setCat] = useState("All");
  // The two price sorts only exist for someone who may see pricing, so the valid
  // list is built from the same condition that renders the options. That is what
  // lets useStickySort drop a remembered "price_low" if the permission goes away,
  // rather than leaving the dropdown showing blank.
  const sortOptions = useMemo(
    () => [
      { value: "name_az", label: t.invSortNameAZ },
      { value: "name_za", label: t.invSortNameZA },
      { value: "cat_az", label: t.invSortCatAZ },
      { value: "stock_low", label: t.invSortStockLow },
      { value: "stock_high", label: t.invSortStockHigh },
      ...(perms.inv_pricing_view
        ? [
            { value: "price_low", label: t.invSortPriceLow },
            { value: "price_high", label: t.invSortPriceHigh },
          ]
        : []),
    ],
    [t, perms.inv_pricing_view],
  );
  const [sortBy, setSortBy] = useStickySort(
    "inventory",
    sortOptions.map((o) => o.value),
    "name_az",
  );
  const [modal, setModal] = useState(null);
  const [sel, setSel] = useState(null);
  // Which batch the correction dialog is opened on. Sibling of `sel`; the
  // dialog owns its own form state, the parent owns the selection.
  const [batchSel, setBatchSel] = useState(null);
  useEffect(() => {
    setSrch(inventorySearchQuery);
  }, [inventorySearchQuery]);

  const { showToast } = useNotify();

  // Fix 8: Memoize categories array computation so it only evaluates if inv updates
  const cats = useMemo(() => {
    const rawCats = inv.map((i) => i?.cat).filter(Boolean);
    return ["All", ...new Set(rawCats)].sort();
  }, [inv]);

  // Fix 3 & 8: Memoize filtered inventory grid search with comprehensive null-protection fallbacks
  const filtered = useMemo(() => {
    const sorters = {
      name_az: (a, b) => (a?.name || "").localeCompare(b?.name || "", undefined, { numeric: true }),
      name_za: (a, b) => (b?.name || "").localeCompare(a?.name || "", undefined, { numeric: true }),
      cat_az: (a, b) => (a?.cat || "").localeCompare(b?.cat || ""),
      stock_low: (a, b) => tot(a) - tot(b),
      stock_high: (a, b) => tot(b) - tot(a),
      price_low: (a, b) => newestPrice(a) - newestPrice(b),
      price_high: (a, b) => newestPrice(b) - newestPrice(a),
    };
    return inv
      .filter(
        (i) =>
          (i?.name || "").toLowerCase().includes(srch.toLowerCase()) &&
          (cat === "All" || i?.cat === cat),
      )
      .sort(sorters[sortBy] || sorters.name_az);
  }, [inv, srch, cat, sortBy]);

  // Fix 3 & 8: Memoize bulk filtering to avoid redundant rendering computations

  // Reorder signalling uses vivid traffic-light colors ON PURPOSE — not the muted
  // barnwood brand tokens (C.rd is rust, C.am is brown, C.gr is sage). A low item has to
  // jump off the screen so it's obvious what needs ordering; functional clarity beats
  // brand harmony for this one signal. Scoped to inventory, so nothing else reskins.
  //
  // STOCK_YELLOW reads --c-stock-low rather than --c-warn: --c-warn also colors
  // small text in ~24 other views and can't go past ~4.5:1 against white without
  // hurting legibility there. Nothing else reads --c-warn as a dot next to a
  // rust dot, so it never had to be THIS distinct from red — --c-stock-low does.
  const STOCK_RED = C.rust;
  const STOCK_YELLOW = C.stockLow;
  const STOCK_GREEN = C.pasture;

  const toggleSpecial = async (item, e) => {
    e.stopPropagation();
    if (!perms.inv_edit) return;
    const special = !item.special;
    try {
      const { error } = await updateRowStrict("inventory", item.id, { special });
      if (error) throw error;
      setInv((p) => p.map((i) => (i.id === item.id ? { ...i, special } : i)));
      setSel((p) => (p && p.id === item.id ? { ...p, special } : p));
      await logAction(
        user?.id ?? null,
        user?.email ?? null,
        "INV_MUTATION",
        `${special ? "Marked" : "Unmarked"} "${item.name}" as special`,
        { item_id: item.id, special },
        "inventory",
      );
    } catch (err) {
      showToast(`${t.invSpecialFail} ${err.message}`, "error");
    }
  };

  const setPhoto = async (id, data) => {
    try {
      const photo_url = data
        ? await uploadPhotoToBucket("inventory-photos", user.companyId, id, data)
        : null;
      const { error } = await updateRowStrict("inventory", id, { photo_url });
      if (error) throw error;
      setInv((p) => p.map((i) => (i.id === id ? { ...i, photo_url } : i)));
      setSel((p) => (p && p.id === id ? { ...p, photo_url } : p));
    } catch (err) {
      showToast(`${t.invPhotoFail} ${err.message}`, "error");
    }
  };

  // Current batches for one item straight from the database. Local state can
  // be hours old (it loads once at sign-in), so batch mutations must build on
  // this instead of the in-memory copy or they erase other devices' changes.
  const fetchLiveBatches = async (itemId) => {
    const { data, error } = await supabase
      .from("inventory")
      .select("batches")
      .eq("id", itemId)
      .single();
    if (error) throw error;
    return data?.batches || [];
  };

  // Every dialog reports what changed rather than being handed a setter. This is
  // the single place that folds a result into both the catalog list and the item
  // currently open behind the dialog, so the two cannot drift apart.
  const patchItem = (id, changes) => {
    setInv((p) => p.map((i) => (i.id === id ? { ...i, ...changes } : i)));
    setSel((p) => (p && p.id === id ? { ...p, ...changes } : p));
  };
  const patchBatches = (id, batches) => patchItem(id, { batches });

  const deleteItem = async () => {
    if (!sel || !window.confirm(t.invDeleteConfirm.replace("{name}", sel.name))) return;
    const { error } = await supabase.from("inventory").delete().eq("id", sel.id);
    if (error) {
      showToast(`${t.invDbError} ${error.message}`, "error");
      return;
    }
    setInv((p) => p.filter((i) => i.id !== sel.id));
    await logAction(
      user?.id ?? null,
      user?.email ?? null,
      "INV_MUTATION",
      `Permanently purged catalog blueprint item: "${sel.name}"`,
      { item_id: sel.id },
    );
    setModal(null);
  };

  return (
    <div>
      <PageHeader
        icon={Package}
        title={t.inventory || "Inventory"}
        subtitle={`${inv.length} ${t.invCatalogPositions} · ${t.invRealtimeStock}`}
        actions={
          <Row
            align="stretch"
            wrap
            style={{ visibility: tab === "catalog" ? "visible" : "hidden" }}
          >
            {perms.inv_bulk_receive && (
              <Btn v="gold" onClick={() => setModal("bulk")}>
                <Package size={14} aria-hidden="true" /> {t.invReceiveBulk}
              </Btn>
            )}
            {perms.inv_edit && (
              <Btn v="outline" onClick={() => setModal("tpl")}>
                <LayoutTemplate size={14} aria-hidden="true" /> {t.invTemplates}
              </Btn>
            )}
            {/* Importing from the library IS adding items, so it rides on inv_edit
                rather than inviting a permission of its own. Placed before Add item
                because it is the faster road to the same place — most of what a new
                company needs is already in the library. */}
            {perms.inv_edit && (
              <Btn v="outline" onClick={() => setModal("library")}>
                <Library size={14} aria-hidden="true" /> {t.invAddFromLibrary}
              </Btn>
            )}
            {perms.inv_edit && (
              <Btn v="primary" onClick={() => setModal("add")}>
                <Plus size={14} aria-hidden="true" /> {t.invAddItem}
              </Btn>
            )}
          </Row>
        }
      />

      {/* The count tab is hidden entirely without inv_count, rather than shown
          disabled. A greyed tab advertises a feature and invites a request; this
          is warehouse-floor work that most roles have no part in. Admin resolves
          every permission to true (see getEffectivePerms), so it always appears
          for them. Hiding the tab is presentation only — canEdit inside the tab
          still gates the writes. */}
      <Tabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: "catalog", icon: Grid3x3, label: t.invTabCatalog, title: t.invTabCatalogHint },
          ...(perms.inv_count
            ? [{ id: "count", icon: Calculator, label: t.invTabCount, title: t.invTabCountHint }]
            : []),
          // Shown to anyone who can edit inventory, Pro or not: without Pro the tab
          // explains the add-on instead of vanishing, which is how a company finds out.
          ...(perms.inv_edit
            ? [{ id: "reorder", icon: PackageCheck, label: "Reorders", title: "Anvil Pro" }]
            : []),
        ]}
      />

      {/* Checked again here, not just on the tab button. Someone whose permission
          is revoked while sitting on the count tab would otherwise keep the sheet
          on screen, because `tab` is component state and losing the button does
          not change it. */}
      {tab === "reorder" && perms.inv_edit ? (
        <ReorderTab pro={anvilPro} canOpenSettings={!!perms.settings_manage} t={t} />
      ) : tab === "count" && perms.inv_count ? (
        <InventoryCountTab
          inv={inv}
          jobs={jobs}
          users={users}
          user={user}
          companyId={companyId}
          perms={perms}
          lang={lang}
          fetchLiveBatches={fetchLiveBatches}
          onAdjusted={patchBatches}
        />
      ) : (
        <>
          <Row gap={4} align="stretch" wrap style={{ marginBottom: 14 }}>
            <Stack gap={0} style={{ flex: 1, minWidth: 160, maxWidth: 300 }}>
              <Inp
                prefix={<Search size={13} />}
                placeholder={t.searchInventory || "Search items..."}
                value={srch}
                onChange={(e) => {
                  setSrch(e.target.value);
                  if (typeof setInventorySearchQuery === "function") {
                    setInventorySearchQuery(e.target.value);
                  }
                }}
              />
            </Stack>
            <Sel value={cat} onChange={(e) => setCat(e.target.value)} style={{ width: "auto" }}>
              {cats.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Sel>
            <Sel
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label={t.invSortAria}
              style={{ width: "auto" }}
            >
              {sortOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </Sel>
          </Row>

          <CardGrid minWidth={260}>
            {filtered.map((item) => {
              const stock = tot(item);
              const photo = item.photo_url;

              // Traffic light: RED = order now (out, or at/below the reorder point),
              // YELLOW = getting close, GREEN = healthy. `critical` drives the alert flag.
              const getStockStatusMeta = (currentStock, alertThreshold) => {
                const th = alertThreshold || 0;
                // Below zero is NOT the same as empty, and collapsing the two into
                // "Out of Stock" was hiding the more serious of the two. Empty means
                // order more. Negative means the books are provably wrong: more was
                // issued than ever existed, so nothing on this card can be trusted
                // until someone counts the shelf. It gets the octagon (not just the
                // dot every other severity shares) so it still reads as distinct at
                // a glance.
                if (currentStock < 0)
                  return {
                    dot: <AlertOctagon size={11} aria-hidden="true" />,
                    label: t.invStockNegative,
                    color: STOCK_RED,
                    critical: true,
                    negative: true,
                  };
                if (currentStock === 0)
                  return {
                    dot: <StatusDot color={STOCK_RED} />,
                    label: t.invStockOut,
                    color: STOCK_RED,
                    critical: true,
                  };
                if (currentStock <= th)
                  return {
                    dot: <StatusDot color={STOCK_RED} />,
                    label: t.invStockReorder,
                    color: STOCK_RED,
                    critical: true,
                  };
                if (currentStock <= th * 1.5)
                  return {
                    dot: <StatusDot color={STOCK_YELLOW} />,
                    label: t.invStockLow,
                    color: STOCK_YELLOW,
                    critical: false,
                  };
                return {
                  dot: <StatusDot color={STOCK_GREEN} />,
                  label: t.invStockIn,
                  color: STOCK_GREEN,
                  critical: false,
                };
              };

              const stockStatus = getStockStatusMeta(stock, item.alrt);

              return (
                <Card
                  key={item.id}
                  variant="raised"
                  pad="none"
                  containsActions
                  onClick={() => {
                    setSel(item);
                    setModal("detail");
                  }}
                  style={{
                    overflow: "hidden",
                    // Border tracks stock state; gold overrides it for a starred item.
                    border: item.special ? `2px solid ${C.gold}` : `2px solid ${stockStatus.color}`,
                    position: "relative",
                  }}
                >
                  {(perms.inv_edit || item.special) && (
                    <button
                      onClick={(e) => toggleSpecial(item, e)}
                      disabled={!perms.inv_edit}
                      title={item.special ? t.invRemoveSpecial : t.invMarkSpecial}
                      style={{
                        position: "absolute",
                        top: 8,
                        right: 8,
                        zIndex: 2,
                        width: 26,
                        height: 26,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        background: "rgba(0,0,0,0.45)",
                        border: "none",
                        borderRadius: "50%",
                        padding: 0,
                        color: item.special ? C.gold : C.w,
                        cursor: perms.inv_edit ? "pointer" : "default",
                      }}
                    >
                      <Star
                        size={14}
                        fill={item.special ? "currentColor" : "none"}
                        aria-hidden="true"
                      />
                    </button>
                  )}
                  {photo ? (
                    <div
                      style={{
                        height: 110,
                        overflow: "hidden",
                        background: C.lg,
                        position: "relative",
                      }}
                    >
                      <img
                        src={photo}
                        alt={item.name}
                        style={{ width: "100%", height: "100%", objectFit: "cover" }}
                      />
                      <div
                        style={{
                          position: "absolute",
                          top: 8,
                          left: 8,
                          display: "flex",
                          alignItems: "center",
                          gap: 4,
                          background: "rgba(0,0,0,0.65)",
                          color: C.w,
                          borderRadius: 20,
                          fontSize: "var(--text-2xs)",
                          padding: "2px 8px",
                          fontWeight: "var(--weight-bold)",
                        }}
                      >
                        {stockStatus.dot} {stockStatus.label}
                      </div>
                    </div>
                  ) : (
                    <div style={{ height: 6, background: stockStatus.color }} />
                  )}

                  <Stack gap={0} style={{ padding: 14 }}>
                    <Row
                      gap={0}
                      align="flex-start"
                      justify="space-between"
                      style={{ marginBottom: 8 }}
                    >
                      <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                        {!photo && (
                          <Row
                            gap={1}
                            style={{
                              fontSize: "var(--text-2xs)",
                              fontWeight: "var(--weight-extrabold)",
                              color: stockStatus.color,
                              textTransform: "uppercase",
                              marginBottom: 2,
                            }}
                          >
                            {stockStatus.dot} {stockStatus.label}
                          </Row>
                        )}
                        <Text size="base" weight="extrabold" color={C.navy} truncate>
                          {item.name}
                        </Text>
                        <Muted>{item.cat}</Muted>
                      </Stack>
                      {stockStatus.critical && (
                        <AlertOctagon
                          size={15}
                          color={STOCK_RED}
                          style={{ marginLeft: 4, flexShrink: 0 }}
                          aria-hidden="true"
                        />
                      )}
                    </Row>

                    <Row gap={0} justify="space-between">
                      <div>
                        <Text size="3xl" weight="black" color={stockStatus.color}>
                          {stock}
                        </Text>
                        <Muted>{item.unit} available</Muted>
                        {/* Says what to DO about it. A red number alone gets read as
                        "we are out", and the person restocks instead of recounting
                        — which leaves the negative in place and the next job
                        costed against stock that was never there. */}
                        {stockStatus.negative && (
                          <Text
                            size="2xs"
                            weight="bold"
                            color={STOCK_RED}
                            style={{ marginTop: 2, maxWidth: 150, lineHeight: 1.3 }}
                          >
                            {t.invNegativeHint}
                          </Text>
                        )}
                      </div>
                      {perms.inv_pricing_view ? (
                        <Stack gap={0} style={{ textAlign: "right" }}>
                          <Text size="base" weight="extrabold" color={C.blue}>
                            {fm(newestPrice(item))}
                          </Text>
                          <Muted size="2xs">per {item.unit?.replace(/s$/, "") || "unit"}</Muted>
                        </Stack>
                      ) : (
                        <Muted>{t.invPricingRestricted}</Muted>
                      )}
                    </Row>

                    {!photo && (
                      <Meter
                        value={stock / (item.alrt * 3 || 1)}
                        color={stockStatus.color}
                        height={4}
                        style={{ marginTop: 8 }}
                      />
                    )}

                    <Row
                      gap={0}
                      align="stretch"
                      justify="space-between"
                      style={{ fontSize: "var(--text-2xs)", color: C.sub, marginTop: 6 }}
                    >
                      <span>
                        Min Alert: {item.alrt} {item.unit}
                      </span>
                      <span>
                        {(item.batches || []).length} batch
                        {(item.batches || []).length !== 1 ? "es" : ""}
                      </span>
                    </Row>
                  </Stack>
                </Card>
              );
            })}

            {/* Two different nothings, same as the library dialog draws them. An
                empty catalog is a company's first day and the one moment the
                library is worth the most, so it gets named here rather than left
                to a button in the toolbar competing with "Add item". A filter that
                matches nothing is just a filter. */}
            {filtered.length === 0 &&
              (inv.length === 0 ? (
                <EmptyState
                  spanGrid
                  icon={Library}
                  message={t.invCatEmptyTitle}
                  subtitle={t.invCatEmptyBody}
                  actions={
                    perms.inv_edit && (
                      <Btn v="primary" onClick={() => setModal("library")}>
                        <Library size={14} aria-hidden="true" /> {t.invAddFromLibrary}
                      </Btn>
                    )
                  }
                />
              ) : (
                <EmptyState spanGrid well icon={Search} message={t.invCatNoMatch} />
              ))}
          </CardGrid>
        </>
      )}

      {/* ── JOB MATERIAL TEMPLATES MANAGER ── */}
      {modal === "tpl" && (
        <JobTemplatesModal
          inv={inv}
          companyId={companyId}
          lang={lang}
          onClose={() => setModal(null)}
        />
      )}

      {modal === "bulk" && perms.inv_bulk_receive && (
        <BulkReceiveModal
          lang={lang}
          inv={inv}
          setInv={setInv}
          users={users}
          user={user}
          perms={perms}
          onClose={() => setModal(null)}
        />
      )}

      {modal === "detail" && sel && (
        <ItemDetailModal
          lang={lang}
          item={sel}
          users={users}
          perms={perms}
          onSetPhoto={setPhoto}
          onEdit={() => setModal("edit")}
          onReceive={() => setModal("rcv")}
          onAdjust={() => setModal("adjust")}
          onDelete={deleteItem}
          onCorrectBatch={(b) => {
            setBatchSel(b);
            setModal("batch");
          }}
          onClose={() => setModal(null)}
        />
      )}

      {modal === "library" && perms.inv_edit && (
        <AddFromLibraryModal
          inv={inv}
          user={user}
          lang={lang}
          // The rows come back from the insert's select(), so this is what the
          // database actually stored rather than an optimistic guess.
          onImported={(rows) => setInv((p) => [...p, ...rows])}
          onClose={() => setModal(null)}
        />
      )}

      {(modal === "add" || (modal === "edit" && sel)) && (
        <ItemFormModal
          item={modal === "edit" ? sel : null}
          anvilPro={anvilPro}
          user={user}
          perms={perms}
          fetchLiveBatches={fetchLiveBatches}
          onCreated={(record) => setInv((p) => [...p, record])}
          onSaved={patchItem}
          onClose={() => setModal(modal === "edit" ? "detail" : null)}
        />
      )}

      {modal === "rcv" && sel && (
        <ReceiveBatchModal
          item={sel}
          user={user}
          users={users}
          perms={perms}
          fetchLiveBatches={fetchLiveBatches}
          onReceived={patchBatches}
          onClose={() => setModal("detail")}
        />
      )}

      {modal === "adjust" && sel && (
        <AdjustStockModal
          item={sel}
          user={user}
          users={users}
          fetchLiveBatches={fetchLiveBatches}
          onAdjusted={patchBatches}
          onClose={() => setModal("detail")}
          jobs={jobs}
          lang={lang}
          // Build Jobs is where the job's own corrections live.
          onOpenJob={perms.jobs_build || perms.jobs_close ? onOpenJob : undefined}
        />
      )}

      {modal === "batch" && sel && batchSel && (
        <BatchCorrectionModal
          lang={lang}
          item={sel}
          batch={batchSel}
          jobs={jobs}
          users={users}
          user={user}
          perms={perms}
          fetchLiveBatches={fetchLiveBatches}
          onCorrected={patchBatches}
          onJobRecosted={(jobId, next) =>
            setJobs?.((p) => p.map((x) => (x.id === jobId ? { ...x, ...next } : x)))
          }
          onClose={() => {
            setBatchSel(null);
            setModal("detail");
          }}
        />
      )}
    </div>
  );
}
