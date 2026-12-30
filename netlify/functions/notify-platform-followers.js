// netlify/functions/notify-platform-followers.js
//
// Tells the platform admins who follow a company (Settings → Company Alerts, supabase/72
// and 74) that something happened in it.
//
// The browser of whoever did the thing calls this with only an event name and a record
// id. The record is read here, scoped to the caller's own company, and the message is
// written here, so a caller can neither choose the words nor learn who is following:
// the reply is the same whether nobody or ten people were told.
//
// TWO GATES, LIKE EVERY OTHER NOTIFICATION
//
//   1. The company's own Settings → Automations row for the event. Off there (both
//      channels) means no follower hears it; on, it decides email, push or both. 72's
//      version ignored this and kept alerting someone who had switched everything off.
//   2. The follower's own choice for that notification (platform_company_alerts.prefs).

import { adminClient, resolveCaller, corsHeaders, errorMessage } from "./_shared/tenant.js";
import { withSentry } from "./_shared/sentry.js";
import { checkRateLimit, rateLimitedResponse } from "./_shared/rateLimit.js";
import { alertFollowers, loadFollowers } from "./_shared/companyFollowers.js";
import { findLowStockItems } from "./_shared/reorder.js";
import { loadAutomationChannels } from "../../src/shared/utils/automationChannels.js";

// Re-exported for the tests, which predate the move to _shared/companyFollowers.js.
export { loadFollowers };

const URGENT = new Set(["urgent", "high", "critical", "emergency"]);

const oneLine = (v) =>
  (Array.isArray(v) ? v.join(", ") : String(v ?? "")).replace(/\s+/g, " ").trim();

const isUrgent = (r) => URGENT.has(oneLine(r?.urgency).toLowerCase());

// `is` guards against a stale or made-up event: the saved record has to agree with it.
// `keys` are the followable notifications (FOLLOWABLE in notificationCatalog.js) this
// event counts as; a new urgent request is both "filed" and "urgent", as for members.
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
  "maintenance.filed": {
    ...maintEvent("pending", "Maintenance request"),
    keys: (r) =>
      isUrgent(r) ? ["maintenance.filed", "maintenance.urgent"] : ["maintenance.filed"],
  },
  "maintenance.scheduled": maintEvent("scheduled", "Maintenance scheduled"),
  "maintenance.completed": maintEvent("completed", "Maintenance completed"),
  "fleet.assigned": { table: "vehicles", label: "Vehicle assigned", is: (r) => !!r.assignedTo },
  "inventory.low_stock_alert": {
    table: "inventory",
    label: "Low stock",
    is: (r) => findLowStockItems([r]).length > 0,
  },
};

/** The followable notifications one event counts as. */
export function keysFor(event, record) {
  const def = EVENTS[event];
  return def?.keys ? def.keys(record) : [event];
}

/** What the alert says: { title, body }, plain text, company name first. */
export function buildAlert(event, record, companyName, { driverName } = {}) {
  const def = EVENTS[event];
  let label = def.label;
  let parts;
  if (def.table === "jobs") {
    parts = [record.title || record.name || "Untitled job", record.po && `PO ${record.po}`];
    parts.push(record.addr);
  } else if (def.table === "maintenance_requests") {
    if (event === "maintenance.filed" && isUrgent(record)) label = `URGENT ${label.toLowerCase()}`;
    parts = [record.vname || "Unknown vehicle", oneLine(record.type)];
    parts.push(event === "maintenance.scheduled" ? record.scheduled_date : record.notes);
  } else if (def.table === "inventory") {
    const low = findLowStockItems([record])[0];
    const unit = low?.unit ? ` ${low.unit}` : "";
    parts = [
      record.name || "Item",
      low && `${low.on_hand}${unit} left, line ${low.alert_level}${unit}`,
    ];
  } else {
    parts = [record.name || "Vehicle", driverName && `now assigned to ${driverName}`];
  }
  return {
    title: `${oneLine(companyName)}: ${label}`.slice(0, 120),
    body: parts.map(oneLine).filter(Boolean).join(" · ").slice(0, 240),
  };
}

/**
 * The channels the company has on for each of `keys`, as { key: { email, push } }.
 * A key whose group or row does not exist comes back off.
 */
export async function companyChannels(admin, companyId, keys) {
  const entries = await Promise.all(
    keys.map(async (key) => {
      const [group, ...rest] = key.split(".");
      return [key, await loadAutomationChannels(admin, companyId, group, rest.join("."))];
    }),
  );
  return Object.fromEntries(entries);
}

const ROUTES = {
  jobs: "/buildjobs",
  maintenance_requests: "/requests",
  vehicles: "/fleet",
  inventory: "/inventory",
};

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
    const def = EVENTS[name];

    const { data: record, error: recErr } = await admin
      .from(def.table)
      .select("*")
      .eq("id", recordId)
      .eq("company_id", caller.companyId)
      .maybeSingle();
    if (recErr) throw new Error(`record lookup failed: ${recErr.message}`);
    if (!record || !def.is(record)) return reply(200, { ok: true });

    const keys = keysFor(name, record);
    const channelsByKey = await companyChannels(admin, caller.companyId, keys);
    if (!keys.some((k) => channelsByKey[k].email || channelsByKey[k].push)) {
      return reply(200, { ok: true });
    }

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

    await alertFollowers(admin, {
      companyId: caller.companyId,
      keys,
      channelsByKey,
      ...alert,
      route: ROUTES[def.table],
      actorId: caller.userId,
    });
    return reply(200, { ok: true });
  } catch (err) {
    console.error("notify-platform-followers:", errorMessage(err));
    return reply(500, { error: "Could not send company alerts." });
  }
};

export const handler = withSentry("notify-platform-followers", rawHandler);
