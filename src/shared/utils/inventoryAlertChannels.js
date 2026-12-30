// src/shared/utils/inventoryAlertChannels.js
//
// Email and phone push switches for the Inventory rows of Settings → Automations, read
// by the servers that send them (netlify/functions/send-alert.js for the instant alert,
// anvil-lowstock-notice.js for the Monday list).
//
// Plain module, no imports, for the same reason as notificationCatalog.js: the Netlify
// functions import it by relative path, and automations.js pulls in icon components.
// The defaults here must match the Inventory entries in automations.js;
// inventoryAlertChannels.test.js fails if they drift.

export const INVENTORY_SETTINGS_KEY = "inventory_notifications";

/** Email defaults ON (both emailed before the switches existed); push defaults off. */
export const INVENTORY_EMAIL_DEFAULTS = { low_stock_alert: true, low_stock_digest: true };

/**
 * { email, push } for one inventory automation, from the stored settings value (a JSON
 * string or an object; missing or unreadable means the defaults).
 * @param {unknown} stored
 * @param {"low_stock_alert" | "low_stock_digest"} key
 */
export function inventoryChannels(stored, key) {
  let prefs = stored;
  if (typeof prefs === "string") {
    try {
      prefs = JSON.parse(prefs);
    } catch {
      prefs = null;
    }
  }
  if (!prefs || typeof prefs !== "object") prefs = {};
  const email =
    typeof prefs[key] === "boolean" ? prefs[key] : INVENTORY_EMAIL_DEFAULTS[key] === true;
  return { email, push: prefs[`${key}_push`] === true };
}

/**
 * Read one company's switches with the service-role client. A failed read falls back to
 * the defaults (email on, push off), which is how these alerts worked before.
 */
export async function loadInventoryChannels(admin, companyId, key) {
  const { data, error } = await admin
    .from("settings")
    .select("value")
    .eq("company_id", companyId)
    .eq("key", INVENTORY_SETTINGS_KEY)
    .maybeSingle();
  if (error) {
    console.warn(`inventory_notifications unreadable for ${companyId}:`, error.message);
    return inventoryChannels(null, key);
  }
  return inventoryChannels(data?.value, key);
}
