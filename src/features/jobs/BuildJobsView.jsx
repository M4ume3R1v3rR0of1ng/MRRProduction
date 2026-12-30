// src/features/jobs/BuildJobsView.jsx
import { useState, useMemo, useEffect, useRef, Fragment } from "react";
import {
  HardHat,
  ClipboardList,
  Calendar,
  Sparkles,
  Package,
  User,
  AlertTriangle,
  FileText,
  Lock,
  Trash2,
  Pencil,
  CheckCircle2,
  Truck,
  Loader2,
  Save,
  Search,
  LayoutTemplate,
  Plus,
  Undo2,
} from "lucide-react";
import {
  C,
  uid,
  fd,
  fm,
  tot,
  mkJI,
  newestPrice,
  todayLocal,
  groupJobsByDay,
  jobStatusMeta,
} from "@/shared/utils/helpers";
import JobHandoff from "./JobHandoff";
import SearchBar from "@/shared/components/SearchBar";
import { translations } from "@/shared/utils/translations";
import { useStickySort } from "@/shared/hooks/useStickySort";
import {
  Btn,
  Bdg,
  Fld,
  Inp,
  Sel,
  TA,
  Modal,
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
  Segmented,
  Eyebrow,
  Divider,
  Card,
  Meter,
  CheckChip,
  PickRow,
  TextBtn,
} from "@/shared/components/UIPrimitives";
import { sendEmail, escapeHtml as esc } from "@/shared/utils/email";
import { notifyJobMove } from "./jobNotifications";
import { channelsFor } from "@/shared/utils/automations";
import { deliverAutomation } from "@/shared/utils/pushNotice";
import { tellFollowers } from "@/shared/utils/platformFollowers";
import { wantsNotification } from "@/shared/utils/notificationCatalog";
import { supabase, getAccessToken, updateRowStrict } from "@/shared/utils/supabase";
import { useNotify } from "@/shared/context/NotificationContext";
import CrewCalendar from "./CrewCalendar";
import { generatePDF } from "./pdfGenerator";
import {
  syncJobReportToAccuLynx,
  syncStatusOf,
  reportUploadedAtOf,
  costOnly,
  checkAccuLynxJobRef,
  accuLynxOutOfDate,
  correctAmountOf,
  postedAmountOf,
} from "./accuLynxSync";
import { reportAccuLynxCorrection, markAccuLynxUpdated } from "./accuLynxCorrection";
import { money } from "./accuLynxPayload";
import { logAction } from "@/shared/utils/logger";

import { fetchJobTemplates, resolveDefaultTemplates } from "./jobTemplates";
import EditJobModal from "./EditJobModal";
import CorrectReturnModal from "./CorrectReturnModal";
import AddPullMaterialsModal from "./AddPullMaterialsModal";
import { canAddPull } from "./addPullMaterials";
import CorrectPullModal from "./CorrectPullModal";
import { canCorrectPull } from "./correctPull";

// The values of the <option> list in this view's sort dropdown, in the same
// order. useStickySort checks a remembered choice against this before trusting
// it, so a sort that is renamed or removed later degrades to the default rather
// than leaving the control blank. Keep it in step with the JSX.
const SORTS = ["oldest", "newest", "name_az", "name_za", "po", "status"];

export default function BuildJobs({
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
  curUser,
  perms,
  jSC,
  acculynxConfig,
  lang = "en",
  openItemId,
  onOpenItemHandled,
  activeLogo,
  highlight,
  onHighlightCleared,
  onShowJobIn,
}) {
  const { showToast, confirm } = useNotify();
  const t = translations[lang] || translations.en;
  const activeUser = user || curUser || { id: "system", email: "unknown@mrr.com" };
  const [subView, setSubView] = useState("list");
  // Bookkeeper-only users (jobs_close without jobs_build) land straight on the
  // completed/awaiting-close queue instead of the full pipeline.
  const [filt, setFilt] = useState(!perms.jobs_build && perms.jobs_close ? "completed" : "all");
  const [modal, setModal] = useState(null);
  const [sel, setSel] = useState(null);
  const [wStep, setWStep] = useState(1);
  const [wPO, setWPO] = useState({
    po: "",
    name: "",
    addr: "",
    notes: "",
    scheduledDate: "",
    contractValue: "",
    acculynxJobId: null, // Tracked target unique reference
  });
  const [wItems, setWItems] = useState([]);
  const [wAssign, setWAssign] = useState("");
  const [wTrailers, setWTrailers] = useState([]);
  const [iSrch, setISrch] = useState("");
  const [axQ, setAxQ] = useState("");
  const [axR, setAxR] = useState([]);
  const [axL, setAxL] = useState(false);
  const [apAssign, setApAssign] = useState("");
  const [srch, setSrch] = useState("");
  // Oldest first: the pipeline reads in the order the jobs were created, so the
  // work that has been waiting longest is at the top rather than buried at the
  // bottom of sixty cards. The dropdown still offers newest-first.
  const [sortBy, setSortBy] = useStickySort("jobs", SORTS, "oldest");

  const [saving, setSaving] = useState(false);
  const [approving, setApproving] = useState(false);
  // Close now uploads before it archives, so it is slow enough to double-press.
  const [closing, setClosing] = useState(false);
  // The pipeline hand-off card: { job, kind }. See ./JobHandoff.
  const [handoff, setHandoff] = useState(null);
  // The handed-over card, so the effect above can scroll to it.
  const highlightRef = useRef(null);

  // ── EDIT JOB STATE ──────────────────────────────────────────────────────
  const fieldUsers = users.filter(
    (u) => (u.role === "field" || u.role === "Site Supervisor") && u.active,
  );

  // Arriving from a hand-off elsewhere in the pipeline: a job completed in Pull
  // Inventory, or one just closed here. Widen the filter if the current one hides
  // it, then scroll it into view — being sent to a screen that does not contain
  // the job you were sent to see is worse than not navigating at all.
  useEffect(() => {
    if (!highlight?.id) return;
    const target = jobs.find((j) => String(j.id) === String(highlight.id));
    // Only move the filter when the current one would hide the job, and prefer the
    // job's own status over widening to "all" — the hand-off card just named the
    // destination ("under Closed"), so land on exactly that.
    if (target && filt !== "all" && target.status !== filt) {
      setFilt(["draft", "completed", "closed"].includes(target.status) ? target.status : "all");
    }
    const id = setTimeout(() => {
      highlightRef.current?.scrollIntoView({ behavior: "smooth", block: "center" });
    }, 80);
    return () => clearTimeout(id);
  }, [highlight?.id, jobs, filt]);

  // Deep-link from OmniSearch: open the matching job card on arrival
  useEffect(() => {
    if (!openItemId) return;
    const target = jobs.find((j) => String(j.id) === String(openItemId));
    if (target) {
      setSubView("list");
      setSel(target);
      setModal("detail");
    }
    onOpenItemHandled?.();
  }, [openItemId]);

  const counts = {
    all: jobs.length,
    draft: 0,
    approved: 0,
    active: 0,
    completed: 0,
    closed: 0,
  };
  jobs.forEach((j) => {
    if (counts[j.status] !== undefined) counts[j.status]++;
  });

  const shown = useMemo(() => {
    const q = srch.toLowerCase().trim();
    const sorters = {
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
    return jobs
      .filter(
        (j) =>
          (filt === "all" || j.status === filt) &&
          (q === "" ||
            (j.po || "").toLowerCase().includes(q) ||
            (j.title || j.name || "").toLowerCase().includes(q) ||
            (j.addr || "").toLowerCase().includes(q)),
      )
      .sort(sorters[sortBy] || sorters.oldest);
  }, [jobs, filt, srch, sortBy]);

  // The list always renders in date bands. The sort dropdown then decides the
  // order WITHIN each day — pick "PO" and every day's jobs run in PO order, with
  // the days themselves still in sequence. Sorting used to switch the headers off
  // entirely, which made "sort by PO" and "sort by date" two different screens.
  // `shown` arrives already sorted and groupJobsByDay keeps that order inside each
  // band, so the dropdown becomes the within-day sort at no extra cost. The bands
  // themselves stay chronological whatever it is doing inside them, because a date
  // band out of date order is not a date band.
  const dayGroups = useMemo(
    () => groupJobsByDay(shown, { newestFirst: sortBy === "newest" }),
    [shown, sortBy],
  );

  const resetWiz = () => {
    setWStep(1);
    setWPO({
      po: "",
      name: "",
      addr: "",
      notes: "",
      scheduledDate: "",
      contractValue: "",
      acculynxJobId: null,
    });
    setWItems([]);
    setWAssign("");
    setWTrailers([]);
    setISrch("");
    setAxQ("");
    setAxR([]);
  };

  const searchAX = async () => {
    if (!axQ.trim()) return;
    if (!acculynxConfig || !acculynxConfig.enabled || !acculynxConfig.proxyUrl) {
      showToast(t.bjAxDisabled, "warning");
      return;
    }
    setAxL(true);
    try {
      const accessToken = await getAccessToken();
      // Without this the proxy answers 401 "Not authenticated", which reads as an
      // AccuLynx credential problem and sends people to re-enter their API key.
      if (!accessToken) throw new Error(t.bjSessionExpired);
      const response = await fetch(acculynxConfig.proxyUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "search", query: axQ.trim(), accessToken }),
      });
      // The proxy always says WHY in the body — an inactive membership, a lapsed
      // subscription, no AccuLynx key for this company. Throwing on the status code
      // alone discarded that and left a bare "403" on screen with nothing to act on.
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.ok)
        throw new Error(data.error || `Server returned HTTP Error Status: ${response.status}`);
      const results = Array.isArray(data.jobs) ? data.jobs : [];
      setAxR(results);
      if (results.length === 0) {
        const debugHint = data._debug
          ? ` (API keys: ${data._debug.map((d) => d.keys.join(",")).join(" | ")})`
          : "";
        showToast(`${t.bjAxNoResults.replace("{query}", axQ.trim())}${debugHint}`, "warning");
        if (data._debug) console.warn("AccuLynx search debug:", data._debug);
      } else {
        showToast(
          results.length === 1
            ? t.bjAxFoundOne
            : t.bjAxFoundMany.replace("{count}", results.length),
          "success",
        );
      }
    } catch (err) {
      console.error("AccuLynx Live Proxy Query Failure:", err);
      showToast(`${t.bjAxFetchFail} ${err.message}`, "error");
      setAxR([]);
    } finally {
      setAxL(false);
    }
  };

  // AccuLynx estimate import was removed here on 2026-08-06.
  //
  // fetchJobEstimateChecklist ran on every job selection, stored the result in
  // state nothing ever read, and rendered nothing. It was also looking in the
  // wrong place: it read estimateItems off the job resource, but the proxy's
  // getJob calls GET /jobs/{id}, and AccuLynx v2 keeps estimate lines on a
  // separate resource — so the array was almost certainly always empty.
  //
  // Reviving it is not a rendering job. It needs a new proxy action for the
  // estimates endpoint, and then the actual work: mapping AccuLynx line items
  // ("GAF Timberline HDZ, 32 SQ") onto catalog items and units (rolls, boxes,
  // tubes). There is no shared SKU and the units do not correspond, so that is a
  // mapping table someone has to own and keep current.
  //
  // ./jobTemplates.js already solves "stop retyping the material list" by
  // keyword-matching named packages onto live inventory. Prefer improving that
  // unless per-roof quantities are worth the mapping burden.

  const addWItem = (item) => {
    if (wItems.find((i) => i.iid === item.id)) return;
    setWItems((p) => [
      ...p,
      {
        iid: item.id,
        iname: item.name,
        icat: item.cat,
        unit: item.unit,
        qty: 1,
        avail: tot(item),
      },
    ]);
  };

  // Job material templates: saved ones from the DB (managed in Inventory →
  // Templates), falling back to the built-in starter packages.
  const [savedTemplates, setSavedTemplates] = useState(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const saved = await fetchJobTemplates(company?.id);
        if (!cancelled && saved) setSavedTemplates(saved);
      } catch (err) {
        console.error("Failed to load job templates:", err);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [company?.id]);
  const jobTemplates = savedTemplates || resolveDefaultTemplates(inv);

  // Apply a material template: resolve each entry against live inventory and
  // add everything not already on the job list in one shot.
  const applyTemplate = (tpl) => {
    const missing = [];
    const additions = [];
    // `entry`, not `t` — `t` is the translation dictionary in this component and
    // shadowing it here would silently break any t.key added inside this loop.
    (tpl.items || []).forEach((entry) => {
      const item = inv.find((i) => i && i.id === entry.iid);
      if (!item) {
        missing.push(entry.iname);
        return;
      }
      if (wItems.find((x) => x.iid === item.id) || additions.find((x) => x.iid === item.id)) return;
      additions.push({
        iid: item.id,
        iname: item.name,
        icat: item.cat,
        unit: item.unit,
        qty: Math.max(1, parseInt(entry.qty) || 1),
        avail: tot(item),
      });
    });

    if (additions.length > 0) setWItems((p) => [...p, ...additions]);

    if (missing.length > 0) {
      showToast(
        `"${tpl.name}" applied — ${additions.length} item${additions.length === 1 ? "" : "s"} added. Not found in inventory: ${missing.join(", ")}. Add those manually.`,
        "warning",
      );
    } else if (additions.length === 0) {
      showToast(t.bjTemplateAllPresent.replace("{name}", tpl.name), "info");
    } else {
      showToast(
        `"${tpl.name}" template applied — ${additions.length} item${additions.length === 1 ? "" : "s"} added. Adjust quantities in the Job List.`,
        "success",
      );
    }
  };

  const saveJob = async (asDraft) => {
    if (!wPO.po || !wPO.name || wItems.length === 0) {
      showToast(t.bjCompleteSteps, "warning");
      return;
    }
    if (!wPO.notes || !wPO.notes.trim()) {
      showToast(t.bjNotesRequired, "warning");
      return;
    }

    // ── Is this PO one AccuLynx will recognise? ───────────────────────────────
    //
    // Here is where the PO is decided, and here is the only cheap moment to get it
    // right. An unlinked job resolves by an EXACT jobNumber match when its cost and
    // report are sent, so a number typed with a prefix or a digit out of place can
    // never sync — and nothing finds that out until a crew has finished the job,
    // days later, by which time the PO is on a pull sheet and a dozen line items.
    //
    // Skipped entirely when Find Job linked the job: it carries the AccuLynx id, so
    // there is nothing to look up. Asks rather than refuses, because a company may
    // legitimately build a job before it exists in AccuLynx — and `known: false`
    // (the check itself failed) is never treated as a bad PO.
    if (!wPO.acculynxJobId && acculynxConfig?.enabled && acculynxConfig?.proxyUrl) {
      const ref = await checkAccuLynxJobRef({
        job: { po: wPO.po, acculynx_job_id: null },
        config: acculynxConfig,
      });
      if (ref.known && ref.matched === false) {
        const nearby = (ref.nearby || []).map((n) => `${n.jobNumber} — ${n.name}`).join(", ");
        const go = await confirm({
          title: t.bjPoUnmatchedTitle,
          message: t.bjPoUnmatchedAsk,
          detail: nearby
            ? t.bjPoUnmatchedNearby.replace("{list}", nearby)
            : ref.reason || undefined,
          confirmLabel: t.bjPoSaveAnyway,
          cancelLabel: t.bjPoFixIt,
          tone: "danger",
        });
        if (!go) return;
      }
    }

    setSaving(true);
    const now = new Date().toISOString();
    const targetJobId = uid();
    const job = {
      id: targetJobId,
      po: wPO.po,
      title: wPO.name,
      addr: wPO.addr,
      notes: wPO.notes,
      scheduledDate: wPO.scheduledDate || todayLocal(),
      status: asDraft ? "draft" : "approved",
      assignedto: wAssign,
      created: now,
      approved: asDraft ? "" : now,
      completed: "",
      newforassigned: !asDraft && !!wAssign,
      syncStatus: null,
      syncedAt: "",
      syncPayload: null,
      syncNote: "",
      materials: wItems.map((i) => mkJI(i.iid, i.iname, i.icat, i.unit, i.qty)),
      acculynx_job_id: wPO.acculynxJobId || null,
      // null, not 0, when left blank. See features/reports/jobCosting: 0 would report the job
      // as a total loss instead of excluding it from margin.
      contract_value:
        perms.jobs_revenue && wPO.contractValue !== "" && wPO.contractValue != null
          ? parseFloat(wPO.contractValue)
          : null,
    };

    try {
      const { error } = await supabase.from("jobs").insert([job]);
      if (error) throw error;
      setJobs((p) => [...p, job]);

      if (wTrailers.length > 0) {
        const trailerRows = wTrailers.map((tid) => ({
          id: uid(),
          job_id: targetJobId,
          trailer_id: tid,
        }));
        try {
          const { error: jtError } = await supabase.from("job_trailers").insert(trailerRows);
          if (jtError) throw jtError;
          setJobTrailers?.((p) => [...p, ...trailerRows]);
        } catch (jtErr) {
          console.error("Failed to book trailers for job:", jtErr);
          showToast(`${t.bjTrailerBookFail} ${jtErr.message}`, "warning");
        }
      }

      await logAction(
        activeUser.id,
        activeUser.email,
        asDraft ? "JOB_BUILD_DRAFT" : "JOB_BUILD_CREATE",
        `${asDraft ? "Drafted" : "Created & Approved"} a new roofing job build contract for: "${wPO.name}" (PO: ${wPO.po})`,
        {
          job_id: targetJobId,
          po_number: wPO.po,
          material_count: wItems.length,
          assigned_supervisor_id: wAssign || "unassigned",
        },
        "production",
      );

      if (!asDraft && wAssign) {
        const assignedUser = users.find((u) => u.id === wAssign);
        if (assignedUser?.email) {
          const trailerNames = wTrailers
            .map((tid) => vehs.find((v) => v.id === tid)?.name)
            .filter(Boolean);
          sendEmail({
            to: assignedUser.email,
            subject: `New Job Assigned: ${wPO.name}`,
            html: `<h2>You've been assigned a new job</h2>
                <p><strong>Job:</strong> ${esc(wPO.name)}</p>
                <p><strong>PO:</strong> ${esc(wPO.po)}</p>
                <p><strong>Address:</strong> ${esc(wPO.addr)}</p>
                ${wPO.notes ? `<p><strong>Notes:</strong> ${esc(wPO.notes)}</p>` : ""}
                ${trailerNames.length > 0 ? `<p><strong>Trailer(s) to bring:</strong> ${trailerNames.map(esc).join(", ")}</p>` : ""}
                <p>Log in to pull inventory and get started.</p>`,
          });
        }
      }
      setModal(null);
      resetWiz();

      // A draft goes nowhere yet, so it just toasts. An approved job has landed in
      // the crew's queue, and that hand-off is the thing worth confirming — with a
      // way to go and look at it rather than a line of text that disappears.
      if (asDraft) {
        showToast(t.bjDraftSaved, "success");
      } else {
        setHandoff({ job, kind: "built" });
      }
    } catch (err) {
      console.error("Failed to save job:", err);
      showToast(`${t.bjSaveFail} ${err.message}`, "error");
    } finally {
      setSaving(false);
    }
  };

  const doApprove = async () => {
    if (!apAssign) {
      showToast(t.bjAssignBeforeApprove, "warning");
      return;
    }
    setApproving(true);
    const approvedAtTime = new Date().toISOString();
    try {
      const { error } = await updateRowStrict("jobs", sel.id, {
        status: "approved",
        approved: approvedAtTime,
        assignedto: apAssign,
        newforassigned: true,
      });
      if (error) throw error;

      await logAction(
        activeUser.id,
        activeUser.email,
        "JOB_BUILD_CREATE",
        `Approved and deployed production job draft "${sel.name || sel.title}" (PO: ${sel.po}) to active field pipeline.`,
        { job_id: sel.id, assigned_supervisor_id: apAssign, timestamp: approvedAtTime },
        "production",
      );

      setJobs((p) =>
        p.map((j) =>
          j.id === sel.id
            ? {
                ...j,
                status: "approved",
                approved: approvedAtTime,
                assignedto: apAssign,
                newforassigned: true,
              }
            : j,
        ),
      );

      // The approval/assignment email is now gated by the company's notification rule
      // (Settings → Notifications, "Approved"). Defaults ON so existing behaviour is
      // preserved; an admin can turn it off. Richer than the generic move email — it
      // carries the trailer list — so it stays its own template rather than routing
      // through notifyJobMove.
      const assignedUser = users.find((u) => u.id === apAssign);
      const approvedChannels = channelsFor(jobNotifications, "approved");
      if (
        assignedUser?.email &&
        // Per-person switch, set by an admin in Settings → Users → Notifications.
        wantsNotification(assignedUser.notify, "jobs.approved") &&
        (approvedChannels.email || approvedChannels.push)
      ) {
        const trailerNames = jobTrailers
          .filter((jt) => jt.job_id === sel.id)
          .map((jt) => vehs.find((v) => v.id === jt.trailer_id)?.name)
          .filter(Boolean);
        // Email and/or phone push, per the two "Approved" switches. Best effort:
        // deliverAutomation reports failures instead of throwing.
        deliverAutomation({
          to: assignedUser.email,
          channels: approvedChannels,
          route: "/pull",
          mail: {
            subject: `Job Approved & Assigned: ${sel.name || sel.title}`,
            html: `<h2>A job has been approved and assigned to you</h2>
                 <p><strong>Job:</strong> ${esc(sel.name || sel.title)}</p>
                 <p><strong>PO:</strong> ${esc(sel.po)}</p>
                 <p><strong>Address:</strong> ${esc(sel.addr || "N/A")}</p>
                 ${trailerNames.length > 0 ? `<p><strong>Trailer(s) to bring:</strong> ${trailerNames.map(esc).join(", ")}</p>` : ""}
                 <p>Log in to pull inventory and get started.</p>`,
          },
        });
      }

      tellFollowers("jobs.approved", sel.id);
      showToast(t.bjApproved, "success");
      setSel(null);
      setModal(null);
      setApAssign("");
    } catch (err) {
      console.error("Failed to approve job:", err);
      showToast(`${t.bjApproveFail} ${err.message}`, "error");
    } finally {
      setApproving(false);
    }
  };

  const deleteJob = async (jobId) => {
    const targetJob = jobs.find((j) => j.id === jobId);
    const targetLabel = targetJob ? targetJob.name || targetJob.title : `ID: ${jobId}`;

    try {
      const { error } = await supabase.from("jobs").delete().eq("id", jobId);
      if (error) throw error;

      await logAction(
        activeUser.id,
        activeUser.email,
        "JOB_BUILD_DELETE",
        `Permanently purged job contract "${targetLabel}" (PO: ${targetJob?.po || "—"}) from system registry.`,
        { deleted_job_id: jobId, archive_backup: targetJob || {} },
        "production",
      );

      setJobs((p) => p.filter((j) => j.id !== jobId));
      setJobTrailers?.((p) => p.filter((jt) => jt.job_id !== jobId));
      if (sel?.id === jobId) setSel(null);
      showToast(t.bjPurged, "success");
    } catch (err) {
      console.error("Failed to delete job:", err);
      showToast(`${t.bjDeleteFail} ${err.message}`, "error");
    }
  };

  const toggleJobTrailer = async (jobId, trailerId) => {
    if (typeof setJobTrailers !== "function") return;
    const job = jobs.find((j) => j.id === jobId);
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
        (action === "added" ? t.bjTrailerNotifiedAdded : t.bjTrailerNotifiedRemoved).replace(
          "{name}",
          assignedUser?.name || t.bjSupervisorFallback,
        ),
        "success",
      );
    };

    if (existing) {
      setJobTrailers((p) => p.filter((jt) => jt.id !== existing.id));
      try {
        const { error } = await supabase.from("job_trailers").delete().eq("id", existing.id);
        if (error) throw error;
        await logAction(
          activeUser.id,
          activeUser.email,
          "JOB_BUILD_EDIT",
          `Removed trailer "${trailerName}" from job "${job?.title || job?.name}"`,
          { job_id: jobId, trailer_id: trailerId },
          "production",
        );
        await notifySupervisorOfTrailerChange("removed");
      } catch (err) {
        console.error("Failed to remove trailer from job:", err);
        showToast(`${t.bjTrailerRemoveFail} ${err.message}`, "error");
        setJobTrailers((p) => [...p, existing]);
      }
    } else {
      const newRow = { id: uid(), job_id: jobId, trailer_id: trailerId };
      setJobTrailers((p) => [...p, newRow]);
      try {
        const { error } = await supabase.from("job_trailers").insert([newRow]);
        if (error) throw error;
        await logAction(
          activeUser.id,
          activeUser.email,
          "JOB_BUILD_EDIT",
          `Assigned trailer "${trailerName}" to job "${job?.title || job?.name}"`,
          { job_id: jobId, trailer_id: trailerId },
          "production",
        );
        await notifySupervisorOfTrailerChange("added");
      } catch (err) {
        console.error("Failed to assign trailer to job:", err);
        showToast(`${t.bjTrailerAssignFail} ${err.message}`, "error");
        setJobTrailers((p) => p.filter((jt) => jt.id !== newRow.id));
      }
    }
  };

  // Closing IS filing. A job is closed when its paperwork has reached AccuLynx, so
  // the upload runs first and a failure leaves the job open — closing it with
  // nothing sent would archive it out of the queue and lose the only prompt anyone
  // had to send it.
  //
  // Two cases skip the upload rather than block on it:
  //
  //   * Already filed. autoSync files the report the moment the crew completes the
  //     job, so by the time it reaches this queue it usually IS filed. Re-running
  //     the upload would put a second copy of the same report on the AccuLynx job.
  //   * AccuLynx not configured. There is nowhere to file, so requiring it would
  //     make Close permanently unavailable for a company that doesn't use AccuLynx.
  // After any material correction: if the job's cost already reached AccuLynx and
  // the corrected total differs, the server flags it, files a revised report and
  // emails the people who close jobs. See acculynx-correction-notice.js.
  const noteCorrection = async (before, updated) => {
    const r = await reportAccuLynxCorrection({
      before,
      after: updated,
      users,
      inv,
      company,
      setJobs,
    });
    if (!r) return;
    if (r.fields) setSel((p) => (p && p.id === updated.id ? { ...p, ...r.fields } : p));
    if (r.error) showToast(`${t.bjAxNoticeFail} ${r.error}`, "warning");
    else if (r.outOfDate) {
      showToast(
        r.emailed
          ? t.bjAxNowOutOfDate.replace("{n}", String(r.emailed))
          : `${t.bjAxNowOutOfDateNoEmail} ${r.emailError || ""}`.trim(),
        "warning",
      );
    } else if (r.cleared) showToast(t.bjAxBackInStep, "success");
  };

  const [markingAx, setMarkingAx] = useState(false);
  const markAxUpdated = async (job = sel) => {
    if (!job || markingAx) return;
    const go = await confirm({
      title: t.bjAxMarkTitle,
      message: t.bjAxMarkConfirm.replace("{to}", money(correctAmountOf(job))),
      confirmLabel: t.bjAxMarkUpdated,
    });
    if (!go) return;
    setMarkingAx(true);
    const r = await markAccuLynxUpdated(job);
    setMarkingAx(false);
    if (!r.ok) {
      showToast(`${t.bjAxMarkFail} ${r.error}`, "error");
      return;
    }
    const updated = { ...job, ...r.fields };
    setJobs((p) => p.map((j) => (j.id === job.id ? updated : j)));
    setSel((p) => (p && p.id === job.id ? updated : p));
    await logAction(
      activeUser.id,
      activeUser.email,
      "JOB_ACCULYNX_UPDATED",
      `Confirmed AccuLynx material cost updated to ${money(correctAmountOf(job))} on "${job.title || job.name}" (PO: ${job.po})`,
      { job_id: job.id, from: postedAmountOf(job), to: correctAmountOf(job) },
      "production",
    );
    showToast(t.bjAxMarkDone, "success");
  };

  const closeJob = async (job = sel) => {
    if (!job || closing) return;

    // "synced" is the only state with nothing left to send. A report that filed while
    // the expense was refused leaves syncStatus "failed" and report_uploaded_at set,
    // and testing the latter here meant Close skipped the sync entirely and took the
    // job off the list with no material cost on it. syncJobReportToAccuLynx skips the
    // report half by itself, so the cost gets its retry.
    const fullySynced = syncStatusOf(job) === "synced";
    const axReady = !!(acculynxConfig?.enabled && acculynxConfig?.proxyUrl);

    setClosing(true);
    if (!fullySynced && axReady) {
      const r = await syncJobReportToAccuLynx({
        job,
        users,
        config: acculynxConfig,
        setJobs,
        activeLogo,
        inv,
        company,
      });
      if (!r.ok) {
        // Ask rather than refuse. A job whose money is collected and whose roof is
        // finished should not stay open forever because AccuLynx is down — but
        // closing it with no report filed has to be a deliberate choice, because
        // closing is what takes it off the queue that would have reminded anyone.
        const go = await confirm({
          title: costOnly(r) ? t.bjCloseCostFailTitle : t.bjCloseSyncFailTitle,
          message: costOnly(r) ? t.bjCloseCostFailAsk : t.bjCloseSyncFailAsk,
          detail: r.error,
          confirmLabel: t.bjCloseAnyway,
          cancelLabel: t.bjDontClose,
          tone: "danger",
        });
        if (!go) {
          showToast(`${costOnly(r) ? t.bjCloseCostFail : t.bjCloseSyncFail} ${r.error}`, "error");
          setClosing(false);
          return;
        }
      } else {
        showToast(t.bjCloseSynced, "success");
      }
    }

    const closedAt = new Date().toISOString();
    try {
      const { error } = await updateRowStrict("jobs", job.id, { status: "closed", closedAt });
      if (error) throw error;

      await logAction(
        activeUser.id,
        activeUser.email,
        "JOB_BUILD_CLOSE",
        `Archived and locked completed job contract file for: "${job.name || job.title}" (PO: ${job.po})`,
        { job_id: job.id, archived_timestamp: closedAt },
        "production",
      );

      const updated = { ...job, status: "closed", closedAt };
      setJobs((p) => p.map((j) => (j.id === job.id ? updated : j)));
      setSel((p) => (p && p.id === job.id ? updated : p));
      // Email the assigned supervisor if the company enabled "Closed" notifications.
      notifyJobMove({ transition: "closed", job: updated, users, prefs: jobNotifications });
      tellFollowers("jobs.closed", job.id);
      setHandoff({ job: updated, kind: "closed" });
    } catch (err) {
      console.error("Failed to close job:", err);
      showToast(`${t.bjCloseFail} ${err.message}`, "error");
    } finally {
      setClosing(false);
    }
  };

  const reopenJob = async (job = sel) => {
    if (!job) return;
    try {
      const { error } = await updateRowStrict("jobs", job.id, {
        status: "completed",
        closedAt: "",
      });
      if (error) throw error;

      await logAction(
        activeUser.id,
        activeUser.email,
        "JOB_BUILD_REOPEN",
        `Reopened archived job file back to active completion view: "${job.name || job.title}" (PO: ${job.po})`,
        { job_id: job.id },
        "production",
      );

      const updated = { ...job, status: "completed", closedAt: "" };
      setJobs((p) => p.map((j) => (j.id === job.id ? updated : j)));
      setSel((p) => (p && p.id === job.id ? updated : p));
      showToast(t.bjReopened, "success");
    } catch (err) {
      console.error("Failed to reopen job:", err);
      showToast(`${t.bjReopenFail} ${err.message}`, "error");
    }
  };

  const filtInv = inv.filter((i) => (i?.name || "").toLowerCase().includes(iSrch.toLowerCase()));

  // ── EDIT JOB HELPERS ────────────────────────────────────────────────────
  // The dialog seeds itself from the job it is handed, so opening it is now just
  // a modal switch. It used to require calling this first to populate four
  // pieces of parent state, in the right order.
  const startEditJob = () => setModal("edit");

  return (
    <div>
      {/* ── CORE APP ACTIONS MENU NAVIGATION ── */}
      <PageHeader
        icon={HardHat}
        title="Build Jobs"
        subtitle={t.bjSubtitle}
        actions={
          <>
            <Segmented
              value={subView}
              onChange={setSubView}
              style={{ marginRight: 8 }}
              options={[
                { value: "list", label: "Pipeline List", icon: ClipboardList },
                { value: "calendar", label: "Shift Timeline", icon: Calendar },
              ]}
            />

            {perms.jobs_build && (
              <Btn
                v="primary"
                onClick={() => {
                  resetWiz();
                  setModal("new");
                }}
              >
                + New Job
              </Btn>
            )}
          </>
        }
      />

      {subView === "calendar" ? (
        <CrewCalendar
          lang={lang}
          jobs={jobs}
          users={users}
          jSC={jSC}
          setJobs={setJobs}
          onJobClick={(job) => {
            setSel(job);
            setModal("detail");
          }}
        />
      ) : (
        <>
          {/* Was an inline copy of this markup. Moved to the shared component when
              Pull Inventory, Fleet and Maintenance grew the same control — four
              search boxes that drift apart is four times the surprise. */}
          <SearchBar
            value={srch}
            onChange={setSrch}
            placeholder={t.bjSearchPlaceholder}
            resultCount={shown.length}
            lang={lang}
          >
            <Sel
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
              aria-label={t.bjSortAria}
              style={{ width: "auto" }}
            >
              <option value="oldest">{t.bjSortOldest}</option>
              <option value="newest">{t.bjSortNewest}</option>
              <option value="name_az">{t.bjSortNameAZ}</option>
              <option value="name_za">{t.bjSortNameZA}</option>
              <option value="po">{t.bjSortPo}</option>
              <option value="status">{t.bjSortStatus}</option>
            </Sel>
          </SearchBar>

          <Row gap={2} align="stretch" wrap style={{ marginBottom: 14 }}>
            {/* Approved and Active are gone on purpose. Once a job is approved it is
                the crew's work, and Pull Inventory is where that work is tracked —
                two screens listing the same live jobs meant two places to look and
                no answer to which one was current. What is left here is the two
                ends this screen owns: building a job, and closing it out after. */}
            {[
              ["all", "All Jobs"],
              ["draft", "Drafts"],
              ["completed", "Completed"],
              ["closed", "Closed"],
            ].map(([k, l]) => (
              <FilterPill
                key={k}
                label={l}
                count={counts[k]}
                active={filt === k}
                onClick={() => setFilt(k)}
              />
            ))}
          </Row>

          {/* A tiling grid, not a single column of full-width bars.

              Each card only ever held about 300px of text, so on anything wider
              than a phone the old row was mostly empty space with the buttons
              flung out to the far right — and sixty jobs meant sixty screens of
              scrolling. Columns are 340px minimum and stretch to fill, so the
              layout is three-up on a desktop, two-up on a tablet, and collapses
              to the old single column on a phone without a media query. */}
          <CardGrid minWidth={340} gap="var(--space-4)">
            {/* One grid for the whole list, with the day headers spanning every
                column, rather than a separate grid per day: a day holding a single
                job would stretch that card the full width of the screen, which is
                the shape this just moved away from. A Fragment adds no DOM node,
                so the header and the cards stay direct children of the grid. */}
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
                  {/* Rule to the right edge, so the header reads as a divider
                      across the row and not as a stray line of text. */}
                  <Divider style={{ flex: 1, margin: 0 }} />
                </Row>
                {dayJobs.map((job) => {
                  const sup = users.find((u) => u.id === job.assignedto || u.id === job.assignedTo);
                  const currentItems = Array.isArray(job.items)
                    ? job.items
                    : Array.isArray(job.materials)
                      ? job.materials
                      : [];
                  const pulledCount = currentItems.filter((i) => i && i.pulled > 0).length;

                  // Shared with Pull Inventory (utils/helpers) so the same job reads
                  // the same on both screens.
                  const statusMeta = jobStatusMeta(job.status);
                  // Handed here from elsewhere in the pipeline. Pulses until the card is
                  // opened, which is also what clears it — see the highlight effect above.
                  const isHighlighted = highlight?.id && String(job.id) === String(highlight.id);

                  const showProgress = job.status === "active" || job.status === "completed";
                  // Delete renders for anyone who can approve, so that permission alone
                  // is enough to give the card a footer. Without this check a draft
                  // viewed by a builder would draw an empty bordered strip.
                  const hasFooter =
                    showProgress || perms.jobs_approve || job.status === "completed";

                  return (
                    <Card
                      key={job.id}
                      ref={isHighlighted ? highlightRef : null}
                      className={isHighlighted ? "mrr-card-hail" : undefined}
                      variant="raised"
                      pad={6}
                      containsActions
                      onClick={() => {
                        if (isHighlighted) onHighlightCleared?.();
                        setSel(job);
                        setModal("detail");
                      }}
                      style={{
                        border: `2px solid ${isHighlighted ? C.gold : statusMeta.color}`,
                        // Column, so the footer can be pushed to the bottom edge and
                        // line up with its neighbours across a row of unequal cards.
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
                          · {job.po}
                        </Text>
                        {isHighlighted && (
                          <Bdg color="gold">
                            <Row inline as="span" gap={1}>
                              <Sparkles size={11} aria-hidden="true" /> {highlight.label}
                            </Row>
                          </Bdg>
                        )}
                        {(syncStatusOf(job) === "synced" || reportUploadedAtOf(job)) && (
                          <Bdg color="green">{t.pullReportFiled}</Bdg>
                        )}
                        {syncStatusOf(job) === "failed" && !reportUploadedAtOf(job) && (
                          <Bdg color="red">{t.pullUploadFailedBadge}</Bdg>
                        )}
                        {syncStatusOf(job) === "manual" && (
                          <Bdg color="amber">{t.pullConfigureSync}</Bdg>
                        )}
                        {accuLynxOutOfDate(job) && <Bdg color="red">{t.bjAxOutOfDate}</Bdg>}
                      </Row>
                      {/* Clamped to one line: an address that wraps is worth reading in
                          full, but a job title that wraps just shoves every card in the
                          row taller. The full title is the modal's heading. */}
                      <Text
                        weight="extrabold"
                        color={C.navy}
                        truncate
                        style={{ fontSize: 15, marginBottom: 2 }}
                      >
                        {job.title || job.name}
                      </Text>
                      <Muted size="sm" style={{ marginBottom: 8 }}>
                        {job.addr}
                      </Muted>
                      {/* Row gap as well as column gap — this wraps to two lines in a
                          narrow column, and the old single `gap: space-6` left the
                          wrapped line sitting on top of the one above it. */}
                      <Row
                        gap="2px var(--space-4)"
                        align="stretch"
                        wrap
                        style={{ fontSize: "var(--text-xs)", color: C.sub }}
                      >
                        <Row inline as="span" gap={1}>
                          <Package size={11} aria-hidden="true" />{" "}
                          {Math.max(currentItems.length, 0)} items
                        </Row>
                        {sup ? (
                          <Row inline as="span" gap={1}>
                            <User size={11} aria-hidden="true" /> {sup.name}
                          </Row>
                        ) : (
                          <Row inline as="span" gap={1} style={{ color: C.am }}>
                            <AlertTriangle size={11} aria-hidden="true" /> Unassigned
                          </Row>
                        )}
                        {/* No "Created …" line: the day header above every card
                            now says it, on every sort. */}
                      </Row>

                      {hasFooter && (
                        <Row
                          gap={2}
                          justify="flex-end"
                          wrap
                          style={{
                            // Pinned to the bottom of the card, so the buttons sit on
                            // one line across a row instead of stepping up and down
                            // with each card's address length.
                            marginTop: "auto",
                            paddingTop: 10,
                            marginBottom: -2,
                            borderTop: `1px solid ${C.lg}`,
                          }}
                        >
                          {showProgress && (
                            <Stack gap={0} style={{ marginRight: "auto", minWidth: 90 }}>
                              <Muted size="2xs" style={{ marginBottom: 3 }}>
                                {pulledCount}/{currentItems.length} pulled
                              </Muted>
                              <Meter
                                value={
                                  currentItems.length > 0 ? pulledCount / currentItems.length : 0
                                }
                                color={statusMeta.color}
                                height={5}
                                style={{ width: 90 }}
                              />
                            </Stack>
                          )}
                          {perms.jobs_approve && job.status === "draft" && (
                            <Btn
                              v="teal"
                              sz="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                setSel(job);
                                setApAssign(job.assignedto || job.assignedTo || "");
                                setModal("approve");
                              }}
                            >
                              {t.bjApproveAssign}
                            </Btn>
                          )}
                          {job.status === "completed" && (
                            <Btn
                              v="green"
                              sz="sm"
                              onClick={(e) => {
                                e.stopPropagation();
                                if (!generatePDF(job, users, activeLogo, inv, company)) {
                                  showToast(t.bjPopupBlocked, "warning");
                                }
                              }}
                            >
                              <FileText size={13} aria-hidden="true" /> PDF
                            </Btn>
                          )}
                          {perms.jobs_close && job.status === "completed" && (
                            <Btn
                              v="purple"
                              sz="sm"
                              disabled={closing}
                              onClick={async (e) => {
                                e.stopPropagation();
                                const go = await confirm({
                                  title: t.bjCloseTitle,
                                  message: t.bjCloseConfirm,
                                  confirmLabel: t.bjCloseAndFile,
                                });
                                if (go) closeJob(job);
                              }}
                            >
                              <Lock size={13} aria-hidden="true" />{" "}
                              {closing ? t.bjClosing : "Close"}
                            </Btn>
                          )}
                          {perms.jobs_approve && (
                            <Btn
                              v="danger"
                              sz="sm"
                              onClick={async (e) => {
                                e.stopPropagation();
                                const go = await confirm({
                                  title: t.bjDeleteTitle,
                                  message: t.bjDeleteConfirm,
                                  confirmLabel: t.bjDeleteYes,
                                  tone: "danger",
                                });
                                if (go) deleteJob(job.id);
                              }}
                            >
                              <Trash2 size={13} aria-hidden="true" /> Delete
                            </Btn>
                          )}
                        </Row>
                      )}
                    </Card>
                  );
                })}
              </Fragment>
            ))}
            {shown.length === 0 && (
              /* Spans every column: in a grid the empty state would otherwise sit
                 in a lone 340px box at the far left of the screen. */
              <EmptyState
                spanGrid
                message={
                  <>
                    No {filt === "all" ? "" : filt + " "}jobs.{" "}
                    {perms.jobs_build && filt === "all" && ' Click "+ New Job" to get started.'}
                  </>
                }
              />
            )}
          </CardGrid>
        </>
      )}

      {/* ── MODAL: DETAILS DRAWER VIEW ── */}
      {modal === "detail" && sel && (
        <Modal
          title={`${sel.po} — ${sel.title || sel.name}`}
          onClose={() => {
            setModal(null);
            setSel(null);
          }}
          wide
        >
          <Row align="stretch" wrap style={{ marginBottom: 14 }}>
            {perms.jobs_build && sel.status !== "closed" && (
              <Btn v="outline" sz="sm" onClick={() => startEditJob(sel)}>
                <Pencil size={13} aria-hidden="true" /> Edit Job
              </Btn>
            )}
            {/* On the drawer under `jobs_pull`, one click from the job, rather
                than two clicks deep inside Edit Job behind `jobs_build`. */}
            {canAddPull(sel, perms) && (
              <Btn v="outline" sz="sm" onClick={() => setModal("addPull")}>
                <Plus size={13} aria-hidden="true" /> {t.pullAddMatBtn}
              </Btn>
            )}
            {/* Beside Need More Materials, under the same permission, because
                they are the two halves of one job: 52 sends a line at pulled > 0
                here, and this sends a line corrected to 0 back there. See
                supabase/51's note on why this cannot live inside Edit Job. */}
            {canCorrectPull(sel, perms) && (
              <Btn v="outline" sz="sm" onClick={() => setModal("correctPull")}>
                <Undo2 size={13} aria-hidden="true" /> {t.bjCorrectPull}
              </Btn>
            )}
            {perms.jobs_approve && sel.status === "draft" && (
              <Btn
                v="teal"
                sz="sm"
                onClick={() => {
                  setApAssign(sel.assignedto || sel.assignedTo || "");
                  setModal("approve");
                }}
              >
                <CheckCircle2 size={13} aria-hidden="true" /> Approve & Assign
              </Btn>
            )}
            {(sel.status === "completed" || sel.status === "closed") && (
              <Btn
                v="green"
                sz="sm"
                onClick={() => {
                  if (!generatePDF(sel, users, activeLogo, inv, company)) {
                    showToast(t.bjPopupBlocked, "warning");
                  }
                }}
              >
                <FileText size={13} aria-hidden="true" /> Download PDF Report
              </Btn>
            )}
            {perms.jobs_close && sel.status === "completed" && (
              <Btn
                v="purple"
                sz="sm"
                disabled={closing}
                onClick={async () => {
                  const go = await confirm({
                    title: t.bjCloseTitle,
                    message: t.bjCloseConfirm,
                    confirmLabel: t.bjCloseAndFile,
                  });
                  if (go) closeJob();
                }}
              >
                <Lock size={13} aria-hidden="true" /> {closing ? t.bjClosing : "Close Job"}
              </Btn>
            )}
            {perms.jobs_close && sel.status === "closed" && (
              <Btn v="ghost" sz="sm" onClick={() => reopenJob()}>
                <Undo2 size={13} aria-hidden="true" /> Reopen
              </Btn>
            )}
            {perms.jobs_build && sel.status === "draft" && (
              <Btn
                v="danger"
                sz="sm"
                onClick={async () => {
                  const go = await confirm({
                    title: t.bjDeleteTitle,
                    message: t.bjDeleteDraftConfirm,
                    confirmLabel: t.bjDeleteYes,
                    tone: "danger",
                  });
                  if (go) {
                    deleteJob(sel.id);
                    setModal(null);
                  }
                }}
              >
                <Trash2 size={13} aria-hidden="true" /> Delete
              </Btn>
            )}
          </Row>
          {accuLynxOutOfDate(sel) && (
            <Callout tone="warn" bordered pad="12px 14px" style={{ marginBottom: 14 }}>
              <Row gap={2} wrap align="center" style={{ justifyContent: "space-between" }}>
                <Stack gap={0} style={{ flex: "1 1 260px" }}>
                  <Row gap={1} as="span">
                    <AlertTriangle size={14} aria-hidden="true" color={C.rd} />
                    <Text weight="bold" color={C.navy} style={{ margin: 0 }}>
                      {t.bjAxOutOfDate}
                    </Text>
                  </Row>
                  <Muted as="p" size="sm" style={{ margin: "4px 0 0" }}>
                    {perms.jobs_close || perms.inv_pricing_view
                      ? t.bjAxDetail
                          .replace("{from}", money(postedAmountOf(sel) ?? 0))
                          .replace("{to}", money(correctAmountOf(sel)))
                      : t.bjAxDetailNoAmounts}
                  </Muted>
                </Stack>
                {perms.jobs_close && (
                  <Btn v="outline" sz="sm" disabled={markingAx} onClick={() => markAxUpdated()}>
                    <CheckCircle2 size={13} aria-hidden="true" /> {t.bjAxMarkUpdated}
                  </Btn>
                )}
              </Row>
            </Callout>
          )}
          <CardGrid minWidth={140} gap="var(--space-3)" style={{ marginBottom: 16 }}>
            {[
              // Not itself a list item — a value in a [label, value] tuple, rendered
              // inside the keyed <div> below.
              [
                "Status",
                // eslint-disable-next-line react/jsx-key
                <Bdg color={jSC[sel.status]?.c || "gray"}>{jSC[sel.status]?.l || sel.status}</Bdg>,
              ],
              ["PO", sel.po],
              [
                "Assigned To",
                users.find((u) => u.id === sel.assignedto || u.id === sel.assignedTo)?.name ||
                  "Unassigned",
              ],
              ["Created", fd(sel.created || sel.createdAt)],
              ["Approved", fd(sel.approved)],
              ["Completed", fd(sel.completed || sel.completedAt)],
              [
                "Trailers",
                jobTrailers
                  .filter((jt) => jt.job_id === sel.id)
                  .map((jt) => vehs.find((v) => v.id === jt.trailer_id)?.name)
                  .filter(Boolean)
                  .join(", ") || "None assigned",
              ],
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
          {perms.jobs_build && vehs.some((v) => v.type === "trailer") && (
            <Stack gap={0} style={{ marginBottom: 16 }}>
              <Row
                gap="5px"
                style={{
                  fontSize: "var(--text-2xs)",
                  color: C.sub,
                  fontWeight: "var(--weight-bold)",
                  textTransform: "uppercase",
                  marginBottom: 6,
                }}
              >
                <Truck size={11} aria-hidden="true" /> Assign Trailers
              </Row>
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
                      >
                        {v.name}
                      </CheckChip>
                    );
                  })}
              </Row>
            </Stack>
          )}
          <div className="sw-table-scroll">
            <Table pad="md">
              <thead>
                <tr>
                  {[
                    "Item",
                    "Category",
                    "Planned",
                    "Pulled",
                    "Used",
                    ...(perms.inv_pricing_view ? ["Cost"] : []),
                  ].map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {(sel.items || sel.materials || []).map((item) => {
                  if (!item) return null;
                  // Cost reflects what was actually used (pulled minus returned),
                  // not the raw pull cost — fully-returned items must read $0.00.
                  // Priced from the pull-time FIFO snapshot, matching the PDF and
                  // Reports; current inventory price is the fallback for rows that
                  // never recorded one (legacy imports, or nothing pulled yet).
                  const used = Math.max((item.pulled || 0) - (item.returned || 0), 0);
                  const invItem = inv.find((x) => x && x.id === item.iid);
                  const livePrice = invItem ? newestPrice(invItem) : 0;
                  const snapshot = parseFloat(item.priceAtPull);
                  const unitPrice =
                    (item.pulled || 0) > 0 && Number.isFinite(snapshot) ? snapshot : livePrice;
                  const usedCost = used * unitPrice;
                  return (
                    <tr key={item.iid || item.id || Math.random()}>
                      <Text as="td" weight="bold" color={C.navy}>
                        {item.iname || item.name || "—"}
                      </Text>
                      <Text as="td" color={C.sub}>
                        {item.icat || item.cat || "—"}
                      </Text>
                      <td>
                        {item.planned || item.qty || 0} {item.unit || ""}
                      </td>
                      <Text as="td" color={item.pulled > 0 ? C.gr : C.sub}>
                        {item.pulled || 0}
                      </Text>
                      <Text as="td" weight="bold">
                        {used}
                      </Text>
                      {perms.inv_pricing_view && (
                        <Text as="td" weight="bold" color={C.blue}>
                          {(item.pulled || 0) > 0 ? fm(usedCost) : "—"}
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

      {/* ── MODAL: EDIT JOB BUILD ── */}
      {/* ── MODAL: SUPERVISOR APPROVAL POPUP ── */}
      {modal === "edit" && sel && (
        <EditJobModal
          lang={lang}
          job={sel}
          inv={inv}
          fieldUsers={fieldUsers}
          activeUser={activeUser}
          perms={perms}
          onSaved={(updated) => {
            const before = sel;
            setJobs((p) => p.map((j) => (j.id === updated.id ? updated : j)));
            setSel(updated);
            setModal("detail");
            // Removing a line that was already pulled takes its cost off the job.
            noteCorrection(before, updated);
          }}
          onClose={() => setModal("detail")}
          onCorrectReturn={perms.jobs_close ? () => setModal("correctReturn") : undefined}
        />
      )}

      {/* ── MODAL: CORRECT A WRONG RETURN ON A COMPLETED JOB ──
          Reached from inside Edit Job, so it hands control back there rather
          than to the detail drawer underneath it. */}
      {modal === "correctReturn" && sel && (
        <CorrectReturnModal
          job={sel}
          activeUser={activeUser}
          t={t}
          onSaved={(updated) => {
            const before = sel;
            setJobs((p) => p.map((j) => (j.id === updated.id ? updated : j)));
            setSel(updated);
            setModal("edit");
            noteCorrection(before, updated);
          }}
          onClose={() => setModal("edit")}
        />
      )}

      {/* ── MODAL: THE JOB NEEDS MORE MATERIAL THAN IT WAS PLANNED FOR ──
          Reached from the detail drawer, not from inside Edit Job. That is the
          whole point of it: the version that lived inside Edit Job needed
          `jobs_build` to reach, which the two roles that actually pull material
          do not have. The same dialog is on the Pull Inventory screen, where
          they work. See supabase/52. */}
      {modal === "addPull" && sel && canAddPull(sel, perms) && (
        <AddPullMaterialsModal
          job={sel}
          inv={inv}
          users={users}
          activeUser={activeUser}
          t={t}
          onSaved={(updated, changedBatches) => {
            const before = sel;
            setJobs((p) => p.map((j) => (j.id === updated.id ? updated : j)));
            setSel(updated);
            setModal("detail");
            noteCorrection(before, updated);
            if (changedBatches && typeof setInv === "function") {
              setInv((p) =>
                p.map((i) => (changedBatches[i.id] ? { ...i, batches: changedBatches[i.id] } : i)),
              );
            }
          }}
          onClose={() => setModal("detail")}
        />
      )}

      {/* ── MODAL: THAT PULL WAS WRONG ──
          Reached from the detail drawer under `jobs_pull`, for the same reason
          Need More Materials is: the roles that pull material hold neither
          `jobs_build` nor `jobs_edit_pull`. supabase/51. */}
      {modal === "correctPull" && sel && canCorrectPull(sel, perms) && (
        <CorrectPullModal
          job={sel}
          activeUser={activeUser}
          t={t}
          onSaved={(updated, freshInv) => {
            const before = sel;
            setJobs((p) => p.map((j) => (j.id === updated.id ? updated : j)));
            setSel(updated);
            setModal("detail");
            noteCorrection(before, updated);
            if (freshInv && typeof setInv === "function") {
              setInv((p) => p.map((i) => (freshInv[i.id] ? { ...i, batches: freshInv[i.id] } : i)));
            }
          }}
          onClose={() => setModal("detail")}
        />
      )}

      {modal === "approve" && sel && (
        <Modal title={`Approve: ${sel.title || sel.name}`} onClose={() => setModal(null)}>
          <Callout
            tone="teal"
            bordered
            size="sm"
            weight="semibold"
            color={C.tl}
            style={{ marginBottom: 14 }}
          >
            {t.bjApproveNotice}
          </Callout>
          <Callout size="sm" style={{ marginBottom: 14 }}>
            <Text as="strong" color={C.navy}>
              {sel.po} — {sel.title || sel.name}
            </Text>
            <Text color={C.sub} style={{ marginTop: 2 }}>
              {Math.max((sel.items || sel.materials || []).length, 0)} items planned
            </Text>
          </Callout>
          <Fld label={t.bjAssignSupervisorReq}>
            <Sel
              value={apAssign}
              onChange={(e) => setApAssign(e.target.value)}
              disabled={approving}
            >
              <option value="">{t.bjSelectSupervisorOpt}</option>
              {fieldUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name}
                </option>
              ))}
            </Sel>
          </Fld>
          <Row gap={4} align="stretch" style={{ marginTop: 8 }}>
            <Btn
              v="ghost"
              onClick={() => setModal(null)}
              style={{ flex: 1, justifyContent: "center" }}
              disabled={approving}
            >
              {t.bjCancel}
            </Btn>
            <Btn
              v="teal"
              onClick={doApprove}
              style={{ flex: 1, justifyContent: "center" }}
              disabled={approving}
            >
              {approving ? (
                <>
                  <Loader2
                    size={14}
                    style={{ animation: "mrr-spin 0.7s linear infinite" }}
                    aria-hidden="true"
                  />{" "}
                  Approving...
                </>
              ) : (
                <>
                  <CheckCircle2 size={14} aria-hidden="true" /> Approve & Notify
                </>
              )}
            </Btn>
          </Row>
        </Modal>
      )}

      {/* ── MODAL: NEW CREATION MULTI-STEP WIZARD ── */}
      {modal === "new" && (
        <Modal
          title={`New Job — Step ${wStep} of 3`}
          onClose={() => {
            if (!saving) {
              setModal(null);
              resetWiz();
            }
          }}
          wide
        >
          <Row
            gap={0}
            align="stretch"
            style={{
              marginBottom: 18,
              background: C.lg,
              borderRadius: "var(--radius-md)",
              overflow: "hidden",
            }}
          >
            {["1. Find Job", "2. Add Inventory", "3. Assign & Save"].map((s, i) => (
              <Text
                key={s}
                size="xs"
                weight="bold"
                color={wStep === i + 1 ? C.onAccent : wStep > i + 1 ? C.gr : C.sub}
                aria-current={wStep === i + 1 ? "step" : undefined}
                style={{
                  flex: 1,
                  padding: "9px 6px",
                  textAlign: "center",
                  background: wStep === i + 1 ? C.blue : wStep > i + 1 ? C.gB : "transparent",
                }}
              >
                {wStep > i + 1 ? "✓ " : ""}
                {s}
              </Text>
            ))}
          </Row>

          {wStep === 1 && (
            <div>
              <Row align="stretch" style={{ marginBottom: 10 }}>
                <Inp
                  value={axQ}
                  onChange={(e) => setAxQ(e.target.value)}
                  placeholder={t.bjAxSearchPlaceholder}
                  onKeyDown={(e) => e.key === "Enter" && !axL && searchAX()}
                  style={{ flex: 1 }}
                  disabled={axL}
                />
                <Btn v="primary" onClick={searchAX} disabled={axL}>
                  {axL ? (
                    "Searching..."
                  ) : (
                    <>
                      <Search size={13} aria-hidden="true" /> Search
                    </>
                  )}
                </Btn>
              </Row>
              {axR.length > 0 && (
                <Card
                  variant="flat"
                  pad="none"
                  style={{
                    border: `1.5px solid ${C.bd}`,
                    borderRadius: "var(--radius-md)",
                    overflow: "hidden",
                    marginBottom: 14,
                  }}
                >
                  {axR.map((j) => (
                    <PickRow
                      key={j.po}
                      onClick={() => {
                        setWPO({
                          po: j.po,
                          name: j.name,
                          addr: j.addr,
                          notes: "",
                          scheduledDate: "",
                          acculynxJobId: j.acculynxJobId,
                        });
                        setAxR([]);
                      }}
                    >
                      <Text weight="bold" color={C.navy}>
                        {j.name}
                      </Text>
                      <Muted>
                        {j.po} · {j.addr}
                      </Muted>
                    </PickRow>
                  ))}
                </Card>
              )}
              <Stack gap={0} style={{ borderTop: `1px solid ${C.lg}`, paddingTop: 14 }}>
                <Fld label={t.bjJobPo}>
                  <Inp
                    value={wPO.po}
                    onChange={(e) => setWPO({ ...wPO, po: e.target.value })}
                    placeholder={t.bjPoPlaceholder}
                  />
                </Fld>
                <Fld label={t.bjJobName}>
                  <Inp
                    value={wPO.name}
                    onChange={(e) => setWPO({ ...wPO, name: e.target.value })}
                    placeholder={t.bjJobNamePlaceholder}
                  />
                </Fld>
                <Fld label={t.bjJobAddr}>
                  <Inp
                    value={wPO.addr}
                    onChange={(e) => setWPO({ ...wPO, addr: e.target.value })}
                    placeholder={t.bjJobAddrPlaceholder}
                  />
                </Fld>
                {/* Captured at creation, when the number is in front of whoever is
                    building the job. Left optional on purpose: forcing it here would
                    push people to type a placeholder, and a wrong contract value is
                    worse than a blank one — blank keeps the job out of margin
                    reporting, a guess quietly corrupts it. */}
                {perms.jobs_revenue && (
                  <Fld label={t.bjContractValue} hint={t.bjContractValueHint}>
                    <Inp
                      prefix="$"
                      type="number"
                      step="0.01"
                      min="0"
                      value={wPO.contractValue || ""}
                      onChange={(e) => setWPO({ ...wPO, contractValue: e.target.value })}
                      placeholder="e.g. 14500.00"
                    />
                  </Fld>
                )}
                <Fld label={t.bjSchedStart}>
                  <Inp
                    type="date"
                    aria-label={t.bjSchedStart}
                    value={wPO.scheduledDate || ""}
                    onChange={(e) => setWPO({ ...wPO, scheduledDate: e.target.value })}
                  />
                </Fld>
              </Stack>
              <Btn
                v="primary"
                sz="lg"
                onClick={() => {
                  if (!wPO.po || !wPO.name) {
                    showToast(t.bjPoNameRequired, "warning");
                    return;
                  }
                  setWStep(2);
                }}
                style={{ width: "100%", justifyContent: "center", marginTop: 10 }}
              >
                {t.bjContinue}
              </Btn>
            </div>
          )}

          {wStep === 2 && (
            <div>
              <Callout
                tone="gold"
                bordered
                pad="sm"
                size="sm"
                weight="bold"
                color={C.navy}
                style={{ marginBottom: 12 }}
              >
                <Row inline as="span" gap={2}>
                  <ClipboardList size={14} aria-hidden="true" /> {wPO.po} — {wPO.name}
                </Row>
              </Callout>

              {/* ── MULTI-COLUMN INTERACTIVE SIDE PANEL LAYOUT ── */}
              <Row gap={7} align="stretch" wrap>
                {/* Column A: Job Material Templates */}
                <Callout
                  bordered
                  pad={5}
                  style={{
                    flex: 1.2,
                    minWidth: 200,
                    background: C.bg,
                    borderWidth: 1,
                    borderRadius: "var(--radius-lg)",
                    maxHeight: 380,
                    overflowY: "auto",
                  }}
                >
                  <Row
                    as="h4"
                    gap="5px"
                    style={{ margin: "0 0 8px 0", color: C.navy, fontSize: "var(--text-base)" }}
                  >
                    <LayoutTemplate size={14} aria-hidden="true" /> Job Templates
                  </Row>
                  <Muted as="p" style={{ margin: "0 0 10px 0" }}>
                    One-click material packages. Apply one, then fine-tune quantities in the Job
                    List.
                  </Muted>
                  <Stack gap={3}>
                    {jobTemplates.length === 0 && (
                      <Muted as="p" style={{ fontStyle: "italic", margin: 0 }}>
                        {t.bjNoTemplates}
                      </Muted>
                    )}
                    {jobTemplates.map((tpl) => (
                      <Card
                        key={tpl.id || tpl.name}
                        variant="flat"
                        pad="sm"
                        style={{ borderColor: C.lg, borderRadius: "var(--radius-md)" }}
                      >
                        <Row gap={2} justify="space-between" style={{ marginBottom: 6 }}>
                          <Text size="sm" weight="extrabold" color={C.navy}>
                            {tpl.icon} {tpl.name}
                          </Text>
                          <Btn v="primary" sz="sm" onClick={() => applyTemplate(tpl)}>
                            + Apply
                          </Btn>
                        </Row>
                        <Muted size="2xs" style={{ lineHeight: 1.7 }}>
                          {(tpl.items || [])
                            .map((it) => it.iname + (it.qty > 1 ? ` ×${it.qty}` : ""))
                            .join(" · ")}
                        </Muted>
                      </Card>
                    ))}
                  </Stack>
                  <Row
                    as="p"
                    gap="5px"
                    style={{ margin: "10px 0 0", fontSize: "var(--text-2xs)", color: C.sub }}
                  >
                    <Pencil size={10} aria-hidden="true" /> Manage these in Inventory → Templates
                  </Row>
                </Callout>

                {/* Column B: Real WMS System Catalog Query Feed */}
                <Stack gap={0} style={{ flex: 2, minWidth: 240 }}>
                  <Inp
                    value={iSrch}
                    onChange={(e) => setISrch(e.target.value)}
                    placeholder={t.bjSearchInv}
                    style={{ marginBottom: 8 }}
                  />
                  <Stack gap="5px" style={{ maxHeight: 330, overflowY: "auto" }}>
                    {(filtInv || []).map((item) => {
                      if (!item) return null;
                      const added = (wItems || []).find((i) => i && i.iid === item.id);

                      return (
                        <Card
                          key={item.id}
                          pad="9px 12px"
                          style={{
                            borderRadius: "var(--radius-md)",
                            border: `1.5px solid ${added ? C.blue : "transparent"}`,
                          }}
                        >
                          <Row justify="space-between">
                            <div>
                              <Text size="sm" weight="bold" color={C.navy}>
                                {item.name}
                              </Text>
                              <Muted size="2xs">
                                {tot(item)} {item.unit} available
                              </Muted>
                            </div>
                            {added ? (
                              <Bdg color="blue">{t.bjAdded}</Bdg>
                            ) : (
                              <Btn v="primary" sz="sm" onClick={() => addWItem(item)}>
                                {t.bjAdd}
                              </Btn>
                            )}
                          </Row>
                        </Card>
                      );
                    })}
                  </Stack>
                </Stack>

                {/* Column C: Current Jobs Staged Checklist Draft */}
                <Stack gap={0} style={{ flex: 1.5, minWidth: 190 }}>
                  <Card
                    variant="raised"
                    pad={5}
                    style={{ borderRadius: "var(--radius-lg)", position: "sticky", top: 0 }}
                  >
                    <Row
                      as="h4"
                      gap={2}
                      style={{ margin: "0 0 10px", color: C.navy, fontSize: "var(--text-base)" }}
                    >
                      <Package size={14} aria-hidden="true" /> Job List ({wItems.length})
                    </Row>
                    {wItems.length === 0 ? (
                      <Muted as="p" size="sm" style={{ margin: 0 }}>
                        {t.bjAddFromList}
                      </Muted>
                    ) : (
                      <Stack gap={2}>
                        {wItems.map((i) => (
                          <Callout key={i.iid} pad="7px 9px" style={{ borderRadius: 7 }}>
                            <Text
                              size="xs"
                              weight="bold"
                              color={C.navy}
                              style={{ marginBottom: 4 }}
                            >
                              {i.iname}
                            </Text>
                            <Row gap="5px">
                              <Inp
                                type="number"
                                value={i.qty}
                                min="1"
                                max={i.avail}
                                onChange={(e) =>
                                  setWItems((p) =>
                                    p.map((x) =>
                                      x.iid === i.iid
                                        ? { ...x, qty: Math.max(1, parseInt(e.target.value) || 1) }
                                        : x,
                                    ),
                                  )
                                }
                                style={{ width: 55, padding: "3px 6px" }}
                              />
                              <Muted as="span" size="2xs">
                                {i.unit}
                              </Muted>
                              <TextBtn
                                color={C.rd}
                                size="lg"
                                weight="normal"
                                aria-label="Remove"
                                onClick={() => setWItems((p) => p.filter((x) => x.iid !== i.iid))}
                                style={{ marginLeft: "auto", lineHeight: 1 }}
                              >
                                ×
                              </TextBtn>
                            </Row>
                          </Callout>
                        ))}
                      </Stack>
                    )}
                  </Card>
                </Stack>
              </Row>
              <Row gap={4} align="stretch" style={{ marginTop: 14 }}>
                <Btn
                  v="ghost"
                  onClick={() => setWStep(1)}
                  style={{ flex: 1, justifyContent: "center" }}
                >
                  ← Back
                </Btn>
                <Btn
                  v="primary"
                  onClick={() => {
                    if (wItems.length === 0) {
                      showToast(t.bjAddOneItem, "warning");
                      return;
                    }
                    setWStep(3);
                  }}
                  style={{ flex: 1, justifyContent: "center" }}
                >
                  {t.bjContinue}
                </Btn>
              </Row>
            </div>
          )}

          {wStep === 3 && (
            <div>
              <Callout style={{ marginBottom: 14 }}>
                <Text weight="bold" color={C.navy}>
                  {wPO.po} — {wPO.name}
                </Text>
                <Muted size="sm">{wItems.length} items planned</Muted>
              </Callout>
              <Fld label={t.bjNotes} hint={t.bjNotesHint}>
                <TA
                  value={wPO.notes}
                  onChange={(e) => setWPO({ ...wPO, notes: e.target.value })}
                  placeholder={t.bjNotesPlaceholder}
                  disabled={saving}
                />
              </Fld>
              <Fld label={t.bjAssignSupervisor} hint={t.bjAssignLaterHint}>
                <Sel value={wAssign} onChange={(e) => setWAssign(e.target.value)} disabled={saving}>
                  <option value="">{t.bjAssignLaterOpt}</option>
                  {fieldUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.name}
                    </option>
                  ))}
                </Sel>
              </Fld>
              <Callout
                tone={wAssign ? "teal" : "warn"}
                bordered
                pad="sm"
                icon={wAssign ? CheckCircle2 : AlertTriangle}
                size="sm"
                weight="semibold"
                color={wAssign ? C.tl : C.am}
                style={{ marginBottom: 14 }}
              >
                {wAssign
                  ? `${users.find((u) => u.id === wAssign)?.name} will be notified when you approve.`
                  : "No supervisor assigned — will save as draft."}
              </Callout>
              {vehs.some((v) => v.type === "trailer") && (
                <Fld label={t.bjTrailersNeeded} hint={t.bjTrailersHint}>
                  <Row gap={2} align="stretch" wrap>
                    {vehs
                      .filter((v) => v.type === "trailer")
                      .map((v) => {
                        const checked = wTrailers.includes(v.id);
                        return (
                          <CheckChip
                            key={v.id}
                            checked={checked}
                            onChange={() =>
                              setWTrailers((p) =>
                                p.includes(v.id) ? p.filter((id) => id !== v.id) : [...p, v.id],
                              )
                            }
                          >
                            {v.name}
                          </CheckChip>
                        );
                      })}
                  </Row>
                </Fld>
              )}
              <Row gap={4} align="stretch" style={{ marginTop: 8 }}>
                <Btn
                  v="ghost"
                  onClick={() => setWStep(2)}
                  style={{ flex: 1, justifyContent: "center" }}
                  disabled={saving}
                >
                  ← Back
                </Btn>
                <Btn
                  v="ghost"
                  onClick={() => saveJob(true)}
                  style={{ flex: 1, justifyContent: "center" }}
                  disabled={saving}
                >
                  {saving ? (
                    <>
                      <Loader2
                        size={14}
                        style={{ animation: "mrr-spin 0.7s linear infinite" }}
                        aria-hidden="true"
                      />{" "}
                      Caching...
                    </>
                  ) : (
                    <>
                      <Save size={14} aria-hidden="true" /> Save Draft
                    </>
                  )}
                </Btn>
                <Btn
                  v="teal"
                  onClick={() => saveJob(false)}
                  style={{ flex: 1, justifyContent: "center" }}
                  disabled={saving}
                >
                  {saving ? (
                    <>
                      <Loader2
                        size={14}
                        style={{ animation: "mrr-spin 0.7s linear infinite" }}
                        aria-hidden="true"
                      />{" "}
                      Submitting...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 size={14} aria-hidden="true" /> Approve & Notify
                    </>
                  )}
                </Btn>
              </Row>
            </div>
          )}
        </Modal>
      )}

      {/* ── Job built ──
          The hand-off. An approved job leaves this screen for the crew's queue, and
          a toast that fades after four seconds is a poor way to say so — especially
          now that Approved and Active are no longer filters here, so there is
          nothing left on this page to go and look at.
          "See in Pull Inventory" is the answer to the question the toast provoked
          and could not answer: where did it go? */}
      {/* ── Pipeline hand-off ──
          Building sends the job to the crew's queue; closing archives it into the
          Closed list on this screen. Both make it vanish from where you were
          standing, so both say where it went. */}
      {handoff &&
        (() => {
          const built = handoff.kind === "built";
          const supervisor = users.find((u) => u.id === handoff.job.assignedto);
          return (
            <JobHandoff
              job={handoff.job}
              title={built ? t.bjCreatedTitle : t.bjClosedTitle}
              message={
                built
                  ? handoff.job.assignedto
                    ? t.bjCreatedAssigned.replace(
                        "{name}",
                        supervisor?.full_name || supervisor?.name || t.bjCreatedTheCrew,
                      )
                    : t.bjCreatedUnassigned
                  : t.bjClosedMsg
              }
              actionLabel={
                <Row inline as="span" gap={2}>
                  {built ? (
                    <ClipboardList size={13} aria-hidden="true" />
                  ) : (
                    <Lock size={13} aria-hidden="true" />
                  )}{" "}
                  {built ? t.bjSeeInPull : t.bjSeeInClosed}
                </Row>
              }
              onGo={() => {
                const j = handoff.job;
                setHandoff(null);
                onShowJobIn?.(
                  built ? "pull" : "buildjobs",
                  j.id,
                  built ? t.pullJustBuilt : t.bjJustClosed,
                );
              }}
              onClose={() => setHandoff(null)}
              closeLabel={t.bjBuildAnother}
            />
          );
        })()}
    </div>
  );
}
