// src/shared/utils/notificationCatalog.js
//
// EVERY NOTIFICATION A PERSON CAN RECEIVE, with an on/off switch per person.
//
// Two layers decide whether someone hears about something:
//
//   1. The company switch (Settings → Automations), where one exists. Off there means
//      nobody gets it. That layer is unchanged by this file.
//   2. The PERSON switch, stored in notification_prefs (supabase/70) and set only by an
//      admin from Settings → Users → Notifications. Off there means this one person is
//      skipped, on every channel the notification uses (email, push, chat message).
//
// A person with no saved row gets each entry's `default`. Everything defaults ON except
// the instant low-stock email, which was opt-in from the Profile page before this
// existed; supabase/70 copies those opt-ins across so nobody's alerts change.
//
// Plain module, no imports: the Netlify functions import it by relative path, the same
// way they import accuLynxPayload.js, so the browser and the cron jobs read one list.

/**
 * @typedef {Object} NotificationDef
 * @property {string} key       Stored in notification_prefs.prefs. Never rename one: a
 *                              saved "off" would silently turn back on.
 * @property {string} group     For grouping on screen.
 * @property {string} label
 * @property {string} desc      Says "Notify" when the company can turn on email and push
 *                              for it in Settings → Automations, "Email" when email is
 *                              the only channel it has.
 * @property {boolean} default
 */

/** @type {NotificationDef[]} */
export const NOTIFICATIONS = [
  // Jobs (company switch: Automations → Jobs)
  {
    key: "jobs.approved",
    group: "Jobs",
    label: "Job approved",
    desc: "Notify when one of their jobs is approved.",
    default: true,
  },
  {
    key: "jobs.active",
    group: "Jobs",
    label: "Materials pulled",
    desc: "Notify when materials are pulled for one of their jobs.",
    default: true,
  },
  {
    key: "jobs.completed",
    group: "Jobs",
    label: "Job completed",
    desc: "Notify when one of their jobs is completed.",
    default: true,
  },
  {
    key: "jobs.closed",
    group: "Jobs",
    label: "Job closed",
    desc: "Notify when one of their jobs is closed.",
    default: true,
  },
  {
    key: "jobs.acculynx_correction",
    group: "Jobs",
    label: "AccuLynx out of date",
    desc: "Email when a material correction leaves a job's AccuLynx cost out of date.",
    default: true,
  },

  // Maintenance (company switch: Automations → Maintenance)
  {
    key: "maintenance.filed",
    group: "Maintenance",
    label: "Request filed",
    desc: "Notify when a new maintenance request comes in.",
    default: true,
  },
  {
    key: "maintenance.urgent",
    group: "Maintenance",
    label: "Urgent request filed",
    desc: "Notify when an urgent maintenance request comes in.",
    default: true,
  },
  {
    key: "maintenance.scheduled",
    group: "Maintenance",
    label: "Request scheduled",
    desc: "Notify when their request is scheduled.",
    default: true,
  },
  {
    key: "maintenance.completed",
    group: "Maintenance",
    label: "Request completed",
    desc: "Notify when their request is completed.",
    default: true,
  },

  // Fleet
  {
    key: "fleet.assigned",
    group: "Fleet",
    label: "Vehicle assigned",
    desc: "Notify when a truck or trailer is put in their name.",
    default: true,
  },
  {
    key: "fleet.oil_due",
    group: "Fleet",
    label: "Oil change due",
    desc: "Push, email and A.N.V.I.L. message when a truck they drive or manage is coming due or overdue.",
    default: true,
  },

  // Inventory
  {
    key: "inventory.low_stock_alert",
    group: "Inventory",
    label: "Low stock, right away",
    desc: "Email the moment an item drops below its alert line. Managers, coordinators and warehouse only.",
    default: false,
  },
  {
    key: "inventory.low_stock_digest",
    group: "Inventory",
    label: "Monday low-stock email",
    desc: "Weekly list of items at or below their line, for people who edit inventory.",
    default: true,
  },
  {
    key: "inventory.reorder_waiting",
    group: "Inventory",
    label: "Reorder waiting",
    desc: "Email when A.N.V.I.L. has drafted reorders waiting for approval (Anvil Pro).",
    default: true,
  },

  // Everyone
  {
    key: "chat.mentioned",
    group: "Team Chat",
    label: "Mentioned in chat",
    desc: "Notify when someone @mentions them in Team Chat.",
    default: true,
  },
  {
    key: "training.due",
    group: "Training",
    label: "Training due",
    desc: "Push, email and A.N.V.I.L. message when assigned training is due soon or overdue.",
    default: true,
  },
  {
    key: "anvil.morning_briefing",
    group: "A.N.V.I.L.",
    label: "Morning briefing",
    desc: "A.N.V.I.L.'s 7am weekday message about their day.",
    default: true,
  },
  {
    key: "anvil.end_of_day_recap",
    group: "A.N.V.I.L.",
    label: "End-of-day recap",
    desc: "A.N.V.I.L.'s 5pm weekday message about what got done.",
    default: true,
  },
];

const BY_KEY = new Map(NOTIFICATIONS.map((n) => [n.key, n]));

/**
 * Does this person want this notification? `prefs` is their saved
 * notification_prefs.prefs blob, or null/undefined when nothing was ever saved.
 * An unknown key is allowed (fail open): a sender wired to a key someone mistyped
 * should keep sending, not go quiet with nobody noticing.
 * @param {Record<string, boolean> | null | undefined} prefs
 * @param {string} key
 */
export function wantsNotification(prefs, key) {
  const saved = prefs?.[key];
  if (typeof saved === "boolean") return saved;
  return BY_KEY.get(key)?.default ?? true;
}

/**
 * Keep the people who want `key`. `prefsByUser` maps a user id to their saved blob;
 * `idOf` reads the id off each person (users in the browser carry `id`, roster
 * entries on the server carry `userId`).
 * @template T
 * @param {T[]} people
 * @param {string} key
 * @param {Record<string, Record<string, boolean>> | Map<string, Record<string, boolean>>} prefsByUser
 * @param {(p: T) => string | null | undefined} [idOf]
 * @returns {T[]}
 */
export function keepWanting(people, key, prefsByUser, idOf = (p) => p?.id ?? p?.userId) {
  const get = (id) =>
    prefsByUser instanceof Map ? prefsByUser.get(String(id)) : prefsByUser?.[String(id)];
  return (people || []).filter((p) => {
    const id = idOf(p);
    return !id || wantsNotification(get(id), key);
  });
}

/** Save shape: only the switches that differ from the default, so new defaults apply. */
export function serializeNotificationPrefs(form) {
  const out = {};
  for (const n of NOTIFICATIONS) {
    const on = form?.[n.key];
    if (typeof on === "boolean" && on !== n.default) out[n.key] = on;
  }
  return out;
}

/** Every switch resolved to true/false, for the editing screen. */
export function resolveNotificationPrefs(prefs) {
  return Object.fromEntries(NOTIFICATIONS.map((n) => [n.key, wantsNotification(prefs, n.key)]));
}
