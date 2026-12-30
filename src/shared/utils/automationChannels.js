// src/shared/utils/automationChannels.js
//
// The email and phone push switches of Settings → Automations, readable from the
// Netlify functions. Each group stores one settings row (key = its settingsKey) holding
// { [key]: emailOn, [key + "_push"]: pushOn }.
//
// Plain module, no imports, for the same reason as notificationCatalog.js: the functions
// import it by relative path, and automations.js pulls in icon components. The settings
// keys and email defaults below must match automations.js; automationChannels.test.js
// fails if they drift.

export const AUTOMATION_SETTINGS_KEYS = {
  jobs: "job_notifications",
  maintenance: "maintenance_notifications",
  fleet: "fleet_notifications",
  chat: "chat_notifications",
  inventory: "inventory_notifications",
};

/** Rows whose EMAIL defaults on (they emailed before their switch existed). Push never does. */
export const EMAIL_ON_BY_DEFAULT = {
  jobs: ["approved"],
  inventory: ["low_stock_alert", "low_stock_digest"],
};

function parse(stored) {
  let prefs = stored;
  if (typeof prefs === "string") {
    try {
      prefs = JSON.parse(prefs);
    } catch {
      prefs = null;
    }
  }
  return prefs && typeof prefs === "object" ? prefs : {};
}

/**
 * { email, push } for one automation, from its group's stored settings value (a JSON
 * string or an object; missing or unreadable means the defaults).
 * @param {unknown} stored
 * @param {string} group
 * @param {string} key
 */
export function automationChannels(stored, group, key) {
  const prefs = parse(stored);
  const email =
    typeof prefs[key] === "boolean" ? prefs[key] : (EMAIL_ON_BY_DEFAULT[group] || []).includes(key);
  return { email, push: prefs[`${key}_push`] === true };
}

/**
 * Read one company's switches for one automation with the service-role client. A failed
 * read falls back to the defaults.
 */
export async function loadAutomationChannels(admin, companyId, group, key) {
  const settingsKey = AUTOMATION_SETTINGS_KEYS[group];
  if (!settingsKey) return { email: false, push: false };
  const { data, error } = await admin
    .from("settings")
    .select("value")
    .eq("company_id", companyId)
    .eq("key", settingsKey)
    .maybeSingle();
  if (error) {
    console.warn(`${settingsKey} unreadable for ${companyId}:`, error.message);
    return automationChannels(null, group, key);
  }
  return automationChannels(data?.value, group, key);
}
