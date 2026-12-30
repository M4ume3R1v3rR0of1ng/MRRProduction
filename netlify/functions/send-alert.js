// netlify/functions/send-alert.js
// Low-stock alert, by email and/or phone push. Runs on Netlify's servers, never in the browser.
//
// The browser decides WHO (lowStockAlerts.js: the right roles, with their own switch on)
// and calls this once per person. This decides HOW, from the company's Settings →
// Automations → Inventory → "Low stock, right away" switches.

import { Resend } from "resend";
import {
  adminClient,
  resolveCaller,
  corsHeaders,
  platformFromAddress,
  companyMemberEmails,
} from "./_shared/tenant.js";
import { withSentry } from "./_shared/sentry.js";
import { checkRateLimit, rateLimitedResponse } from "./_shared/rateLimit.js";
import { apnsConfigured, pushToUsers } from "./_shared/pushFanout.js";
import { loadInventoryChannels } from "../../src/shared/utils/inventoryAlertChannels.js";

/** What the push says: a lock-screen line, not the email. */
export function buildLowStockPush({ itemName, currentStock, unit, alertThreshold }) {
  const u = unit ? ` ${unit}` : "";
  return {
    title: `Low stock: ${String(itemName || "an item")}`.slice(0, 120),
    body: `${currentStock ?? "?"}${u} left, below the low-stock line of ${alertThreshold ?? "?"}${u}.`.slice(
      0,
      240,
    ),
  };
}

// The member's user id, for their registered phones. Null if none matches.
async function memberIdByEmail(admin, companyId, email) {
  const { data: mems } = await admin
    .from("memberships")
    .select("user_id")
    .eq("company_id", companyId)
    .eq("active", true);
  const ids = (mems || []).map((m) => m.user_id);
  if (ids.length === 0) return null;
  const { data: profs } = await admin.from("profiles").select("id, email").in("id", ids);
  const hit = (profs || []).find(
    (p) =>
      String(p.email || "")
        .trim()
        .toLowerCase() === email,
  );
  return hit?.id || null;
}

// alerts@<verified platform domain> — shares the domain with send-email, keeps its own
// local part. See platformFromAddress in _shared/tenant.js.
const MAIL_FROM = platformFromAddress("alerts");

function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const rawHandler = async (event) => {
  const headers = corsHeaders(event.headers?.origin || event.headers?.Origin || "");

  if (event.httpMethod === "OPTIONS") return { statusCode: 204, headers, body: "" };
  if (event.httpMethod !== "POST") {
    return { statusCode: 405, headers, body: JSON.stringify({ error: "Method Not Allowed" }) };
  }

  try {
    const { email, itemName, currentStock, unit, alertThreshold, accessToken } = JSON.parse(
      event.body || "{}",
    );

    // Require a verified, active session in a paid-up company — this previously
    // accepted any unauthenticated request and sent from a verified company domain.
    const admin = adminClient();
    const { caller, error: callerError } = await resolveCaller(admin, accessToken);
    if (callerError) {
      return {
        statusCode: callerError.status,
        headers,
        body: JSON.stringify({ error: callerError.message }),
      };
    }

    // Same domain and the same reason as send-email. A low-stock alert fires
    // from a person crossing a threshold, not in bursts.
    const rl = checkRateLimit(`send-alert:${caller.userId}`, {
      max: 20,
      windowMs: 60 * 1000,
    });
    if (!rl.allowed) return rateLimitedResponse(rl.retryAfterSeconds, headers);

    if (!email) {
      return {
        statusCode: 400,
        headers,
        body: JSON.stringify({ error: "Missing recipient email." }),
      };
    }

    // Fence the relay: only alert an address that belongs to an active member of the
    // caller's company, so this can't be used to send from our domain to outsiders.
    const recipient = String(email).trim().toLowerCase();
    const allowed = await companyMemberEmails(admin, caller.companyId);
    if (!allowed.has(recipient)) {
      return {
        statusCode: 403,
        headers,
        body: JSON.stringify({ error: "Recipient must be a member of your company." }),
      };
    }

    const channels = await loadInventoryChannels(admin, caller.companyId, "low_stock_alert");
    if (!channels.email && !channels.push) {
      return { statusCode: 200, headers, body: JSON.stringify({ success: true, skipped: "off" }) };
    }

    // Push first and never fatal: a phone that cannot be reached must not stop the email.
    let pushed = 0;
    if (channels.push && apnsConfigured()) {
      try {
        const userId = await memberIdByEmail(admin, caller.companyId, recipient);
        if (userId) {
          const r = await pushToUsers(admin, [userId], {
            ...buildLowStockPush({ itemName, currentStock, unit, alertThreshold }),
            data: { type: "automation", route: "/inventory" },
          });
          pushed = r.delivered;
          if (r.errors.length)
            console.error("send-alert: push failed:", r.errors.slice(0, 3).join(" | "));
        }
      } catch (err) {
        console.error("send-alert: push failed:", err?.message || err);
      }
    }
    if (!channels.email) {
      return { statusCode: 200, headers, body: JSON.stringify({ success: true, pushed }) };
    }

    const resend = new Resend(process.env.RESEND_API_KEY);

    const safeItemName = escapeHtml(itemName);
    const data = await resend.emails.send({
      from: `${caller.companyName} Alerts <${MAIL_FROM}>`,
      to: recipient,
      subject: `Low Stock Alert — ${itemName}`,
      html: `
        <h2>Inventory Item Running Low</h2>
        <p><strong>Company:</strong> ${escapeHtml(caller.companyName)}</p>
        <p><strong>Item:</strong> ${safeItemName}</p>
        <p><strong>Current Stock:</strong> ${escapeHtml(currentStock)} ${escapeHtml(unit)}</p>
        <p><strong>Alert Threshold:</strong> ${escapeHtml(alertThreshold)} ${escapeHtml(unit)}</p>
        <p>Please log into the portal to place a reorder.</p>
      `,
    });

    return { statusCode: 200, headers, body: JSON.stringify({ success: true, data, pushed }) };
  } catch (error) {
    return { statusCode: 500, headers, body: JSON.stringify({ error: error.message }) };
  }
};

export const handler = withSentry("send-alert", rawHandler);
