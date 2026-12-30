// src/features/jobs/PullInventoryView.jsx
// ── Pull Inventory ────────────────────────────────
import { useState, useEffect, useRef, Fragment } from "react";
import {
  ClipboardList,
  X,
  Sparkles,
  Bell,
  User,
  Truck,
  AlertTriangle,
  Pencil,
  Plus,
  Undo2,
} from "lucide-react";
import {
  C,
  fd,
  fm,
  doFifo,
  uid,
  tot,
  mkJI,
  mergePullTracking,
  todayLocal,
  applyReturnBatch,
  groupJobsByDay,
  jobStatusMeta,
} from "@/shared/utils/helpers";
import { displayNameOf } from "@/shared/utils/people";
import { planAnomalies } from "./pullReview";
import { canAddPull } from "./addPullMaterials";
import AddPullMaterialsModal from "./AddPullMaterialsModal";
import { canCorrectPull } from "./correctPull";
import CorrectPullModal from "./CorrectPullModal";
import { translations } from "@/shared/utils/translations";
import { useStickySort } from "@/shared/hooks/useStickySort";
import { generatePDF } from "./pdfGenerator";
// syncStatusOf answers "is there anything left to send". Not filing a second copy of
// the report is syncJobReportToAccuLynx's own business now, since only the report half
// is once-only — the cost has to stay retriable after AccuLynx refuses it.
// The badge and sync modal that used to need the rest went with the Completed tab.
import {
  syncJobReportToAccuLynx,
  syncStatusOf,
  costOnly,
  checkAccuLynxJobRef,
} from "./accuLynxSync";
// Two ways a sync is doomed before it starts rather than merely unlucky: a PO no
// AccuLynx job carries, and a sibling job on a shared PO whose cost is identical to
// the penny. Both are only fixable while somebody is still standing here.
import { collidingSibling } from "./poCollisions";
import {
  Btn,
  Bdg,
  Modal,
  Fld,
  TA,
  Inp,
  Sel,
  PhotoUpload,
  StatusDot,
  PageHeader,
  CardGrid,
  FilterPill,
  EmptyState,
  Row,
  Stack,
  Text,
  Muted,
  Table,
  Callout,
  TextBtn,
  Eyebrow,
  Divider,
  Card,
  CheckChip,
} from "@/shared/components/UIPrimitives";
import { logAction } from "@/shared/utils/logger";
import { tellFollowers } from "@/shared/utils/platformFollowers";
import { supabase, updateRowStrict, isTransportError } from "@/shared/utils/supabase";
import { sendLowStockAlerts } from "@/features/inventory/lowStockAlerts";
import { useNotify } from "@/shared/context/NotificationContext";
import { uploadPhotoToBucket } from "@/shared/utils/storageBucketUpload";
import { sendEmail, escapeHtml as esc } from "@/shared/utils/email";
import { notifyJobMove } from "./jobNotifications";
import JobHandoff from "./JobHandoff";
import SearchBar, { matchesQuery } from "@/shared/components/SearchBar";

// The values of the <option> list in this view's sort dropdown, in the same
// order. useStickySort checks a remembered choice against this before trusting
// it, so a sort that is renamed or removed later degrades to the default rather
// than leaving the control blank. Keep it in step with the JSX.
const SORTS = ["oldest", "newest", "name_az", "name_za", "po", "status"];

export default function PullInventory({
  jobs = [],
  company = null,
  jobNotifications = {},
  setJobs,
  inv = [],
  setInv,
  vehs = [],
  jobTrailers = [],
  setJobTrailers,
  users = [],
  user,
  perms,
  activeLogo,
  acculynxConfig,
  jSC,
  lang,
  openItemId,
  onOpenItemHandled,
  highlight,
  onHighlightCleared,
  onShowJobIn,
}) {
  const { showToast, confirm } = useNotify();
  const t = translations[lang] || translations.en;
  const [sel, setSel] = useState(null);
  const [modal, setModal] = useState(null);
  const [pullQtys, setPullQtys] = useState({});
  const [retQtys, setRetQtys] = useState({});

  const [pulling, setPulling] = useState(false);
  const [returning, setReturning] = useState(false);
  // Lines that would take stock below zero, held for confirmation. Non-null means
  // the pull was computed against LIVE batches, found a shortfall, and stopped
  // before committing anything. See confirmPull.
  const [shortWarn, setShortWarn] = useState(null);
  // Lines whose quantity disagrees with the approved plan, held for confirmation.
  // Raised before the warehouse is even read — see confirmPull.
  const [planWarn, setPlanWarn] = useState(null);
  // Oldest first, matching Build Jobs: the queue reads in creation order, so the
  // job that has been waiting longest is at the top rather than buried at the
  // bottom. The dropdown still offers newest-first.
  const [sortBy, setSortBy] = useStickySort("pull", SORTS, "oldest");
  const [srch, setSrch] = useState("");
  // "all" | "approved" | "active". Defaults to all so the view opens showing the
  // whole queue — narrowing is a choice the user makes, not a state they land in
  // and have to notice they are in.
  const [statusFilt, setStatusFilt] = useState("all");
  const [editForm, setEditForm] = useState({});
  const [editItems, setEditItems] = useState([]);
  const [editItemSearch, setEditItemSearch] = useState("");
  const [savingEdit, setSavingEdit] = useState(false);

  // The handed-over card, so the effect below can scroll to it.
  const highlightRef = useRef(null);
  // The pipeline hand-off card: { job, kind }. See JobHandoff.
  const [handoff, setHandoff] = useState(null);

  const isField = user.role === "field";

  const fieldUsers = users.filter(
    (u) => (u.role === "field" || u.role === "Site Supervisor") && u.active,
  );

  const startEditJob = (job) => {
    setEditForm({
      po: job.po || "",
      name: job.title || job.name || "",
      addr: job.addr || "",
      notes: job.notes || "",
      scheduledDate: job.scheduledDate || "",
      assignedto: job.assignedto || job.assignedTo || "",
    });
    setEditItems((job.items || job.materials || []).filter(Boolean));
    setEditItemSearch("");
    setModal("edit");
  };

  const editFiltInv = inv.filter(
    (i) =>
      (i?.name || "").toLowerCase().includes(editItemSearch.toLowerCase()) &&
      !editItems.find((x) => x.iid === i.id),
  );

  const addEditItem = (item) => {
    setEditItems((p) => [...p, mkJI(item.id, item.name, item.cat, item.unit, 1)]);
  };

  const updateEditItemQty = (iid, val) => {
    setEditItems((p) =>
      p.map((x) => (x.iid === iid ? { ...x, planned: Math.max(0, parseFloat(val) || 0) } : x)),
    );
  };

  const removeEditItem = async (item) => {
    if (item.pulled > 0) {
      const go = await confirm({
        title: t.pullRemoveTitle,
        message: `"${item.iname}" ${t.pullRemoveConfirm.replace("{qty}", item.pulled).replace("{unit}", item.unit || "")}`,
        confirmLabel: t.pullRemoveYes,
        tone: "danger",
      });
      if (!go) return;
    }
    setEditItems((p) => p.filter((x) => x.iid !== item.iid));
  };

  const saveJobEdit = async () => {
    if (!sel) return;
    setSavingEdit(true);
    const prevAssignedTo = sel.assignedto || sel.assignedTo || "";
    const reassigned = editForm.assignedto && editForm.assignedto !== prevAssignedTo;

    const payload = {
      po: editForm.po,
      title: editForm.name,
      addr: editForm.addr,
      notes: editForm.notes,
      scheduledDate: editForm.scheduledDate,
      assignedto: editForm.assignedto,
      items: editItems,
      materials: editItems,
      ...(reassigned ? { newforassigned: true } : {}),
    };

    try {
      // A crew may have pulled materials while this edit was open — merge the
      // live pull-tracking onto the edited list so it can't be erased.
      const { data: liveJob, error: liveErr } = await supabase
        .from("jobs")
        .select("items, materials")
        .eq("id", sel.id)
        .single();
      if (liveErr) throw liveErr;
      const mergedItems = mergePullTracking(editItems, liveJob?.items || liveJob?.materials);
      payload.items = mergedItems;
      payload.materials = mergedItems;

      const { error } = await updateRowStrict("jobs", sel.id, payload);
      if (error) throw error;

      const updated = { ...sel, ...payload };
      setJobs((p) => p.map((j) => (j.id === sel.id ? updated : j)));
      setSel(updated);

      await logAction(
        user.id,
        user.email,
        "JOB_BUILD_EDIT",
        `Edited job details for "${editForm.name}" (PO: ${editForm.po}) from Pull Inventory`,
        { job_id: sel.id, changes: payload },
        "production",
      );

      if (reassigned) {
        const assignedUser = users.find((u) => u.id === editForm.assignedto);
        if (assignedUser?.email) {
          sendEmail({
            to: assignedUser.email,
            subject: `Job Reassigned to You: ${editForm.name}`,
            html: `<h2>A job has been reassigned to you</h2>
                   <p><strong>Job:</strong> ${esc(editForm.name)}</p>
                   <p><strong>PO:</strong> ${esc(editForm.po)}</p>
                   <p><strong>Address:</strong> ${esc(editForm.addr || "N/A")}</p>
                   <p>Log in to view details and pull inventory.</p>`,
          });
        }
      }

      showToast(t.pullJobSaved, "success");
      setModal(null);
    } catch (err) {
      console.error("Failed to save job edit:", err);
      showToast(`${t.pullSaveError} ${err.message}`, "error");
    } finally {
      setSavingEdit(false);
    }
  };

  const toggleJobTrailer = async (jobId, trailerId) => {
    if (typeof setJobTrailers !== "function") return;
    const job = jobs.find((j) => j.id === jobId) || sel;
    const trailerName = vehs.find((v) => v.id === trailerId)?.name || trailerId;
    const existing = jobTrailers.find((jt) => jt.job_id === jobId && jt.trailer_id === trailerId);
    const supervisorId = job?.assignedto || job?.assignedTo;
    const isLive = !!(job && supervisorId && job.status !== "draft");

    const notifySupervisorOfTrailerChange = async (action) => {
      if (!isLive) return;
      try {
        const { error } = await supabase
          .from("jobs")
          .update({ newforassigned: true })
          .eq("id", jobId);
        if (error) throw error;
        setJobs((p) => p.map((j) => (j.id === jobId ? { ...j, newforassigned: true } : j)));
      } catch (err) {
        console.error("Failed to flag job for trailer update notification:", err);
      }

      const assignedUser = users.find((u) => u.id === supervisorId);
      if (assignedUser?.email) {
        sendEmail({
          to: assignedUser.email,
          subject: `Trailer Update — ${job.title || job.name} (PO: ${job.po})`,
          html: `<h2>Trailer requirement updated for your job</h2>
                 <p><strong>Job:</strong> ${esc(job.title || job.name)}</p>
                 <p><strong>PO:</strong> ${esc(job.po)}</p>
                 <p>Trailer <strong>${esc(trailerName)}</strong> ${action === "added" ? "now needs to be brought to this job." : "is no longer needed for this job."}</p>`,
        });
      }
      showToast(
        `${assignedUser?.name || t.pullSupervisor} ${action === "added" ? t.pullTrailerAddedMsg : t.pullTrailerRemovedMsg}`,
        "success",
      );
    };

    if (existing) {
      setJobTrailers((p) => p.filter((jt) => jt.id !== existing.id));
      try {
        const { error } = await supabase.from("job_trailers").delete().eq("id", existing.id);
        if (error) throw error;
        await logAction(
          user.id,
          user.email,
          "JOB_BUILD_EDIT",
          `Removed trailer "${trailerName}" from job "${job?.title || job?.name}"`,
          { job_id: jobId, trailer_id: trailerId },
          "production",
        );
        await notifySupervisorOfTrailerChange("removed");
      } catch (err) {
        console.error("Failed to remove trailer from job:", err);
        showToast(`${t.pullFailRemoveTrailer} ${err.message}`, "error");
        setJobTrailers((p) => [...p, existing]);
      }
    } else {
      const newRow = { id: uid(), job_id: jobId, trailer_id: trailerId };
      setJobTrailers((p) => [...p, newRow]);
      try {
        const { error } = await supabase.from("job_trailers").insert([newRow]);
        if (error) throw error;
        await logAction(
          user.id,
          user.email,
          "JOB_BUILD_EDIT",
          `Assigned trailer "${trailerName}" to job "${job?.title || job?.name}"`,
          { job_id: jobId, trailer_id: trailerId },
          "production",
        );
        await notifySupervisorOfTrailerChange("added");
      } catch (err) {
        console.error("Failed to assign trailer to job:", err);
        showToast(`${t.pullFailAssignTrailer} ${err.message}`, "error");
        setJobTrailers((p) => p.filter((jt) => jt.id !== newRow.id));
      }
    }
  };

  // ── SAFEGUARD PIPELINE MAPPING TO CORRECT DATABASE SHARDS ──
  const jobSorters = {
    newest: (a, b) =>
      new Date(b.created || b.createdAt || 0) - new Date(a.created || a.createdAt || 0),
    oldest: (a, b) =>
      new Date(a.created || a.createdAt || 0) - new Date(b.created || b.createdAt || 0),
    name_az: (a, b) =>
      (a.title || a.name || "").localeCompare(b.title || b.name || "", undefined, {
        numeric: true,
      }),
    name_za: (a, b) =>
      (b.title || b.name || "").localeCompare(a.title || a.name || "", undefined, {
        numeric: true,
      }),
    po: (a, b) =>
      String(a.po || "").localeCompare(String(b.po || ""), undefined, { numeric: true }),
    status: (a, b) => (a.status || "").localeCompare(b.status || ""),
  };
  // Completed/closed jobs drop off this view — Pull Inventory is a work queue,
  // and finished jobs remain reachable from Build Jobs (PDF, close-out).
  const isOpenJob = (j) =>
    j && j.status !== "draft" && j.status !== "completed" && j.status !== "closed";

  // This view is now purely a work queue: approved and active, nothing else.
  //
  // Completed jobs used to stay visible here so a blocked PDF popup could be
  // recovered from the Completed tab. That tab, and the PDF / Sync / Close buttons
  // it existed to reach, are gone: the report is filed by autoSync on completion
  // and again, if needed, by Close in Build Jobs — which is where the close-out
  // work now happens. So there is nothing left on a completed job to come back
  // for, and showing them here only pads the queue with finished work.
  const visibleJob = isOpenJob;
  const mine = isField
    ? jobs.filter((j) => visibleJob(j) && (j.assignedto === user.id || j.assignedTo === user.id))
    : jobs.filter(visibleJob);

  const openJobs = mine;

  // Counts come from the whole set, not the current slice, so each button says
  // what is behind the others before you press them.
  const statusCounts = {
    all: openJobs.length,
    approved: openJobs.filter((j) => j.status === "approved").length,
    active: openJobs.filter((j) => j.status === "active").length,
  };

  const myJobs = (statusFilt === "all" ? openJobs : mine.filter((j) => j.status === statusFilt))
    // Same three fields Build Jobs searches — PO, name, address — because those
    // are what someone standing at the warehouse door actually has to hand.
    .filter((j) => matchesQuery(srch, [j.po, j.title || j.name, j.addr]))
    .sort(jobSorters[sortBy] || jobSorters.oldest);

  // Date bands, same as Build Jobs. myJobs is already sorted and groupJobsByDay
  // keeps that order inside each band, so the dropdown orders the jobs within a
  // day while the days themselves stay in sequence.
  const dayGroups = groupJobsByDay(myJobs, { newestFirst: sortBy === "newest" });

  const openJob = async (j) => {
    if (!j) return;
    setSel(j);
    const isNew = j.newforassigned;
    if (isNew && (j.assignedto === user.id || j.assignedTo === user.id)) {
      try {
        const { error } = await supabase
          .from("jobs")
          .update({ newforassigned: false })
          .eq("id", j.id);
        if (error) throw error;
        setJobs((p) => p.map((x) => (x.id === j.id ? { ...x, newforassigned: false } : x)));
      } catch (err) {
        console.error("Failed to update newForAssigned badge:", err);
      }
    }
  };

  // Arriving from "See in Pull Inventory". Scroll the handed-over job into view so
  // it is not merely highlighted somewhere below the fold. If the filter in force
  // hides it, widen to "all" first — landing on a screen that does not contain the
  // job you were just sent to is worse than no navigation at all.
  useEffect(() => {
    if (!highlight?.id) return;
    const target = jobs.find((j) => String(j.id) === String(highlight.id));
    // Only move the filter when the current one would hide the job. Prefer the
    // job's own status over widening to "all": the hand-off card just said it is
    // Active, so landing on Active shows the same thing the message promised.
    if (target && statusFilt !== "all" && target.status !== statusFilt) {
      setStatusFilt(["approved", "active"].includes(target.status) ? target.status : "all");
    }
    const id = setTimeout(() => {
      highlightRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
    return () => clearTimeout(id);
  }, [highlight?.id, jobs, statusFilt]);

  // Deep-link from OmniSearch: open the matching job card on arrival
  useEffect(() => {
    if (!openItemId) return;
    const target = jobs.find((j) => String(j.id) === String(openItemId));
    if (target) openJob(target);
    onOpenItemHandled?.();
  }, [openItemId]);

  // Two gates stand in front of the commit, and each one has to be passed
  // explicitly by the person pulling:
  //
  //   planAcked   the quantities do not match the approved plan (off-plan line,
  //               well over plan, or a planned line left at zero). Checked FIRST,
  //               because it reads only what was typed — no database round trip —
  //               and a typo is better caught before the warehouse is even read.
  //   shortAcked  the pull takes stock below zero. Needs the fresh batch read, so
  //               it can only be checked after it.
  //
  // An options object rather than positional flags: the shortfall dialog has to
  // carry planAcked forward (it was already passed to get there), and two
  // booleans in a row would be read wrong by somebody eventually.
  const confirmPull = async ({ planAcked = false, shortAcked = false } = {}) => {
    if (!sel) return;

    // Before anything: does what was typed match what was approved? This is the
    // guard for the mistake the shortfall check cannot see — the right quantity
    // of the WRONG item. Stock is there, FIFO succeeds, nothing goes negative,
    // and the job quietly consumes material it never planned for.
    const planRows = planAnomalies(sel.items || sel.materials || [], (item) => {
      const parsed = parseFloat(pullQtys[item.iid]);
      return Number.isNaN(parsed) ? item.planned || item.qty || 0 : parsed;
    });
    if (planRows.length > 0 && !planAcked) {
      setPlanWarn(planRows);
      return;
    }

    setPulling(true);

    const updItems = [...(sel.items || sel.materials || [])];
    const shortRows = [];
    // Batches touched by this pull, keyed by inventory id. Only these rows get
    // written back — writing the whole in-memory list here used to overwrite
    // stock other devices had received since this session loaded.
    const changedBatches = new Map();
    // Stamped onto the synthetic negative batch so an item found at -1 six months
    // from now still names the job that took it. audit_logs cannot answer that:
    // it is purged at 30 days. The batch row is not.
    const jobRef = `${sel.po ? `PO ${sel.po}` : "No PO"} · ${sel.title || sel.name || "Untitled job"}`;
    const pulledAt = todayLocal();

    try {
      // Re-read current batches for the job's items so FIFO deducts from
      // what's actually in the warehouse now, not this device's snapshot.
      const pullIds = updItems.filter(Boolean).map((i) => i.iid);
      let freshById = new Map();
      if (pullIds.length > 0) {
        const { data: freshRows, error: freshErr } = await supabase
          .from("inventory")
          .select("id,batches")
          .in("id", pullIds);
        if (freshErr) throw freshErr;
        freshById = new Map((freshRows || []).map((r) => [r.id, r.batches || []]));
      }

      for (const item of updItems) {
        if (!item) continue;
        const parsedQty = parseFloat(pullQtys[item.iid]);
        const qty = Number.isNaN(parsedQty) ? item.planned || item.qty || 0 : parsedQty;
        if (qty <= 0) continue;
        if (!freshById.has(item.iid)) continue;

        const res = doFifo({ batches: freshById.get(item.iid) }, qty, {
          by: user.id,
          byName: displayNameOf(user),
          jobId: sel.id,
          ref: jobRef,
        });
        if (res.shortfall > 0) {
          shortRows.push({
            iid: item.iid,
            name: item.iname || item.name,
            unit: item.unit || "",
            requested: qty,
            available: qty - res.shortfall,
            short: res.shortfall,
          });
        }

        changedBatches.set(item.iid, res.batches);
        const ppu = qty > 0 ? res.cost / qty : 0;
        const ji = updItems.findIndex((i) => i && i.iid === item.iid);
        if (ji >= 0) {
          updItems[ji] = {
            ...updItems[ji],
            pulled: qty,
            // The day the material physically left, which is not the day the job
            // closes. Monthly reconciliation files usage by this; without it a job
            // pulled in January and completed in February moves a month's worth of
            // consumption into the wrong period. See features/inventory/inventoryCounts.
            pulledAt,
            priceAtPull: ppu,
            pullCost: res.cost,
            // The batch-by-batch split behind priceAtPull. priceAtPull is a blended
            // average and can't be traced back; this can. It makes a batch price
            // correction exact rather than a guess, and lets a report show what the
            // material actually cost instead of an average of it.
            consumed: res.consumed,
          };
        }
      }

      // Pulling past on-hand is allowed — the roof still needs doing and the
      // warehouse count is sometimes just stale. But it must be a decision, not a
      // side effect discovered afterwards in a toast. The old code committed the
      // negative first and mentioned it second.
      //
      // This check runs on FRESH batches, not the modal's snapshot, so it reflects
      // what another device received or pulled while this screen sat open.
      if (shortRows.length > 0 && !shortAcked) {
        setShortWarn(shortRows);
        return;
      }

      const updatedJob = { ...sel, status: "active", items: updItems, materials: updItems };

      // One transaction (supabase/14). Writing the job and then each item separately
      // meant a failure partway left the job marked pulled with only some stock
      // deducted — and unrecoverable, since the Pull button only shows on `approved`
      // jobs. Either all of this lands or none of it does.
      const { error: commitErr } = await supabase.rpc("commit_job_materials", {
        p_job_id: sel.id,
        p_status: "active",
        p_items: updItems,
        p_batches: Object.fromEntries(changedBatches),
      });
      if (commitErr) throw commitErr;

      setInv((p) =>
        p.map((i) => (changedBatches.has(i.id) ? { ...i, batches: changedBatches.get(i.id) } : i)),
      );
      setJobs((p) => p.map((j) => (j.id === sel.id ? updatedJob : j)));
      setSel(updatedJob);

      // Email the assigned supervisor if the company enabled "Materials pulled".
      notifyJobMove({ transition: "active", job: updatedJob, users, prefs: jobNotifications });
      tellFollowers("jobs.active", updatedJob.id);

      // Pulls are the main way stock drops below threshold — alert the
      // opted-in managers when this pull crosses an item's alert line.
      sendLowStockAlerts(
        [...changedBatches]
          .map(([iid, batches]) => {
            const item = inv.find((i) => i.id === iid);
            return item
              ? {
                  item,
                  prevTotal: tot({ batches: freshById.get(iid) || [] }),
                  newTotal: tot({ batches }),
                }
              : null;
          })
          .filter(Boolean),
        users,
        showToast,
      );

      await handlePullMaterials(sel.id, updItems, shortRows);
      if (shortRows.length > 0) {
        showToast(
          t.pullShortStock.replace(
            "{items}",
            shortRows.map((r) => `${r.name} (${r.short} ${r.unit})`.trim()).join(", "),
          ),
          "warning",
        );
      } else {
        showToast(t.pullPulledOk, "success");
      }
      setShortWarn(null);
      setPlanWarn(null);
      setModal(null);
      setPullQtys({});
      // The job does not leave this screen, but it does leave the queue you were
      // looking at — Approved to Active. Same hand-off question as the others:
      // it disappeared from where you were standing.
      setHandoff({ job: updatedJob, kind: "pulled" });
    } catch (err) {
      console.error("Failed to finalize material pull layout:", err);
      showToast(`${t.pullPullAborted} ${err.message}`, "error");
    } finally {
      setPulling(false);
    }
  };

  const confirmReturn = async () => {
    if (!sel) return;
    setReturning(true);

    const rawItems = sel.items || sel.materials || [];

    // Hoisted out of the try so the recovery path in the catch can still finish
    // the job off when it turns out the commit landed and only the reply was lost.
    let updatedJob = null;
    let newInv = inv;

    // Everything that happens once the job is genuinely completed. Shared by the
    // happy path and the recovery path so a lost response finishes identically to
    // a clean one. The paperwork is NOT here any more — it now runs before the
    // commit, as a gate on it. See the paperwork block below.
    const finish = () => {
      setInv(newInv);
      setJobs((p) => p.map((j) => (j.id === sel.id ? updatedJob : j)));
      // Email the assigned supervisor if the company enabled "Completed".
      notifyJobMove({ transition: "completed", job: updatedJob, users, prefs: jobNotifications });
      tellFollowers("jobs.completed", updatedJob.id);
      setModal(null);
      setRetQtys({});
      setSel(null);
      // Completing takes the job off this screen entirely — it is now the office's
      // to close out. Say so, rather than letting it silently vanish.
      setHandoff({ job: updatedJob, kind: "completed" });
    };

    // The report has to exist and be filed BEFORE the job is marked complete.
    //
    // It used to run 300ms AFTER the commit, in a setTimeout, so a blocked popup
    // or a failed upload produced a warning toast on a job that was already
    // finished and out of the queue — the paperwork silently never happened and
    // nothing prompted anyone to fix it.
    //
    // Each failure now stops the completion and asks. It asks rather than refuses
    // because the roof really is done, and a popup blocker is not a good reason to
    // leave a job open — but that has to be a decision someone makes, not a
    // default. Returning false leaves the job untouched: nothing is committed and
    // no stock has moved.
    const paperworkOk = async () => {
      if (!generatePDF(updatedJob, users, activeLogo, newInv, company)) {
        const go = await confirm({
          title: t.pullPdfBlockedTitle,
          message: t.pullPdfBlockedAsk,
          detail: t.pullPdfBlockedDetail,
          confirmLabel: t.pullCompleteAnyway,
          cancelLabel: t.pullDontComplete,
          tone: "danger",
        });
        if (!go) return false;
      }

      // Only a fully-synced job has nothing left to send. A job whose report filed
      // but whose cost was refused still owes the cost, and it used to be skipped
      // here on the strength of the filed report alone.
      const fullySynced = syncStatusOf(sel) === "synced";

      // ── Two pre-flight checks, before anything is sent ─────────────────────
      //
      // Gated on `enabled` rather than `autoSync`, because neither problem is about
      // this one attempt: a PO that matches nothing cannot be sent by the hourly
      // retry OR by Close Job either, and a cost that collides with a sibling's is
      // refused however it is submitted. A company that uses AccuLynx wants to know
      // now, whether or not it asked for automatic sending.
      //
      // Both ASK rather than refuse. The roof is finished; a numbering mistake in
      // the office is not a reason a crew cannot close out their day. But it has to
      // be a decision somebody makes, because afterwards the job leaves this screen
      // and the chance to mention it is gone.
      const axOn = !!(acculynxConfig?.enabled && acculynxConfig?.proxyUrl);
      if (axOn && !fullySynced) {
        const ref = await checkAccuLynxJobRef({ job: updatedJob, config: acculynxConfig });
        // `known: false` means the CHECK failed, which says nothing about the PO —
        // carry on rather than invent a problem out of a timeout.
        if (ref.known && ref.matched === false) {
          const nearby = (ref.nearby || []).map((n) => `${n.jobNumber} — ${n.name}`).join(", ");
          const go = await confirm({
            title: t.pullPoUnmatchedTitle,
            message: t.pullPoUnmatchedAsk,
            detail: nearby
              ? t.pullPoUnmatchedNearby.replace("{list}", nearby)
              : ref.reason || undefined,
            confirmLabel: t.pullCompleteAnyway,
            cancelLabel: t.pullDontComplete,
            tone: "danger",
          });
          if (!go) return false;
        }

        // Costed off newInv, the inventory this completion is about to produce —
        // the same list the sync itself will price against a moment later.
        const clash = collidingSibling({
          job: updatedJob,
          jobs,
          users,
          inv: newInv,
          company,
        });
        if (clash) {
          const go = await confirm({
            title: t.pullCollisionTitle,
            message: t.pullCollisionAsk
              .replace(
                "{job}",
                clash.sibling.title || clash.sibling.name || clash.sibling.po || "another job",
              )
              .replace("{amount}", `$${clash.amount.toFixed(2)}`),
            detail: t.pullCollisionDetail,
            confirmLabel: t.pullCompleteAnyway,
            cancelLabel: t.pullDontComplete,
            tone: "danger",
          });
          if (!go) return false;
        }
      }

      if (acculynxConfig?.autoSync && !fullySynced) {
        const r = await syncJobReportToAccuLynx({
          job: updatedJob,
          users,
          config: acculynxConfig,
          setJobs,
          activeLogo,
          inv: newInv,
          company,
        });
        if (r.ok) {
          showToast(t.pullReportUploaded, "success");
        } else if (!r.skipped) {
          const go = await confirm({
            title: costOnly(r) ? t.pullCostFailedTitle : t.pullSyncFailedTitle,
            message: costOnly(r) ? t.pullCostFailedAsk : t.pullSyncFailedAsk,
            detail: r.error,
            confirmLabel: t.pullCompleteAnyway,
            cancelLabel: t.pullDontComplete,
            tone: "danger",
          });
          if (!go) return false;
        }
      }
      return true;
    };

    try {
      // Re-read current batches for the items being returned so the return
      // batch stacks on top of live warehouse data. Only these rows get
      // written back — writing the whole in-memory list here used to
      // overwrite stock other devices had received since this session loaded.
      const returnIds = rawItems
        .filter((i) => i && Math.min(parseFloat(retQtys[i.iid]) || 0, i.pulled || 0) > 0)
        .map((i) => i.iid);
      let freshById = new Map();
      if (returnIds.length > 0) {
        const { data: freshRows, error: freshErr } = await supabase
          .from("inventory")
          .select("id,batches")
          .in("id", returnIds);
        if (freshErr) throw freshErr;
        freshById = new Map((freshRows || []).map((r) => [r.id, r.batches || []]));
      }

      const changedBatches = new Map();
      const updItems = rawItems
        .map((item) => {
          if (!item) return null;
          const ret = Math.min(parseFloat(retQtys[item.iid]) || 0, item.pulled || 0);
          if (ret > 0 && freshById.has(item.iid)) {
            // Deterministic batch id, so pressing Complete again after a dropped
            // connection re-posts the same return instead of a second one. See
            // applyReturnBatch.
            changedBatches.set(
              item.iid,
              applyReturnBatch(freshById.get(item.iid), {
                jobId: sel.id,
                iid: item.iid,
                qty: ret,
                price: item.priceAtPull || 0,
                by: user.id,
                byName: displayNameOf(user),
                rcvd: todayLocal(),
              }),
            );
          }
          return { ...item, returned: ret };
        })
        .filter(Boolean);

      const completedAt = new Date().toISOString();
      updatedJob = {
        ...sel,
        status: "completed",
        completed: completedAt,
        completedAt,
        items: updItems,
        materials: updItems,
      };
      newInv = inv.map((i) =>
        changedBatches.has(i.id) ? { ...i, batches: changedBatches.get(i.id) } : i,
      );

      // The gate. Nothing below this line runs unless the report is produced and
      // filed, or the user has explicitly chosen to finish without it.
      if (!(await paperworkOk())) {
        setReturning(false);
        return;
      }

      // Same transaction guarantee as the pull: returned stock and the job's
      // completion land together, or neither does.
      const { error: commitErr } = await supabase.rpc("commit_job_materials", {
        p_job_id: sel.id,
        p_status: "completed",
        p_items: updItems,
        p_batches: Object.fromEntries(changedBatches),
        p_completed: completedAt,
      });
      if (commitErr) throw commitErr;

      finish();
    } catch (err) {
      console.error("Failed to complete job procedures:", err);

      // "TypeError: Failed to fetch" is the browser reporting that no response
      // ever came back — a truck losing its hotspot mid-request. Labelling that a
      // "Database Error" points every investigation at the wrong system, and it
      // buries the part that matters: the transaction may have COMMITTED with only
      // the reply lost, leaving the job completed server-side while this device
      // still shows it active, with no PDF and no AccuLynx sync. So ask the
      // database which of the two happened rather than guessing.
      if (isTransportError(err) && updatedJob) {
        try {
          const { data: row, error: probeErr } = await supabase
            .from("jobs")
            .select("status,completed,completedAt")
            .eq("id", sel.id)
            .maybeSingle();
          if (!probeErr && row?.status === "completed") {
            // Carry the timestamp the database actually recorded, not the one
            // this attempt generated — the commit that landed was the earlier one.
            updatedJob = { ...updatedJob, completed: row.completed, completedAt: row.completedAt };
            finish();
            return;
          }
        } catch {
          // Still no signal. Fall through to the honest message below.
        }
        showToast(t.pullReturnOffline, "error");
        return;
      }

      showToast(`${t.pullReturnError} ${err.message}`, "error");
    } finally {
      setReturning(false);
    }
  };

  // The audit entry for a pull.
  //
  // It used to read "Dispatched staging materials out for Job PO #123 (Smith)" and
  // nothing else. The item list went into metadata under a nested `payload` key
  // that the Audit Log screen never rendered, so in practice the log recorded that
  // SOMETHING was pulled and never what. The description now carries the line count
  // and any shortfall, and the metadata is flat so the Inspect panel can show it.
  const handlePullMaterials = async (jobId, materialsList, shortRows = []) => {
    const lines = (materialsList || []).filter((i) => i && (i.pulled || 0) > 0);
    const jobName = sel.title || sel.name || "Untitled job";
    const shortNote = shortRows.length
      ? ` Went short on ${shortRows.map((r) => `${r.name} (${r.short} ${r.unit})`.trim()).join(", ")}. Stock is now negative, check the count.`
      : "";

    await logAction(
      user.id,
      user.email,
      "INVENTORY_PULL",
      `Pulled ${lines.length} material line${lines.length === 1 ? "" : "s"} for PO ${sel.po || "n/a"} (${jobName}).${shortNote}`,
      {
        job_id: jobId,
        po: sel.po || null,
        job_name: jobName,
        line_count: lines.length,
        lines: lines.map((i) => ({
          item: i.iname || i.name,
          qty: i.pulled,
          unit: i.unit || "",
          planned: i.planned ?? i.qty ?? null,
          unit_cost: i.priceAtPull ?? null,
        })),
        short: shortRows.map((r) => ({
          item: r.name,
          short: r.short,
          unit: r.unit,
          available: r.available,
        })),
      },
      "pull",
    );
  };

  const handleStagePhoto = async (phase, base64Data) => {
    if (!sel) return;
    const columnToUpdate = phase === "before" ? "photo_before_url" : "photo_after_url";

    try {
      const url = base64Data
        ? await uploadPhotoToBucket("job-attachments", user.companyId, sel.id, base64Data)
        : null;
      if (base64Data && !url) throw new Error("Cloud engine failed to return a valid URL.");

      const { error: dbError } = await updateRowStrict("jobs", sel.id, { [columnToUpdate]: url });
      if (dbError) throw dbError;

      setJobs((p) => p.map((j) => (j.id === sel.id ? { ...j, [columnToUpdate]: url } : j)));
      setSel((p) => (p ? { ...p, [columnToUpdate]: url } : p));

      if (url) {
        showToast(
          `${phase === "before" ? t.pullBefore : t.pullAfter} ${t.pullPhotoSynced}`,
          "success",
        );
      }
    } catch (err) {
      console.error("[Storage Upload Failure]:", err);
      showToast(`${t.pullUploadFailed} ${err.message || t.pullNetworkTimeout}`, "error");
    }
  };

  const currentJobPhotos = sel
    ? { before: sel.photo_before_url || null, after: sel.photo_after_url || null }
    : { before: null, after: null };

  return (
    <div>
      <PageHeader
        icon={ClipboardList}
        title={t.pull}
        subtitle={isField ? t.pullYourJobs : t.pullAllJobs}
      />

      <SearchBar
        value={srch}
        onChange={setSrch}
        placeholder={t.pullSearchPlaceholder}
        resultCount={myJobs.length}
        lang={lang}
      >
        <Sel
          value={sortBy}
          onChange={(e) => setSortBy(e.target.value)}
          aria-label={t.pullSortAria}
          style={{ width: "auto" }}
        >
          <option value="oldest">{t.pullSortOldest}</option>
          <option value="newest">{t.pullSortNewest}</option>
          <option value="name_az">{t.pullSortNameAZ}</option>
          <option value="name_za">{t.pullSortNameZA}</option>
          <option value="po">{t.pullSortPO}</option>
          <option value="status">{t.status}</option>
        </Sel>
      </SearchBar>

      {/* Same place and same shape as the Build Jobs tabs: directly under the
          search box, label first, count in a pill. These used to sit up beside
          the page title with a geometric mark and a "(3)" suffix, so the two
          screens that list the same jobs asked you to look in two places for the
          same control.

          Counts still come from the unfiltered queue on purpose: the point of the
          number is to say what is behind the OTHER tabs before you press them. */}
      <Row
        role="group"
        aria-label={t.pullFilterAria}
        gap={2}
        align="stretch"
        wrap
        style={{ marginBottom: 14 }}
      >
        {[
          {
            id: "all",
            label: t.pullFilterAllShort,
            full: t.pullFilterAll,
            count: statusCounts.all,
          },
          {
            id: "approved",
            label: t.pullFilterApprovedShort,
            full: t.pullFilterApproved,
            count: statusCounts.approved,
          },
          {
            id: "active",
            label: t.pullFilterActiveShort,
            full: t.pullFilterActive,
            count: statusCounts.active,
          },
        ].map((f) => (
          <FilterPill
            key={f.id}
            label={f.label}
            count={f.count}
            active={statusFilt === f.id}
            onClick={() => setStatusFilt(f.id)}
            title={f.full}
          />
        ))}
      </Row>

      {/* The Build Jobs layout: a tiling grid of cards under creation-date
          headers, one grid for the whole list with the headers spanning every
          column. A day holding a single job would otherwise stretch that card the
          full width of the screen. */}
      <CardGrid minWidth={340} gap="var(--space-4)">
        {myJobs.length === 0 && (
          /* "All caught up" is only true when nothing is hidden. With a filter
             on and jobs behind it, that message sends someone hunting for a
             bug that is really a dropdown two feet above their cursor. */
          /* Three different empty states, because they need three different
             fixes: nothing to do, a filter hiding things, or a search that
             matched nothing. Telling someone "all caught up" while their own
             search term is hiding six jobs sends them hunting for a bug. */
          <EmptyState
            spanGrid
            message={
              openJobs.length === 0
                ? t.pullAllCaughtUp
                : srch
                  ? t.pullNoneMatchSearch.replace("{query}", srch)
                  : t.pullNoneMatchFilter
            }
            actions={
              openJobs.length > 0 && (
                <>
                  {srch && (
                    <Btn v="ghost" sz="sm" onClick={() => setSrch("")}>
                      <X size={13} aria-hidden="true" /> {t.pullClearSearch}
                    </Btn>
                  )}
                  <Btn
                    v="ghost"
                    sz="sm"
                    onClick={() => {
                      setStatusFilt("all");
                      setSrch("");
                    }}
                  >
                    {t.pullShowAllJobs} ({statusCounts.all})
                  </Btn>
                </>
              )
            }
          />
        )}
        {dayGroups.map(([day, dayJobs]) => (
          <Fragment key={day || "undated"}>
            <Row style={{ gridColumn: "1 / -1", marginTop: 4 }}>
              <Eyebrow
                as="h2"
                color={C.navy}
                style={{ margin: 0, fontSize: "var(--text-sm)", whiteSpace: "nowrap" }}
              >
                {day ? fd(day) : "No date recorded"}
              </Eyebrow>
              {day === todayLocal() && <Bdg color="amber">Today</Bdg>}
              <Text
                as="span"
                size="xs"
                weight="semibold"
                color={C.sub}
                style={{ whiteSpace: "nowrap" }}
              >
                {dayJobs.length} job{dayJobs.length === 1 ? "" : "s"}
              </Text>
              {/* Rule to the right edge, so the header reads as a divider across
                  the row and not as a stray line of text. */}
              <Divider style={{ flex: 1, margin: 0 }} />
            </Row>
            {dayJobs.map((job) => {
              if (!job) return null;
              const sup = users.find((u) => u.id === job.assignedto || u.id === job.assignedTo);
              const jobTrailerNames = jobTrailers
                .filter((jt) => jt.job_id === job.id)
                .map((jt) => vehs.find((v) => v.id === jt.trailer_id)?.name)
                .filter(Boolean);
              // Same treatment as the Build Jobs card: a dot, a colour and an
              // uppercase label, from the shared helper. jSC still drives the pill
              // badges inside the detail modal.
              const statusMeta = jobStatusMeta(job.status);
              const isNew =
                job.newforassigned && (job.assignedto === user.id || job.assignedTo === user.id);

              const currentItems = Array.isArray(job.items)
                ? job.items
                : Array.isArray(job.materials)
                  ? job.materials
                  : [];

              const totalCost = currentItems.reduce(
                (s, i) =>
                  s + (i ? ((i.pulled || 0) - (i.returned || 0)) * (i.priceAtPull || 0) : 0),
                0,
              );

              // The job that was just built in Build Jobs and handed over. Pulses until
              // touched — the point is to survive the trip between two screens, so it
              // cannot be a flash that ends on a timer the user might miss.
              const isHighlighted = highlight?.id && String(job.id) === String(highlight.id);

              return (
                <Card
                  key={job.id}
                  ref={isHighlighted ? highlightRef : null}
                  className={isHighlighted ? "mrr-card-hail" : undefined}
                  variant="raised"
                  pad={6}
                  hover
                  containsActions
                  onClick={isHighlighted ? () => onHighlightCleared?.() : undefined}
                  style={{
                    border: `2px solid ${isHighlighted ? C.gold : isNew ? C.tl : statusMeta.color}`,
                    // Column, so the action row can be pushed to the bottom edge
                    // and line up with its neighbours across a row of cards.
                    display: "flex",
                    flexDirection: "column",
                  }}
                >
                  <Row gap="7px" wrap style={{ marginBottom: 6 }}>
                    <Row
                      inline
                      as="span"
                      gap={1}
                      style={{
                        fontSize: "var(--text-xs)",
                        fontWeight: "var(--weight-extrabold)",
                        color: statusMeta.color,
                      }}
                    >
                      <StatusDot color={statusMeta.color} />
                      <Text as="span" style={{ textTransform: "uppercase" }}>
                        {statusMeta.label}
                      </Text>
                    </Row>
                    <Text as="span" size="sm" weight="semibold" color={C.sub}>
                      · {job.po || t.pullNoPoHash}
                    </Text>
                    {isHighlighted && (
                      <Bdg color="gold">
                        <Row inline as="span" gap={1}>
                          <Sparkles size={11} aria-hidden="true" />{" "}
                          {highlight.label || t.pullJustBuilt}
                        </Row>
                      </Bdg>
                    )}
                    {isNew && (
                      <Bdg color="teal">
                        <Row inline as="span" gap={1}>
                          <Bell size={11} aria-hidden="true" /> {t.pullNew}
                        </Row>
                      </Bdg>
                    )}
                  </Row>
                  {/* Clamped to one line: an address is worth reading in full, but
                      a job title that wraps just shoves every card in the row
                      taller. The full title heads the pull and return dialogs. */}
                  <Text
                    weight="extrabold"
                    color={C.navy}
                    truncate
                    style={{ fontSize: 15, marginBottom: 2 }}
                  >
                    {job.title || job.name}
                  </Text>
                  <Muted size="sm" style={{ marginBottom: 4 }}>
                    {job.addr || job.address}
                  </Muted>
                  {!isField && sup && (
                    <Row
                      gap={1}
                      style={{
                        fontSize: "var(--text-xs)",
                        color: C.blue,
                        fontWeight: "var(--weight-bold)",
                      }}
                    >
                      <User size={11} aria-hidden="true" /> {sup.name}
                    </Row>
                  )}
                  {jobTrailerNames.length > 0 && (
                    <Text size="xs" weight="bold" color={C.am} style={{ marginTop: 2 }}>
                      {t.pullBringTrailer} {jobTrailerNames.join(", ")}
                    </Text>
                  )}

                  {/* The material strip scrolls sideways inside the card. In a
                      340px column six chips no longer fit, which is what the
                      overflow was always there for. */}
                  <Divider style={{ margin: "10px 0 0", borderTopColor: C.lg }} />
                  <Row
                    gap={3}
                    align="stretch"
                    style={{ paddingTop: 10, overflowX: "auto", paddingBottom: 4 }}
                  >
                    {currentItems.slice(0, 6).map((item) => {
                      if (!item) return null;
                      return (
                        <Callout
                          key={item.iid || item.id}
                          tone={item.pulled > 0 ? "success" : "neutral"}
                          bordered={item.pulled > 0}
                          pad="5px 10px"
                          style={{ flexShrink: 0, borderRadius: 7, borderWidth: 1 }}
                        >
                          <Text
                            size="2xs"
                            weight="bold"
                            color={C.navy}
                            style={{ whiteSpace: "nowrap" }}
                          >
                            {item.iname || item.name}
                          </Text>
                          <Muted size="2xs">
                            {item.pulled > 0
                              ? `${(item.pulled || 0) - (item.returned || 0)} ${t.pullUsed}`
                              : `${item.planned || item.qty || 0} ${item.unit || ""} ${t.pullPlanned}`}
                          </Muted>
                        </Callout>
                      );
                    })}
                    {currentItems.length > 6 && (
                      <Callout
                        pad="5px 10px"
                        size="2xs"
                        color={C.sub}
                        style={{ flexShrink: 0, borderRadius: 7, alignSelf: "center" }}
                      >
                        +{currentItems.length - 6} {t.pullMore}
                      </Callout>
                    )}
                  </Row>

                  {/* Actions sat in a right-hand column beside the text, which in a
                      340px card left them a strip too narrow to hold "Pull
                      Materials". They now run along the bottom edge, pinned so
                      they line up across a row of cards of different heights. */}
                  <Row
                    gap={2}
                    justify="flex-end"
                    wrap
                    style={{ marginTop: "auto", paddingTop: 10, marginBottom: -2 }}
                  >
                    {perms.inv_pricing_view && job.status === "completed" && totalCost > 0 && (
                      <Text
                        as="span"
                        weight="black"
                        color={C.gr}
                        style={{ marginRight: "auto", fontSize: 15 }}
                      >
                        {t.pullTotal}: {fm(totalCost)}
                      </Text>
                    )}
                    <Btn v="ghost" sz="sm" onClick={() => openJob(job)}>
                      {t.pullDetails}
                    </Btn>
                    {perms.jobs_pull && job.status === "approved" && (
                      <Btn
                        v="teal"
                        sz="sm"
                        onClick={() => {
                          openJob(job);
                          const q = {};
                          currentItems.forEach((i) => {
                            if (i) q[i.iid] = i.planned || i.qty || 0;
                          });
                          setPullQtys(q);
                          setModal("pull");
                          setSel(job);
                        }}
                      >
                        <Truck size={13} aria-hidden="true" /> {t.pullPullMaterials}
                      </Btn>
                    )}
                    {/* The answer to "we got to the site and need more coil".
                        On the card, under jobs_pull, because the roles that hold
                        jobs_pull are the ones who find out — the existing Pull
                        Added Materials button sat behind jobs_build, which
                        neither `warehouse` nor `field` has. See supabase/52. */}
                    {canAddPull(job, perms) && (
                      <Btn
                        v="outline"
                        sz="sm"
                        onClick={() => {
                          setSel(job);
                          setModal("addPull");
                        }}
                      >
                        <Plus size={13} aria-hidden="true" /> {t.pullAddMatBtn}
                      </Btn>
                    )}
                    {/* The other direction: too much went out, or the wrong
                        thing did. Same card, same permission — the person who
                        mis-pulled is the person holding jobs_pull, and
                        supabase/51 says in as many words that gating this
                        anywhere else closes the only door to them. */}
                    {canCorrectPull(job, perms) && (
                      <Btn
                        v="outline"
                        sz="sm"
                        onClick={() => {
                          setSel(job);
                          setModal("correctPull");
                        }}
                      >
                        <Undo2 size={13} aria-hidden="true" /> {t.bjCorrectPull}
                      </Btn>
                    )}
                    {perms.jobs_complete && job.status === "active" && (
                      <Btn
                        v="gold"
                        sz="sm"
                        onClick={() => {
                          setSel(job);
                          const q = {};
                          currentItems.forEach((i) => {
                            if (i) q[i.iid] = 0;
                          });
                          setRetQtys(q);
                          setModal("return");
                        }}
                      >
                        {t.pullReturnComplete}
                      </Btn>
                    )}
                  </Row>
                </Card>
              );
            })}
          </Fragment>
        ))}
      </CardGrid>

      {modal === "pull" && sel && (
        <Modal
          footer={
            <>
              <Btn
                v="ghost"
                onClick={() => {
                  setModal(null);
                  setSel(null);
                  setPullQtys({});
                }}
                style={{ flex: 1, justifyContent: "center" }}
                disabled={pulling}
              >
                {t.cancel}
              </Btn>
              {/* Still wrapped, not passed by reference. confirmPull's argument is
                now an options object, so a stray click event would destructure to
                all-false and fail safe rather than skipping both confirmations —
                but relying on that is a trap for whoever edits it next. */}
              <Btn
                v="teal"
                sz="lg"
                onClick={() => confirmPull()}
                style={{ flex: 2, justifyContent: "center" }}
                disabled={pulling}
              >
                {pulling ? t.pullInProgress : t.pullConfirm}
              </Btn>
            </>
          }
          title={`${t.pullPullMaterials} — ${sel.title || sel.name}`}
          onClose={() => {
            if (!pulling) {
              setModal(null);
              setSel(null);
              setPullQtys({});
            }
          }}
          wide
        >
          <Callout
            tone="teal"
            bordered
            size="sm"
            weight="semibold"
            color={C.tl}
            style={{ marginBottom: 14 }}
          >
            {t.pullAdjustInfo}
          </Callout>
          <div className="sw-table-scroll">
            <Table pad="md" size="base" tableStyle={{ marginBottom: 14 }}>
              <thead>
                <tr>
                  {[t.colItem, t.colPlanned, t.colActualPull, t.colAvailable].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(Array.isArray(sel.items) ? sel.items : sel.materials || []).map((item) => {
                  if (!item) return null;
                  const avail = tot(inv.find((i) => i.id === item.iid) || { batches: [] });
                  const parsedActual = parseFloat(pullQtys[item.iid]);
                  const actual = Number.isNaN(parsedActual)
                    ? item.planned || item.qty || 0
                    : parsedActual;
                  const short = actual > avail;
                  return (
                    <tr key={item.iid} style={{ background: short ? C.rB : "transparent" }}>
                      <Text as="td" weight="bold" color={C.navy}>
                        {item.iname || item.name}
                      </Text>
                      <td>
                        {item.planned || item.qty || 0} {item.unit || ""}
                      </td>
                      <td>
                        <Inp
                          type="number"
                          value={pullQtys[item.iid] ?? (item.planned || item.qty || 0)}
                          min="0"
                          onChange={(e) =>
                            setPullQtys((p) => ({
                              ...p,
                              [item.iid]: Math.max(0, parseFloat(e.target.value) || 0),
                            }))
                          }
                          style={{ width: 80, padding: "4px 8px" }}
                          disabled={pulling}
                        />
                      </td>
                      <Text as="td" weight="bold" color={short ? C.rd : C.gr}>
                        {avail} {item.unit || ""}
                        {short && (
                          <AlertTriangle
                            size={11}
                            style={{ marginLeft: 4, verticalAlign: -1 }}
                            aria-hidden="true"
                          />
                        )}
                      </Text>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        </Modal>
      )}

      {/* ── Not what was approved ───────────────────────────────────────────
          The guard the shortfall check cannot provide. Pulling the right quantity
          of the WRONG item goes through every other check clean: the stock is
          there, FIFO succeeds, nothing goes negative. The only thing that knows
          something is off is the approved plan, and nothing was comparing against
          it until the quantities were already committed.

          Raised before the warehouse is even read, and like the shortfall dialog
          it confirms rather than blocks — the plan is a plan, and a crew that
          genuinely needs more cannot wait for an office revision. */}
      {planWarn && (
        <Modal
          title={t.pullPlanTitle}
          onClose={() => {
            if (!pulling) setPlanWarn(null);
          }}
        >
          <Callout tone="warn" bordered pad="12px 14px" style={{ marginBottom: 14 }}>
            <Row
              gap={2}
              style={{
                fontWeight: "var(--weight-bold)",
                color: C.gold,
                marginBottom: 4,
                fontSize: "var(--text-base)",
              }}
            >
              <AlertTriangle size={14} aria-hidden="true" /> {t.pullPlanHeading}
            </Row>
            <Text size="sm" color={C.navy} style={{ lineHeight: 1.45 }}>
              {t.pullPlanBody}
            </Text>
          </Callout>

          <div className="sw-table-scroll">
            <Table pad="md" size="base" tableStyle={{ marginBottom: 14 }}>
              <thead>
                <tr>
                  {[t.colItem, t.colPlanned, t.colActualPull, t.pullPlanColIssue].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {planWarn.map((r) => (
                  <tr key={r.iid}>
                    <Text as="td" weight="bold" color={C.navy}>
                      {r.name}
                    </Text>
                    <td>
                      {r.planned} {r.unit}
                    </td>
                    <td>
                      {r.actual} {r.unit}
                    </td>
                    <td>
                      <Bdg color={r.kind === "over" ? "amber" : "red"}>
                        {r.kind === "off_plan"
                          ? t.pullPlanOffPlan
                          : r.kind === "skipped"
                            ? t.pullPlanSkipped
                            : t.pullPlanOver}
                      </Bdg>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>

          <Muted style={{ marginBottom: 14, lineHeight: 1.45 }}>{t.pullPlanFootnote}</Muted>

          <Row gap={4} align="stretch">
            <Btn
              v="ghost"
              onClick={() => setPlanWarn(null)}
              disabled={pulling}
              style={{ flex: 1, justifyContent: "center" }}
            >
              {t.pullPlanCancel}
            </Btn>
            <Btn
              v="gold"
              onClick={() => confirmPull({ planAcked: true })}
              disabled={pulling}
              style={{ flex: 1, justifyContent: "center" }}
            >
              {pulling ? t.pullInProgress : t.pullPlanProceed}
            </Btn>
          </Row>
        </Modal>
      )}

      {/* ── Going negative ──────────────────────────────────────────────────
          Raised BEFORE anything is written, computed against live batches rather
          than this device's snapshot. The pull is still allowed: a crew standing
          on a roof cannot wait for a recount, and the warehouse number is wrong
          often enough that blocking would strand them. But it has to be chosen. */}
      {shortWarn && (
        <Modal
          title={t.pullShortTitle}
          onClose={() => {
            if (!pulling) setShortWarn(null);
          }}
        >
          <Callout tone="danger" bordered pad="12px 14px" style={{ marginBottom: 14 }}>
            <Row
              gap={2}
              style={{
                fontWeight: "var(--weight-bold)",
                color: C.rd,
                marginBottom: 4,
                fontSize: "var(--text-base)",
              }}
            >
              <AlertTriangle size={14} aria-hidden="true" /> {t.pullShortHeading}
            </Row>
            <Text size="sm" color={C.navy} style={{ lineHeight: 1.45 }}>
              {t.pullShortBody}
            </Text>
          </Callout>

          <div className="sw-table-scroll">
            <Table pad="md" size="base" tableStyle={{ marginBottom: 14 }}>
              <thead>
                <tr>
                  {[t.colItem, t.colOnHand, t.colActualPull, t.colShortBy].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shortWarn.map((r) => (
                  <tr key={r.iid}>
                    <Text as="td" weight="bold" color={C.navy}>
                      {r.name}
                    </Text>
                    <td>
                      {r.available} {r.unit}
                    </td>
                    <td>
                      {r.requested} {r.unit}
                    </td>
                    <Text as="td" weight="black" color={C.rd}>
                      −{r.short} {r.unit}
                    </Text>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>

          <Muted style={{ marginBottom: 14, lineHeight: 1.45 }}>{t.pullShortFootnote}</Muted>

          <Row gap={4} align="stretch">
            <Btn
              v="ghost"
              onClick={() => setShortWarn(null)}
              disabled={pulling}
              style={{ flex: 1, justifyContent: "center" }}
            >
              {t.pullShortCancel}
            </Btn>
            {/* planAcked carries forward: the plan dialog was already passed to
                get here, and dropping it would re-raise it behind this one. */}
            <Btn
              v="gold"
              onClick={() => confirmPull({ planAcked: true, shortAcked: true })}
              disabled={pulling}
              style={{ flex: 1, justifyContent: "center" }}
            >
              {pulling ? t.pullInProgress : t.pullShortProceed}
            </Btn>
          </Row>
        </Modal>
      )}

      {modal === "return" && sel && (
        <Modal
          footer={
            <>
              <Btn
                v="ghost"
                onClick={() => {
                  setModal(null);
                  setRetQtys({});
                }}
                style={{ flex: 1, justifyContent: "center" }}
                disabled={returning}
              >
                {t.cancel}
              </Btn>
              <Btn
                v="green"
                sz="lg"
                onClick={confirmReturn}
                style={{ flex: 2, justifyContent: "center" }}
                disabled={returning}
              >
                {returning ? t.pullCompiling : t.pullCompleteJob}
              </Btn>
            </>
          }
          title={`${t.pullReturnUnused} — ${sel.title || sel.name}`}
          onClose={() => {
            if (!returning) {
              setModal(null);
              setRetQtys({});
            }
          }}
          wide
        >
          <Callout
            tone="warn"
            bordered
            size="sm"
            weight="semibold"
            color={C.am}
            style={{ marginBottom: 14 }}
          >
            {t.pullReturnInfo}
          </Callout>
          <div className="sw-table-scroll">
            <Table pad="md" size="base" tableStyle={{ marginBottom: 14 }}>
              <thead>
                <tr>
                  {[t.colItem, t.colPulled, t.colReturning, t.colWillUse].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(Array.isArray(sel.items) ? sel.items : sel.materials || [])
                  .filter((i) => i && (i.pulled || 0) > 0)
                  .map((item) => {
                    const ret = Math.min(parseFloat(retQtys[item.iid]) || 0, item.pulled || 0);
                    const used = (item.pulled || 0) - ret;
                    return (
                      <tr key={item.iid}>
                        <Text as="td" weight="bold" color={C.navy}>
                          {item.iname || item.name}
                        </Text>
                        <td>
                          {item.pulled} {item.unit || ""}
                        </td>
                        <td>
                          <Inp
                            type="number"
                            value={retQtys[item.iid] ?? 0}
                            min="0"
                            max={item.pulled}
                            onChange={(e) =>
                              setRetQtys((p) => ({
                                ...p,
                                [item.iid]: Math.min(
                                  item.pulled,
                                  Math.max(0, parseFloat(e.target.value) || 0),
                                ),
                              }))
                            }
                            style={{ width: 80, padding: "4px 8px" }}
                            disabled={returning}
                          />
                        </td>
                        <Text as="td" weight="extrabold" color={used > 0 ? C.navy : C.sub}>
                          {used} {item.unit || ""}
                        </Text>
                      </tr>
                    );
                  })}
              </tbody>
              {perms.inv_pricing_view && (
                <tfoot>
                  <tr style={{ borderTop: `2px solid ${C.navy}` }}>
                    <Text colSpan={3} as="td" weight="bold" color={C.navy}>
                      {t.pullEstCost}
                    </Text>
                    <Text as="td" weight="black" color={C.gr} style={{ fontSize: 15 }}>
                      {fm(
                        (Array.isArray(sel.items) ? sel.items : sel.materials || [])
                          .filter((i) => i && (i.pulled || 0) > 0)
                          .reduce((s, i) => {
                            const ret = Math.min(parseFloat(retQtys[i.iid]) || 0, i.pulled || 0);
                            return s + ((i.pulled || 0) - ret) * (i.priceAtPull || 0);
                          }, 0),
                      )}
                    </Text>
                  </tr>
                </tfoot>
              )}
            </Table>
          </div>
        </Modal>
      )}

      {/* ── MODAL: THE JOB NEEDS MORE MATERIAL THAN IT WAS PLANNED FOR ──────
          Hands control back to the detail drawer rather than closing outright,
          so the person who just added a line lands on the materials list with it
          on it. The job does not change status or queue, so there is no hand-off
          card to raise either. */}
      {modal === "addPull" && sel && canAddPull(sel, perms) && (
        <AddPullMaterialsModal
          job={sel}
          inv={inv}
          users={users}
          activeUser={user}
          t={t}
          onSaved={(updatedJob, changedBatches) => {
            setJobs((p) => p.map((j) => (j.id === updatedJob.id ? updatedJob : j)));
            setSel(updatedJob);
            setInv((p) =>
              p.map((i) => (changedBatches[i.id] ? { ...i, batches: changedBatches[i.id] } : i)),
            );
            setModal(null);
          }}
          onClose={() => setModal(null)}
        />
      )}

      {/* ── MODAL: THAT PULL WAS WRONG ── supabase/51. ── */}
      {modal === "correctPull" && sel && canCorrectPull(sel, perms) && (
        <CorrectPullModal
          job={sel}
          activeUser={user}
          t={t}
          onSaved={(updatedJob, freshInv) => {
            setJobs((p) => p.map((j) => (j.id === updatedJob.id ? updatedJob : j)));
            setSel(updatedJob);
            if (freshInv) {
              setInv((p) => p.map((i) => (freshInv[i.id] ? { ...i, batches: freshInv[i.id] } : i)));
            }
            setModal(null);
          }}
          onClose={() => setModal(null)}
        />
      )}

      {modal === "edit" && sel && perms.jobs_edit_pull && (
        <Modal
          title={`${t.pullEditJob} — ${sel.po}`}
          onClose={() => {
            if (!savingEdit) setModal(null);
          }}
          wide
        >
          <Fld label={t.pullJobPO}>
            <Inp
              value={editForm.po || ""}
              onChange={(e) => setEditForm({ ...editForm, po: e.target.value })}
              disabled={savingEdit}
            />
          </Fld>
          <Fld label={t.pullJobName}>
            <Inp
              value={editForm.name || ""}
              onChange={(e) => setEditForm({ ...editForm, name: e.target.value })}
              disabled={savingEdit}
            />
          </Fld>
          <Fld label={t.pullAddress}>
            <Inp
              value={editForm.addr || ""}
              onChange={(e) => setEditForm({ ...editForm, addr: e.target.value })}
              disabled={savingEdit}
            />
          </Fld>
          <Fld label={t.pullSchedDate}>
            <Inp
              type="date"
              aria-label={t.pullSchedDate}
              value={editForm.scheduledDate || ""}
              onChange={(e) => setEditForm({ ...editForm, scheduledDate: e.target.value })}
              disabled={savingEdit}
            />
          </Fld>
          <Fld label={t.pullAssignedSup}>
            <Sel
              value={editForm.assignedto || ""}
              onChange={(e) => setEditForm({ ...editForm, assignedto: e.target.value })}
              disabled={savingEdit}
            >
              <option value="">{t.pullUnassigned}</option>
              {fieldUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Sel>
          </Fld>
          <Fld label={t.pullNotes}>
            <TA
              value={editForm.notes || ""}
              onChange={(e) => setEditForm({ ...editForm, notes: e.target.value })}
              disabled={savingEdit}
            />
          </Fld>

          {vehs.some((v) => v.type === "trailer") && (
            <Fld label={t.pullTrailersNeeded} hint={t.pullTrailerHint}>
              <Row gap={2} align="stretch" wrap>
                {vehs
                  .filter((v) => v.type === "trailer")
                  .map((v) => {
                    const checked = jobTrailers.some(
                      (jt) => jt.job_id === sel.id && jt.trailer_id === v.id,
                    );
                    return (
                      <CheckChip
                        key={v.id}
                        checked={checked}
                        onChange={() => toggleJobTrailer(sel.id, v.id)}
                        disabled={savingEdit}
                      >
                        {v.name}
                      </CheckChip>
                    );
                  })}
              </Row>
            </Fld>
          )}

          <Text
            as="h4"
            size="sm"
            color={C.navy}
            style={{ margin: "16px 0 8px", textTransform: "uppercase" }}
          >
            {t.pullMaterialsChecklist}
          </Text>

          <Stack gap={2} style={{ marginBottom: 10 }}>
            {editItems.length === 0 ? (
              <Muted as="p" size="sm" style={{ margin: 0 }}>
                {t.pullNoMaterials}
              </Muted>
            ) : (
              editItems.map((item) => (
                <Row
                  key={item.iid}
                  style={{ background: C.lg, borderRadius: 7, padding: "7px 10px" }}
                >
                  <Stack gap={0} style={{ flex: 1, minWidth: 0 }}>
                    <Text size="sm" weight="bold" color={C.navy}>
                      {item.iname}
                    </Text>
                    {item.pulled > 0 && (
                      <Row gap={1} style={{ fontSize: "var(--text-2xs)", color: C.am }}>
                        <AlertTriangle size={10} aria-hidden="true" /> {item.pulled} {item.unit}{" "}
                        {t.pullAlreadyPulled}
                      </Row>
                    )}
                  </Stack>
                  <Inp
                    type="number"
                    min="0"
                    value={item.planned}
                    onChange={(e) => updateEditItemQty(item.iid, e.target.value)}
                    style={{ width: 70, padding: "4px 8px" }}
                    disabled={savingEdit}
                  />
                  <Muted as="span" style={{ width: 50 }}>
                    {item.unit}
                  </Muted>
                  <TextBtn
                    onClick={() => removeEditItem(item)}
                    disabled={savingEdit}
                    color={C.rd}
                    weight="normal"
                    size="lg"
                    style={{ lineHeight: 1, padding: "1px 6px" }}
                  >
                    ×
                  </TextBtn>
                </Row>
              ))
            )}
          </Stack>

          <Fld label={t.pullAddMaterial}>
            <Inp
              value={editItemSearch}
              onChange={(e) => setEditItemSearch(e.target.value)}
              placeholder={t.pullSearchInv}
              disabled={savingEdit}
            />
          </Fld>
          {editItemSearch.trim() && (
            <Card
              variant="flat"
              pad="none"
              style={{
                borderWidth: 1.5,
                borderRadius: "var(--radius-md)",
                maxHeight: 160,
                overflowY: "auto",
                marginBottom: 14,
              }}
            >
              {editFiltInv.length === 0 ? (
                <Muted size="sm" style={{ padding: 10, textAlign: "center" }}>
                  {t.pullNoMatchingInv}
                </Muted>
              ) : (
                editFiltInv.map((item) => (
                  <Row
                    key={item.id}
                    gap={0}
                    justify="space-between"
                    style={{ padding: "8px 10px", borderBottom: `1px solid ${C.lg}` }}
                  >
                    <Text as="span" size="sm" weight="bold" color={C.navy}>
                      {item.name}
                    </Text>
                    <Btn
                      v="primary"
                      sz="sm"
                      onClick={() => {
                        addEditItem(item);
                        setEditItemSearch("");
                      }}
                    >
                      {t.pullAdd}
                    </Btn>
                  </Row>
                ))
              )}
            </Card>
          )}

          <Row gap={4} align="stretch">
            <Btn
              v="ghost"
              onClick={() => setModal(null)}
              disabled={savingEdit}
              style={{ flex: 1, justifyContent: "center" }}
            >
              {t.cancel}
            </Btn>
            <Btn
              v="primary"
              onClick={saveJobEdit}
              disabled={savingEdit}
              style={{ flex: 1, justifyContent: "center" }}
            >
              {savingEdit ? t.pullSaving : t.pullSaveChanges}
            </Btn>
          </Row>
        </Modal>
      )}

      {modal === null && sel && (
        <Modal
          title={`${sel.po || "No PO"} — ${sel.title || sel.name}`}
          onClose={() => setSel(null)}
          wide
        >
          {(perms.jobs_edit_pull || canAddPull(sel, perms) || canCorrectPull(sel, perms)) && (
            <Row gap={2} align="stretch" justify="flex-end" wrap style={{ marginBottom: 8 }}>
              {/* Offered here as well as on the card: this drawer is where
                  somebody who opened the job to check what it has will notice
                  the line is missing. */}
              {canAddPull(sel, perms) && (
                <Btn v="outline" sz="sm" onClick={() => setModal("addPull")}>
                  <Plus size={13} aria-hidden="true" /> {t.pullAddMatBtn}
                </Btn>
              )}
              {/* And this drawer is where they will notice a line reads 20 when
                  6 went on the roof — the quantities are on screen right here. */}
              {canCorrectPull(sel, perms) && (
                <Btn v="outline" sz="sm" onClick={() => setModal("correctPull")}>
                  <Undo2 size={13} aria-hidden="true" /> {t.bjCorrectPull}
                </Btn>
              )}
              {perms.jobs_edit_pull && (
                <Btn v="outline" sz="sm" onClick={() => startEditJob(sel)}>
                  <Pencil size={13} aria-hidden="true" /> {t.pullEditJob}
                </Btn>
              )}
            </Row>
          )}
          <Divider style={{ margin: "18px 0 14px", borderTopColor: C.lg }} />
          <Text
            as="h3"
            size="base"
            weight="extrabold"
            color={C.navy}
            style={{ margin: "0 0 12px 0" }}
          >
            {t.pullVisualMedia}
          </Text>
          <Row gap={6} align="stretch" wrap>
            <Stack gap={0} style={{ flex: 1, minWidth: 200 }}>
              <Text size="xs" weight="bold" color={C.sub} style={{ marginBottom: 4 }}>
                {t.pullBeforePhoto}
              </Text>
              <PhotoUpload
                current={currentJobPhotos.before}
                onUpload={(base64) => handleStagePhoto("before", base64)}
              />
            </Stack>
            <Stack gap={0} style={{ flex: 1, minWidth: 200 }}>
              <Text size="xs" weight="bold" color={C.sub} style={{ marginBottom: 4 }}>
                {t.pullAfterPhoto}
              </Text>
              <PhotoUpload
                current={currentJobPhotos.after}
                onUpload={(base64) => handleStagePhoto("after", base64)}
              />
            </Stack>
          </Row>

          <CardGrid minWidth={130} gap="var(--space-3)" style={{ marginBottom: 14, marginTop: 14 }}>
            {[
              // Not itself a list item — a value in a [label, value] tuple, rendered
              // inside the keyed <div> below.
              [
                t.status,
                // eslint-disable-next-line react/jsx-key
                <Bdg color={(jSC[sel.status] || { c: "gray" }).c}>
                  {(jSC[sel.status] || { l: sel.status }).l}
                </Bdg>,
              ],
              ["PO", sel.po || "—"],
              [
                t.pullAssignedTo,
                users.find((u) => u.id === sel.assignedto || u.id === sel.assignedTo)?.name || "—",
              ],
              [
                t.pullTrailer,
                jobTrailers
                  .filter((jt) => jt.job_id === sel.id)
                  .map((jt) => vehs.find((v) => v.id === jt.trailer_id)?.name)
                  .filter(Boolean)
                  .join(", ") || t.pullNoneNeeded,
              ],
              [t.pullApproved, fd(sel.approved)],
              [t.completed, fd(sel.completed || sel.completedAt)],
            ].map(([k, v]) => (
              <Callout key={k} pad={4}>
                <Text size="2xs" weight="bold" color={C.sub} style={{ textTransform: "uppercase" }}>
                  {k}
                </Text>
                <Text size="sm" weight="bold" color={C.navy} style={{ marginTop: 2 }}>
                  {v}
                </Text>
              </Callout>
            ))}
          </CardGrid>
          <div className="sw-table-scroll">
            <Table pad="md">
              <thead>
                <tr>
                  {[
                    t.colItem,
                    t.colPlanned,
                    t.colPulled,
                    t.colReturned,
                    t.colUsed,
                    ...(perms.inv_pricing_view ? [t.colCost] : []),
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(Array.isArray(sel.items) ? sel.items : sel.materials || []).map((item) => {
                  if (!item) return null;
                  const pQty = item.pulled || 0;
                  const rQty = item.returned || 0;
                  return (
                    <tr key={item.iid || item.id}>
                      <Text as="td" weight="bold" color={C.navy}>
                        {item.iname || item.name}
                      </Text>
                      <td>{item.planned || item.qty || 0}</td>
                      <Text as="td" color={pQty > 0 ? C.gr : C.sub}>
                        {pQty}
                      </Text>
                      <Text as="td" color={rQty > 0 ? C.am : C.sub}>
                        {rQty}
                      </Text>
                      <Text as="td" weight="bold">
                        {pQty - rQty}
                      </Text>
                      {perms.inv_pricing_view && (
                        <Text as="td" weight="bold" color={C.blue}>
                          {item.pullCost > 0 ? fm((pQty - rQty) * (item.priceAtPull || 0)) : "—"}
                        </Text>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </div>
        </Modal>
      )}

      {/* ── Pipeline hand-off ──
          Two destinations from this screen. A pull keeps the job here but moves it
          from Approved to Active; completing sends it to Build Jobs for close-out.
          The Build Jobs button only renders for someone who can actually open that
          screen — a site supervisor completes jobs but has neither jobs_build nor
          jobs_close, and pointing them at a tab they cannot reach is worse than
          telling them plainly that the office has it now. */}
      {handoff &&
        (() => {
          const pulled = handoff.kind === "pulled";
          const canFollow = pulled || perms.jobs_build || perms.jobs_close;
          return (
            <JobHandoff
              job={handoff.job}
              title={pulled ? t.pullHandoffPulledTitle : t.pullHandoffCompletedTitle}
              message={
                pulled
                  ? t.pullHandoffPulledMsg
                  : canFollow
                    ? t.pullHandoffCompletedMsg
                    : t.pullHandoffCompletedMsgField
              }
              actionLabel={
                canFollow ? (pulled ? t.pullHandoffSeeActive : t.pullHandoffSeeInBuild) : null
              }
              onGo={
                canFollow
                  ? () => {
                      const j = handoff.job;
                      setHandoff(null);
                      onShowJobIn?.(
                        pulled ? "pull" : "buildjobs",
                        j.id,
                        pulled ? t.pullJustPulled : t.pullJustCompleted,
                      );
                    }
                  : null
              }
              onClose={() => setHandoff(null)}
              closeLabel={t.bjBuildAnother}
            />
          );
        })()}
    </div>
  );
}
