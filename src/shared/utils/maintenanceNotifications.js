// src/shared/utils/maintenanceNotifications.js
//
// Automatic email for the maintenance queue. Two directions:
//   - a new request goes OUT to everyone who can act on it (the Manage Requests
//     permission holders), because until now filing a request only produced a popup
//     that the shop saw whenever it next happened to log in;
//   - a status change goes BACK to whoever filed it AND to the truck's assigned driver,
//     who are usually but not always the same person.
//
// Company config lives in settings(key='maintenance_notifications') and is described by
// the shared registry in ./automations. Everything defaults off, so nothing sends until
// an admin turns it on in Settings → Automations.
//
// Same split as jobNotifications: the decision, the recipient resolution and the
// template are pure and unit-tested, and the only impure part is the send, which is
// injectable.

import { sendEmail, escapeHtml } from "./email";
import { getEffectivePerms, DEFAULT_ROLE_PERMS } from "../database/permissions";
import { channelsFor, pushView } from "./automations";
import { deliverAutomation, sendPushNotice } from "./pushNotice";
import { wantsNotification } from "./notificationCatalog";

// Urgency strings the two create modals can produce. FleetManagementView offers
// normal/soon/urgent and MaintenanceRequestsView offers standard/priority/urgent, and
// the sort in that view also ranks "high", so accept the whole family rather than
// matching one literal.
const URGENT_VALUES = new Set(["urgent", "high", "critical", "emergency"]);

export function isUrgent(req) {
  return URGENT_VALUES.has(
    String(req?.urgency || "")
      .trim()
      .toLowerCase(),
  );
}

export const MAINT_EVENTS = {
  filed: {
    label: "New Maintenance Request",
    audience: "managers",
    heading: "New maintenance request",
    lead: "has been reported and is waiting to be scheduled.",
    cta: "Log in to the Maintenance queue to schedule or close it.",
  },
  urgent: {
    label: "URGENT Maintenance Request",
    audience: "managers",
    heading: "Urgent maintenance request",
    lead: "has been reported as urgent. It may be a safety concern or a vehicle that is down.",
    cta: "Log in to the Maintenance queue and triage this one first.",
  },
  scheduled: {
    label: "Maintenance Scheduled",
    audience: "requester",
    heading: "Your request is scheduled",
    lead: "has been approved and booked in by the shop.",
    cta: "No action needed. The shop will update the ticket when the work is done.",
  },
  completed: {
    label: "Maintenance Completed",
    audience: "requester",
    heading: "Your request is complete",
    lead: "has been serviced and the ticket is closed.",
    cta: "If the problem is still there, file a new request so it gets tracked.",
  },
};

// Ticket status a request just ENTERED → the automation key that covers it. A status
// with no entry here (pending, cancelled) never emails.
const STATUS_EVENTS = { scheduled: "scheduled", completed: "completed" };

export function eventForStatus(status) {
  return (
    STATUS_EVENTS[
      String(status || "")
        .trim()
        .toLowerCase()
    ] || null
  );
}

// Which automation covers a newly filed request. An urgent ticket prefers the `urgent`
// rule; if that one is off it still falls back to `filed`, so turning urgent off can
// never make an urgent request quieter than a routine one.
export function eventForNewRequest(req, prefs) {
  if (isUrgent(req) && prefs?.urgent === true) return "urgent";
  if (prefs?.filed === true) return "filed";
  return null;
}

// Pure: does this company want an email for this event?
export function shouldNotifyMaint(event, prefs) {
  if (!MAINT_EVENTS[event]) return false;
  return !!(prefs && prefs[event] === true);
}

// Everyone who can act on a maintenance request: the same `maint_manage` predicate the
// dashboard popup already uses, so the email and the popup can never disagree about who
// is in control. Inactive accounts and accounts with no email are dropped — the relay
// rejects any recipient who is not an active company member anyway.
export function resolveMaintManagers(
  users = [],
  rolePerms = {},
  userOverrides = {},
  { excludeUserId } = {},
) {
  // An empty rolePerms means the permission tables have not hydrated yet, not that
  // nobody has the permission. Resolving against {} would quietly return zero
  // recipients and drop the email, so fall back to the baseline matrix instead.
  const perms = rolePerms && Object.keys(rolePerms).length > 0 ? rolePerms : DEFAULT_ROLE_PERMS;

  return users.filter((u) => {
    if (!u || !u.email) return false;
    if (u.active === false) return false;
    if (excludeUserId && String(u.id) === String(excludeUserId)) return false;
    return getEffectivePerms(u, perms, userOverrides).maint_manage === true;
  });
}

// Pure: the subject/html for an event. Vehicle name, issue type and the free-text notes
// are all user-entered and rendered into HTML email, so they get escaped — same rule as
// the PDF and every other sendEmail call site.
export function buildMaintEmail(event, req) {
  const ev = MAINT_EVENTS[event];
  if (!ev) return null;

  const rawVehicle = req?.vname || "Unknown vehicle";
  const vehicle = escapeHtml(rawVehicle);
  const type = escapeHtml(req?.type || "General");
  const notes = escapeHtml(req?.notes || "No description provided");
  const filedBy = escapeHtml(req?.uname || "Unknown");
  const mileage = req?.mileage == null || req.mileage === "" ? "" : escapeHtml(req.mileage);
  // The DB columns are snake_case but the in-memory ticket shape has carried camelCase
  // in places since before these rows were persisted; read both.
  const shopNotes = escapeHtml(req?.wh_notes ?? req?.whNotes ?? "");
  const scheduledDate = req?.scheduled_date ?? req?.scheduledDate ?? "";
  const completedAt = req?.completed_at ?? req?.completedAt ?? "";

  const row = (label, value) => (value ? `<p><strong>${label}:</strong> ${value}</p>` : "");

  return {
    subject: `${ev.label}: ${rawVehicle}`,
    html:
      `<h2>${escapeHtml(ev.heading)}</h2>` +
      `<p><strong>${vehicle}</strong> ${escapeHtml(ev.lead)}</p>` +
      row("Issue", type) +
      row("Reported by", filedBy) +
      row("Mileage", mileage) +
      row("Scheduled for", scheduledDate ? escapeHtml(formatDate(scheduledDate)) : "") +
      // shop_name is not a column: the caller resolves shop_id to a name (see
      // MaintenanceRequestsView updateStatus) so the driver is told where to take it.
      row("Shop", escapeHtml(req?.shop_name || "")) +
      row("Completed", completedAt ? escapeHtml(formatDate(completedAt)) : "") +
      `<p><strong>Reported issue:</strong> ${notes}</p>` +
      row("Shop notes", shopNotes) +
      `<p>${escapeHtml(ev.cta)}</p>`,
  };
}

// Dates arrive as ISO strings or as plain yyyy-mm-dd. Keep the raw value if it is
// neither, rather than rendering "Invalid Date" into an email.
function formatDate(value) {
  const d = new Date(value);
  if (isNaN(d.getTime())) return String(value);
  return d.toLocaleDateString();
}

// A new request has landed: tell the people who can schedule it. Returns a result rather
// than throwing, because filing a request must never fail on account of an email.
export async function notifyMaintFiled({
  req,
  recipients = [],
  prefs,
  excludeUserId,
  send = sendEmail,
  push = sendPushNotice,
}) {
  // Picked per channel: with "Urgent" on for push and only "Request filed" on for
  // email, an urgent ticket buzzes as urgent and emails as an ordinary filing.
  const emailEvent = eventForNewRequest(req, prefs);
  const pushEvent = eventForNewRequest(req, pushView(prefs));
  const event = emailEvent || pushEvent;
  if (!event) return { sent: false, reason: "disabled" };

  // A warehouse manager who files their own request shouldn't be emailed about it,
  // matching the popup rule that nobody gets alerted to their own action.
  const to = [
    ...new Set(
      recipients
        .filter((u) => !(excludeUserId && String(u?.id) === String(excludeUserId)))
        // Per-person switch, set by an admin in Settings → Users → Notifications.
        .filter((u) => wantsNotification(u?.notify, `maintenance.${event}`))
        .map((u) =>
          String(u?.email || "")
            .trim()
            .toLowerCase(),
        )
        .filter(Boolean),
    ),
  ];
  if (to.length === 0) return { sent: false, reason: "no-recipients" };

  const mail = emailEvent ? buildMaintEmail(emailEvent, req) : null;
  const pushMail = pushEvent ? buildMaintEmail(pushEvent, req) : null;
  if (!mail && !pushMail) return { sent: false, reason: "unknown-event" };

  const r = await deliverAutomation({
    to,
    channels: { email: !!mail, push: !!pushMail },
    mail,
    pushMail,
    route: "/requests",
    send,
    push,
  });
  if (!r.sent) return { sent: false, reason: "send-failed", error: r.error };
  return { sent: true, event, to, emailed: r.emailed, pushed: r.pushed };
}

// A ticket moved: tell whoever filed it AND whoever drives the truck.
//
// WHY TWO RECIPIENTS, NOT ONE
//
// This used to email the requester alone, which is only the driver when the driver
// filed the ticket themselves. Shops routinely file on a driver's behalf — the office
// spots a problem, or somebody actions the oil-due escalation — and in every one of
// those cases the person who actually loses their truck for a day got no mail at all.
// Reported as the feature not working, while it was working exactly as written.
//
// So both are written to, deduplicated by email address, since the common case is that
// they are the same person and nobody wants the message twice.
//
// `actorId` drops whoever performed the update from the list, matching the existing
// `newforrequester` rule that stops the dashboard popup alerting someone to their own
// action. It drops that ONE person rather than cancelling the send, so a driver closing
// out their own ticket still can't silence the mail to a different assigned driver.
export async function notifyMaintStatus({
  status,
  req,
  users = [],
  vehicles = [],
  prefs,
  actorId,
  send = sendEmail,
  push = sendPushNotice,
}) {
  const event = eventForStatus(status);
  if (!event) return { sent: false, reason: "no-event-for-status" };
  const channels = MAINT_EVENTS[event] ? channelsFor(prefs, event) : { email: false, push: false };
  if (!channels.email && !channels.push) return { sent: false, reason: "disabled" };

  const requesterId = req?.uid ?? req?.userId;

  // The ticket names its vehicle as `vid`. vehicles."assignedTo" is the real column —
  // see the note in utils/fleetNotifications.js; it is camelCase in the database.
  const vehicle = vehicles.find((v) => v && String(v.id) === String(req?.vid));
  const driverId = vehicle ? (vehicle.assignedTo ?? vehicle.assignedto ?? "") : "";

  const byEmail = new Map();
  let droppedActor = false;
  for (const candidateId of [requesterId, driverId]) {
    const id = String(candidateId ?? "").trim();
    if (!id) continue;
    if (actorId && id === String(actorId)) {
      droppedActor = true;
      continue;
    }
    const person = users.find((u) => u && String(u.id) === id);
    if (!person?.email || person.active === false) continue;
    // Per-person switch, set by an admin in Settings → Users → Notifications (supabase/70).
    if (!wantsNotification(person.notify, `maintenance.${event}`)) continue;
    const email = String(person.email).trim().toLowerCase();
    if (email) byEmail.set(email, person);
  }

  const to = [...byEmail.keys()];
  if (to.length === 0)
    return { sent: false, reason: droppedActor ? "self-update" : "no-recipients" };

  const mail = buildMaintEmail(event, { ...req, status });
  if (!mail) return { sent: false, reason: "unknown-event" };

  const r = await deliverAutomation({ to, channels, mail, route: "/requests", send, push });
  if (!r.sent) return { sent: false, reason: "send-failed", error: r.error };
  return { sent: true, event, to, emailed: r.emailed, pushed: r.pushed };
}
