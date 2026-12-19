// netlify/functions/notify-platform-followers.js
//
// Tells the platform admins who follow a company (supabase/72, Settings → Company
// Alerts) that something happened in it.
//
// The browser of whoever did the thing calls this with only an event name and a record
// id. The record is read here, scoped to the caller's own company, and the message is
// written here, so a caller can neither choose the words nor learn who is following:
// the reply is the same whether nobody or ten people were told.
//
// Independent of the company's own Settings → Automations switches. Those decide what
// the company's people receive; a follower decides for themselves.

import {
  adminClient,
  resolveCaller,
  corsHeaders,
  platformFromAddress,
  errorMessage,
} from "./_shared/tenant.js";
import { withSentry } from "./_shared/sentry.js";
import { checkRateLimit, rateLimitedResponse } from "./_shared/rateLimit.js";
import { apnsConfigured, pushToUsers } from "./_shared/pushFanout.js";

// `is` guards against a stale or made-up event: the saved record has to agree with it.
const jobEvent = (status, label) => ({
  table: "jobs",
  label,
  is: (r) => r.status === status,
});
const maintEvent = (status, label) => ({
  table: "maintenance_requests",
  label,
  is: (r) => r.status === status,
});

export const EVENTS = {
  "jobs.approved": jobEvent("approved", "Job approved"),
  "jobs.active": jobEvent("active", "Materials pulled"),
  "jobs.completed": jobEvent("completed", "Job completed"),
  "jobs.closed": jobEvent("closed", "Job closed"),
  "maintenance.filed": maintEvent("pending", "Maintenance request"),
  "maintenance.scheduled": maintEvent("scheduled", "Maintenance scheduled"),
  "maintenance.completed": maintEvent("completed", "Maintenance completed"),
  "fleet.assigned": { table: "vehicles", label: "Vehicle assigned", is: (r) => !!r.assignedTo },
};

const URGENT = new Set(["urgent", "high", "critical", "emergency"]);

const escapeHtml = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const oneLine = (v) =>
  (Array.isArray(v) ? v.join(", ") : String(v ?? "")).replace(/\s+/g, " ").trim();

/** What the alert says: { title, body }, plain text, company name first. */
export function buildAlert(event, record, companyName, { driverName } = {}) {
  const def = EVENTS[event];
  let label = def.label;
  let parts;
  if (def.table === "jobs") {
    parts = [record.title || record.name || "Untitled job", record.po && `PO ${record.po}`];
    parts.push(record.addr);
  } else if (def.table === "maintenance_requests") {
    if (event === "maintenance.filed" && URGENT.has(oneLine(record.urgency).toLowerCase())) {
      label = `URGENT ${label.toLowerCase()}`;
    }
    parts = [record.vname || "Unknown vehicle", oneLine(record.type)];
    parts.push(event === "maintenance.scheduled" ? record.scheduled_date : record.notes);
  } else {
    parts = [record.name || "Vehicle", driverName && `now assigned to ${driverName}`];
  }
  return {
    title: `${oneLine(companyName)}: ${label}`.slice(0, 120),
    body: parts.map(oneLine).filter(Boolean).join(" · ").slice(0, 240),
  };
}

/** Followers of a company who are still active platform admins, minus the actor. */
export async function loadFollowers(admin, companyId, actorId) {
  const { data: rows, error } = await admin
    .from("platform_company_alerts")
    .select("user_id, email, push")
    .eq("company_id", companyId);
  if (error) throw new Error(`follower lookup failed: ${error.message}`);
  const wanted = (rows || []).filter((r) => (r.email || r.push) && r.user_id !== actorId);
  if (wanted.length === 0) return [];

  const { data: profs, error: profErr } = await admin
    .from("profiles")
    .select("id, email, active, is_platform_admin")
    .in(
      "id",
      wanted.map((r) => r.user_id),
    );
  if (profErr) throw new Error(`follower profiles failed: ${profErr.message}`);
  const byId = new Map((profs || []).map((p) => [p.id, p]));
  return wanted.flatMap((r) => {
    const p = byId.get(r.user_id);
    if (!p || p.is_platform_admin !== true || p.active === false) return [];
    return [{ userId: r.user_id, address: r.email ? p.email : null, push: r.push === true }];
  });
}

async function emailFollower(to, { title, body }) {
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
    },
    body: JSON.stringify({
      from: `Steadwerk <${platformFromAddress("notifications")}>`,
      to: [to],
      subject: title,
      html:
        `<h2>${escapeHtml(title)}</h2><p>${escapeHtml(body)}</p>` +
        `<p>You follow this company in Settings → Company Alerts.</p>`,
    }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
}

const rawHandler = async (event) => {
  const headers = corsHeaders(event.headers?.origin || event.headers?.Origin || "");
  const reply = (statusCode, body) => ({
    statusCode,
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };
  if (event.httpMethod !== "POST") return reply(405, { error: "Method Not Allowed. Use POST." });

  try {
    const { event: name, recordId, accessToken } = JSON.parse(event.body || "{}");
    const admin = adminClient();
    const { caller, error: callerError } = await resolveCaller(admin, accessToken);
    if (callerError) return reply(callerError.status, { error: callerError.message });

    const rl = checkRateLimit(`notify-platform-followers:${caller.userId}`, {
      max: 20,
      windowMs: 60 * 1000,
    });
    if (!rl.allowed) return rateLimitedResponse(rl.retryAfterSeconds, headers);

    if (!Object.hasOwn(EVENTS, name) || !recordId) {
      return reply(400, { error: "Unknown event or missing record." });
    }

    const followers = await loadFollowers(admin, caller.companyId, caller.userId);
    if (followers.length === 0) return reply(200, { ok: true });

    const { data: record, error: recErr } = await admin
      .from(EVENTS[name].table)
      .select("*")
      .eq("id", recordId)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    if (recErr) throw new Error(`record lookup failed: ${recErr.message}`);
    if (!record || !EVENTS[name].is(record)) return reply(200, { ok: true });

    let driverName = "";
    if (name === "fleet.assigned") {
      const { data: driver } = await admin
        .from("profiles")
        .select("full_name, email")
        .eq("id", record.assignedTo)
        .maybeSingle();
      driverName = driver?.full_name || driver?.email || "";
    }
    const alert = buildAlert(name, record, caller.companyName, { driverName });

    // One email each, so followers never see one another's address.
    const sends = followers.filter((f) => f.address).map((f) => emailFollower(f.address, alert));
    const pushIds = followers.filter((f) => f.push).map((f) => f.userId);
    if (pushIds.length) {
      sends.push(
        apnsConfigured()
          ? pushToUsers(admin, pushIds, { ...alert, data: { type: "company_alert" } }).then((r) => {
              if (r.errors.length) throw new Error(r.errors.slice(0, 3).join(" | "));
            })
          : Promise.reject(new Error("APNs is not configured.")),
      );
    }
    for (const r of await Promise.allSettled(sends)) {
      if (r.status === "rejected") {
        console.error("notify-platform-followers: send failed:", errorMessage(r.reason));
      }
    }
    return reply(200, { ok: true });
  } catch (err) {
    console.error("notify-platform-followers:", errorMessage(err));
    return reply(500, { error: "Could not send company alerts." });
  }
};

export const handler = withSentry("notify-platform-followers", rawHandler);
