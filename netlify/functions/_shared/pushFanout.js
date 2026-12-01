// netlify/functions/_shared/pushFanout.js
//
// Push one message to every iPhone registered to a set of users, pruning the device
// tokens Apple says are dead. Used by send-push.js for the Settings → Automations
// pushes. The nightly oil and training notices keep their own copy of this loop.

import { sendPush, isDeadTokenResponse } from "./apns.js";

const APNS_VARS = ["APNS_KEY", "APNS_KEY_ID", "APNS_TEAM_ID", "APNS_BUNDLE_ID"];

/** True once every variable sendPush needs is set. */
export function apnsConfigured(env = process.env) {
  return APNS_VARS.every((name) => !!env[name]);
}

/**
 * @returns {Promise<{ devices: number, delivered: number, pruned: number, errors: string[] }>}
 */
export async function pushToUsers(admin, userIds, message, { send = sendPush } = {}) {
  const ids = [...new Set((userIds || []).filter(Boolean))];
  const out = { devices: 0, delivered: 0, pruned: 0, errors: [] };
  if (ids.length === 0) return out;

  const { data: rows, error } = await admin
    .from("device_push_tokens")
    .select("token")
    .in("user_id", ids);
  if (error) {
    out.errors.push(`token lookup failed: ${error.message}`);
    return out;
  }
  const tokens = [...new Set((rows || []).map((r) => r.token).filter(Boolean))];
  out.devices = tokens.length;

  const dead = [];
  await Promise.all(
    tokens.map(async (token) => {
      try {
        const r = await send(token, message);
        if (r.ok) out.delivered += 1;
        else if (isDeadTokenResponse(r)) dead.push(token);
        else out.errors.push(`APNs ${r.statusCode} ${r.reason || ""}`.trim());
      } catch (err) {
        out.errors.push(err?.message || String(err));
      }
    }),
  );

  if (dead.length) {
    await admin.from("device_push_tokens").delete().in("token", dead);
    out.pruned = dead.length;
  }
  return out;
}
