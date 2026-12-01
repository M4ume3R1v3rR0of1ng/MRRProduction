// netlify/functions/send-push.js
//
// Phone push for the Settings → Automations rows that have Push switched on: a job
// moving, a maintenance ticket, a vehicle handed over, a Team Chat mention. The app
// has already decided who to tell (the same people the email goes to); this turns
// their addresses into the iPhones they have registered and sends through APNs.
//
// Guarded the same way as send-email.js: a signed-in caller, 20 requests a minute,
// at most 10 recipients a request, and every recipient must be an active member of
// the caller's company. A missing APNs setup is a quiet no-op, not an error, so an
// automation's email still goes out on a server that cannot push yet.

import { adminClient, resolveCaller, corsHeaders, errorMessage } from "./_shared/tenant.js";
import { withSentry } from "./_shared/sentry.js";
import { checkRateLimit, rateLimitedResponse } from "./_shared/rateLimit.js";
import { apnsConfigured, pushToUsers } from "./_shared/pushFanout.js";

const MAX_TITLE = 120;
const MAX_BODY = 240;

// Only in-app paths, so a push can never be used to send someone off-site.
export function cleanRoute(route) {
  return typeof route === "string" && /^\/[a-z-]*(\?[\w=&%-]*)?$/i.test(route) ? route : null;
}

// Active members of the company whose email is in `emails`, as { email: userId }.
async function memberIdsByEmail(admin, companyId, emails) {
  const { data: mems } = await admin
    .from("memberships")
    .select("user_id")
    .eq("company_id", companyId)
    .eq("active", true);
  const ids = (mems || []).map((m) => m.user_id);
  if (ids.length === 0) return new Map();
  const { data: profs } = await admin.from("profiles").select("id, email").in("id", ids);
  const wanted = new Set(emails);
  const map = new Map();
  for (const p of profs || []) {
    const email = String(p.email || "")
      .trim()
      .toLowerCase();
    if (email && wanted.has(email)) map.set(email, p.id);
  }
  return map;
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
    const { to, title, body, route, accessToken } = JSON.parse(event.body || "{}");

    const admin = adminClient();
    const { caller, error: callerError } = await resolveCaller(admin, accessToken);
    if (callerError) return reply(callerError.status, { error: callerError.message });

    const rl = checkRateLimit(`send-push:${caller.userId}`, { max: 20, windowMs: 60 * 1000 });
    if (!rl.allowed) return rateLimitedResponse(rl.retryAfterSeconds, headers);

    const recipients = [
      ...new Set(
        (Array.isArray(to) ? to : [to])
          .map((r) =>
            String(r || "")
              .trim()
              .toLowerCase(),
          )
          .filter(Boolean),
      ),
    ];
    const cleanTitle = String(title || "")
      .trim()
      .slice(0, MAX_TITLE);
    const cleanBody = String(body || "")
      .trim()
      .slice(0, MAX_BODY);
    if (recipients.length === 0 || !cleanTitle) {
      return reply(400, { error: "Missing required fields: 'to' or 'title'." });
    }
    if (recipients.length > 10) return reply(429, { error: "Too many recipients in one request." });

    const byEmail = await memberIdsByEmail(admin, caller.companyId, recipients);
    if (recipients.some((r) => !byEmail.has(r))) {
      return reply(403, { error: "Recipients must be members of your company." });
    }

    if (!apnsConfigured()) return reply(200, { pushed: 0, skipped: "APNs is not configured." });

    const result = await pushToUsers(admin, [...byEmail.values()], {
      title: cleanTitle,
      body: cleanBody,
      data: { type: "automation", ...(cleanRoute(route) ? { route: cleanRoute(route) } : {}) },
    });
    if (result.errors.length) {
      console.error("send-push: some pushes failed:", result.errors.slice(0, 5).join(" | "));
    }
    return reply(200, {
      pushed: result.delivered,
      devices: result.devices,
      pruned: result.pruned,
      ...(result.errors.length ? { errors: result.errors.slice(0, 5) } : {}),
    });
  } catch (err) {
    return reply(500, { error: errorMessage(err) });
  }
};

export const handler = withSentry("send-push", rawHandler);
