// src/shared/utils/inventoryAlertChannels.js
//
// The Inventory rows of Settings → Automations, for the servers that send them
// (netlify/functions/send-alert.js for the instant alert, anvil-lowstock-notice.js for
// the Monday list). A thin wrapper over automationChannels.js, which reads every group.

import {
  AUTOMATION_SETTINGS_KEYS,
  EMAIL_ON_BY_DEFAULT,
  automationChannels,
  loadAutomationChannels,
} from "./automationChannels.js";

export const INVENTORY_SETTINGS_KEY = AUTOMATION_SETTINGS_KEYS.inventory;

/** Email defaults ON (both emailed before the switches existed); push defaults off. */
export const INVENTORY_EMAIL_DEFAULTS = Object.fromEntries(
  EMAIL_ON_BY_DEFAULT.inventory.map((k) => [k, true]),
);

/**
 * @param {unknown} stored
 * @param {"low_stock_alert" | "low_stock_digest"} key
 */
export function inventoryChannels(stored, key) {
  return automationChannels(stored, "inventory", key);
}

export function loadInventoryChannels(admin, companyId, key) {
  return loadAutomationChannels(admin, companyId, "inventory", key);
}
