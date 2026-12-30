import { describe, it, expect } from "vitest";
import {
  INVENTORY_EMAIL_DEFAULTS,
  INVENTORY_SETTINGS_KEY,
  inventoryChannels,
  loadInventoryChannels,
} from "./inventoryAlertChannels.js";
import { automationsForGroup, groupById } from "./automations.js";

describe("inventory alert channels", () => {
  it("agrees with the Inventory rows in Settings → Automations", () => {
    expect(groupById("inventory").settingsKey).toBe(INVENTORY_SETTINGS_KEY);
    const rows = automationsForGroup("inventory");
    expect(Object.fromEntries(rows.map((a) => [a.key, a.default]))).toEqual(
      INVENTORY_EMAIL_DEFAULTS,
    );
  });

  it("emails and does not push when the company never saved the switches", () => {
    expect(inventoryChannels(null, "low_stock_alert")).toEqual({ email: true, push: false });
    expect(inventoryChannels(undefined, "low_stock_digest")).toEqual({ email: true, push: false });
    expect(inventoryChannels("not json", "low_stock_alert")).toEqual({ email: true, push: false });
  });

  it("reads the saved switches, as a JSON string or an object", () => {
    const saved = { low_stock_alert: false, low_stock_alert_push: true, low_stock_digest: true };
    expect(inventoryChannels(JSON.stringify(saved), "low_stock_alert")).toEqual({
      email: false,
      push: true,
    });
    expect(inventoryChannels(saved, "low_stock_digest")).toEqual({ email: true, push: false });
  });

  it("falls back to the defaults when the settings row cannot be read", async () => {
    const chain = {
      select: () => chain,
      eq: () => chain,
      maybeSingle: async () => ({ data: null, error: { message: "boom" } }),
    };
    const admin = { from: () => chain };
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await loadInventoryChannels(admin, "c1", "low_stock_alert")).toEqual({
        email: true,
        push: false,
      });
    } finally {
      console.warn = warn;
    }
  });
});
