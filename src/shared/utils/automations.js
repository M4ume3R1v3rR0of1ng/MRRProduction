// src/shared/utils/automations.js
import { HardHat, MessageSquare, Package, Truck, Wrench } from "lucide-react";
//
// One registry for every automatic email the app sends. Settings → Automations renders
// straight off this list, so adding an automation is a single entry here plus a call to
// the matching notify* helper at the point the event happens. Before this existed, the
// four job toggles were hardcoded in three places (the row list, the save handler, and
// the defaults), which is why maintenance never got the same treatment.
//
// Storage stays split by group: each group owns one settings row, keyed by `settingsKey`
// and holding a flat { [automationKey]: boolean } blob. Jobs keep the exact
// settings(key='job_notifications') shape they already had in the database, so nothing
// needs backfilling and no saved preference resets.

export const AUTOMATION_GROUPS = [
  {
    id: "jobs",
    label: "Jobs",
    icon: HardHat,
    settingsKey: "job_notifications",
    blurb:
      "Email the assigned site supervisor when one of their jobs changes status. A job with no assigned supervisor, or one without an email on file, is skipped silently.",
  },
  {
    id: "maintenance",
    label: "Maintenance",
    icon: Wrench,
    settingsKey: "maintenance_notifications",
    blurb:
      "Email the shop when a request comes in, and both the person who filed it and the truck's assigned driver when their ticket moves. New requests go to everyone holding the Manage Requests permission (Warehouse Managers, Coordinators and Admins by default).",
  },
  {
    id: "fleet",
    label: "Fleet",
    icon: Truck,
    settingsKey: "fleet_notifications",
    blurb:
      "Email a driver about the truck they have been given. A vehicle with no driver on it, or a driver without an email on file, is skipped silently.",
  },
  {
    id: "inventory",
    label: "Inventory",
    icon: Package,
    settingsKey: "inventory_notifications",
    blurb:
      "Tell people when stock runs low. Who gets each one is set per person (Profile, or Users → Notifications); these switches choose email, phone push or both for the whole company.",
  },
  {
    id: "chat",
    label: "Team Chat",
    icon: MessageSquare,
    settingsKey: "chat_notifications",
    blurb:
      "Email someone when they are named directly in Team Chat. Only new mentions send, so correcting a typo in a message does not email anyone a second time.",
  },
];

// `key` is unique WITHIN a group, not globally — jobs and maintenance both have a
// "completed" automation and they are stored under different settings rows.
export const AUTOMATIONS = [
  // ── Jobs ──
  // `approved` defaults ON because an approval email already fired unconditionally
  // before the toggles existed; defaulting it off would silently stop a notification
  // people rely on. Everything else defaults OFF: turning on new outbound email is a
  // deliberate admin choice, not a surprise.
  {
    group: "jobs",
    key: "approved",
    label: "Approved",
    desc: "A draft is approved and assigned, and the supervisor gets the go-ahead.",
    recipient: "Assigned site supervisor",
    default: true,
  },
  {
    group: "jobs",
    key: "active",
    label: "Materials pulled",
    desc: "Inventory is pulled and the job goes active.",
    recipient: "Assigned site supervisor",
    default: false,
  },
  {
    group: "jobs",
    key: "completed",
    label: "Completed",
    desc: "Unused stock is returned and the job is marked done.",
    recipient: "Assigned site supervisor",
    default: false,
  },
  {
    group: "jobs",
    key: "closed",
    label: "Closed",
    desc: "The job is closed out and archived.",
    recipient: "Assigned site supervisor",
    default: false,
  },

  // ── Maintenance ──
  // All default OFF. Nothing in this group emailed anyone before, so there is no
  // existing behaviour to preserve and every one of these is genuinely new outbound mail.
  {
    group: "maintenance",
    key: "filed",
    label: "Request filed",
    desc: "Someone reports a problem with a truck or trailer. Covers every new request, whatever its urgency.",
    recipient: "Everyone with Manage Requests",
    default: false,
  },
  {
    group: "maintenance",
    key: "urgent",
    label: "Urgent request filed",
    desc: "A request comes in flagged urgent (safety concern or vehicle down). Independent of the row above, so you can page the shop on urgent tickets only.",
    recipient: "Everyone with Manage Requests",
    default: false,
  },
  {
    group: "maintenance",
    key: "scheduled",
    label: "Request scheduled",
    desc: "The shop approves a ticket and books a date for it.",
    recipient: "Whoever filed it, and the truck's driver",
    default: false,
  },
  {
    group: "maintenance",
    key: "completed",
    label: "Request completed",
    desc: "The work is finished and the ticket is closed out.",
    recipient: "Whoever filed it, and the truck's driver",
    default: false,
  },

  // ── Fleet ──
  // Defaults OFF for the same reason as the maintenance group: nothing here emailed
  // anyone before, so there is no existing behaviour to preserve.
  {
    group: "fleet",
    key: "assigned",
    label: "Vehicle assigned",
    desc: "A truck or trailer is put in someone's name, so they know which one is theirs without being told in person.",
    recipient: "The driver being assigned",
    default: false,
  },

  // ── Inventory ──
  // Email defaults ON for both: each emailed before this group existed, and defaulting
  // them off would silently stop alerts people rely on. Push defaults off, as everywhere.
  // Sent by the servers (send-alert.js, anvil-lowstock-notice.js), which read these
  // through inventoryAlertChannels.js because they cannot import this file.
  {
    group: "inventory",
    key: "low_stock_alert",
    label: "Low stock, right away",
    desc: "An item drops below its low-stock line, from a pull, a count or an adjustment.",
    recipient: "Admins, managers, coordinators and warehouse with it switched on",
    default: true,
  },
  {
    group: "inventory",
    key: "low_stock_digest",
    label: "Monday low-stock list",
    desc: "Every Monday morning, the items at or below their line. Not sent when A.N.V.I.L. Pro reorders are on, since those cover it.",
    recipient: "Everyone who can edit inventory",
    default: true,
  },

  // ── Team Chat ──
  // Off by default like the two groups above. Chat is chattier than tickets or
  // assignments, so this is the one most worth leaving off until a shop asks for it.
  {
    group: "chat",
    key: "mentioned",
    label: "Mentioned in chat",
    desc: "Someone types @their name in Team Chat. One email per mention, sent immediately; editing a message only emails people the edit newly named.",
    recipient: "Whoever was mentioned",
    default: false,
  },
];

export function automationsForGroup(groupId) {
  return AUTOMATIONS.filter((a) => a.group === groupId);
}

export function groupById(groupId) {
  return AUTOMATION_GROUPS.find((g) => g.id === groupId) || null;
}

// The all-defaults blob for one group, used as initial state and as the base every
// stored value is merged onto. A group that has never been saved, or a key added to the
// registry after a company last saved, both resolve to the registry default rather than
// to undefined.
//
// Each automation has two switches: email under its own key (the shape every saved row
// already has, so nothing resets) and phone push under `<key>_push`. Push defaults OFF
// everywhere: buzzing people's phones is the admin's call to make.
export function defaultPrefs(groupId) {
  return Object.fromEntries(
    automationsForGroup(groupId).flatMap((a) => [
      [a.key, a.default],
      [pushKey(a.key), false],
    ]),
  );
}

export function pushKey(key) {
  return `${key}_push`;
}

/** { email, push } for one automation, from a group's saved prefs. */
export function channelsFor(prefs, key) {
  return { email: prefs?.[key] === true, push: prefs?.[pushKey(key)] === true };
}

/**
 * The push half of a group's prefs, keyed like the email half ({ filed: true, ... }),
 * so code that picks an event from prefs can run once per channel.
 */
export function pushView(prefs) {
  const out = {};
  for (const [k, v] of Object.entries(prefs || {})) {
    if (k.endsWith("_push")) out[k.slice(0, -5)] = v;
  }
  return out;
}

// Stored value → the prefs object the notify helpers read. Unknown keys in the stored
// blob are dropped, so a renamed or removed automation can't keep firing.
export function mergePrefs(groupId, stored) {
  const base = defaultPrefs(groupId);
  if (!stored || typeof stored !== "object") return base;
  for (const key of Object.keys(base)) {
    if (typeof stored[key] === "boolean") base[key] = stored[key];
  }
  return base;
}

// Form state → what gets written back. Coerces to real booleans and drops anything the
// registry doesn't define.
export function serializePrefs(groupId, form) {
  return Object.fromEntries(
    automationsForGroup(groupId).flatMap((a) => [
      [a.key, !!(form && form[a.key])],
      [pushKey(a.key), !!(form && form[pushKey(a.key)])],
    ]),
  );
}
