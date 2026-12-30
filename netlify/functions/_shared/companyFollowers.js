// netlify/functions/_shared/companyFollowers.js
//
// Platform admins who follow a company (Settings → Company Alerts, supabase/72 and 74),
// and the one way to tell them something. Used by notify-platform-followers.js for
// things people do in the app, and directly by the scheduled jobs for what they find
// (the Monday low-stock list, reorders waiting, oil changes, AccuLynx out of date).
//
// A follower hears a notification only if they ticked it AND the company sends it on at
// least one channel. The caller works out the company's channels: from Settings →
// Automations where the notification has a row there, otherwise the channels the
// notification always uses for the company's own people.

import { platformFromAddress } from "./tenant.js";
import { apnsConfigured, pushToUsers } from "./pushFanout.js";

const escapeHtml = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

/**
 * Followers who chose at least one of `keys` that the company has on, with the channels
 * to reach each on: the union over the keys they chose. Still-active platform admins
 * only, never `actorId` (whoever did the thing).
 * @returns {Promise<Array<{ userId: string, address: string | null, push: boolean }>>}
 */
export async function loadFollowers(admin, companyId, actorId, keys, channelsByKey) {
  const { data: rows, error } = await admin
    .from("platform_company_alerts")
    .select("user_id, prefs")
    .eq("company_id", companyId);
  if (error) throw new Error(`follower lookup failed: ${error.message}`);

  const wanted = [];
  for (const r of rows || []) {
    if (actorId && r.user_id === actorId) continue;
    let email = false;
    let push = false;
    for (const key of keys) {
      if (r.prefs?.[key] !== true) continue;
      email = email || channelsByKey[key]?.email === true;
      push = push || channelsByKey[key]?.push === true;
    }
    if (email || push) wanted.push({ userId: r.user_id, email, push });
  }
  if (wanted.length === 0) return [];

  const { data: profs, error: profErr } = await admin
    .from("profiles")
    .select("id, email, active, is_platform_admin")
    .in(
      "id",
      wanted.map((w) => w.userId),
    );
  if (profErr) throw new Error(`follower profiles failed: ${profErr.message}`);
  const byId = new Map((profs || []).map((p) => [p.id, p]));
  return wanted.flatMap((w) => {
    const p = byId.get(w.userId);
    if (!p || p.is_platform_admin !== true || p.active === false) return [];
    return [{ userId: w.userId, address: w.email ? p.email : null, push: w.push }];
  });
}

/** One follower, one email, so followers never see one another's address. */
export async function emailFollower(to, { title, body, html }) {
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
        (html || `<h2>${escapeHtml(title)}</h2><p>${escapeHtml(body)}</p>`) +
        `<p style="color:#64748b">You follow this in Settings → Company Alerts.</p>`,
    }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}`);
}

/**
 * Send to the followers. Never throws: a follower who cannot be reached must not stop a
 * job, a ticket or a scheduled run. Returns how many followers were sent to.
 *
 * @param {any} admin  service-role client
 * @param {object} a
 * @param {string} a.companyId
 * @param {string[]} a.keys       followable notification keys this counts as
 * @param {Record<string, {email: boolean, push: boolean}>} a.channelsByKey
 * @param {string} a.title        already starting with the company name
 * @param {string} a.body         plain text, for the push and the plain email
 * @param {string} [a.html]       a richer email, when the members' one is worth sharing
 * @param {string} [a.route]      app page a tap on the push opens
 * @param {string} [a.pushType]   data.type on the push
 * @param {string | null} [a.actorId]
 */
export async function alertFollowers(
  admin,
  { companyId, keys, channelsByKey, title, body, html, route, pushType = "company_alert", actorId },
) {
  try {
    const followers = await loadFollowers(admin, companyId, actorId || null, keys, channelsByKey);
    if (followers.length === 0) return 0;

    const message = { title: String(title).slice(0, 120), body: String(body).slice(0, 240) };
    const sends = followers
      .filter((f) => f.address)
      .map((f) => emailFollower(f.address, { ...message, html }));
    const pushIds = followers.filter((f) => f.push).map((f) => f.userId);
    if (pushIds.length && apnsConfigured()) {
      sends.push(
        pushToUsers(admin, pushIds, {
          ...message,
          data: { type: pushType, ...(route ? { route } : {}) },
        }).then((r) => {
          if (r.errors.length) throw new Error(r.errors.slice(0, 3).join(" | "));
        }),
      );
    }
    for (const r of await Promise.allSettled(sends)) {
      if (r.status === "rejected") {
        console.error("companyFollowers: send failed:", r.reason?.message || r.reason);
      }
    }
    return followers.length;
  } catch (err) {
    console.error("companyFollowers:", err?.message || err);
    return 0;
  }
}
