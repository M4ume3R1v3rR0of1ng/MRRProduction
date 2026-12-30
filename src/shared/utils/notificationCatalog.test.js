import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  NOTIFICATIONS,
  DEFAULT_REQUIRED,
  canReceive,
  notificationsFor,
  requiredKeys,
  wantsNotification,
  keepWanting,
  serializeNotificationPrefs,
  resolveNotificationPrefs,
} from "./notificationCatalog.js";
import { AUTOMATIONS } from "./automations.js";

describe("notification catalog", () => {
  it("has unique keys", () => {
    const keys = NOTIFICATIONS.map((n) => n.key);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("gives every company automation a per-person switch", () => {
    const keys = new Set(NOTIFICATIONS.map((n) => n.key));
    const missing = AUTOMATIONS.map((a) => `${a.group}.${a.key}`).filter((k) => !keys.has(k));
    expect(missing).toEqual([]);
  });

  it("defaults everything on except the old opt-in low-stock email", () => {
    const off = NOTIFICATIONS.filter((n) => !n.default).map((n) => n.key);
    expect(off).toEqual(["inventory.low_stock_alert"]);
  });
});

describe("wantsNotification", () => {
  it("uses the default when nothing is saved", () => {
    expect(wantsNotification(undefined, "anvil.morning_briefing")).toBe(true);
    expect(wantsNotification({}, "inventory.low_stock_alert")).toBe(false);
  });

  it("uses what an admin saved", () => {
    expect(wantsNotification({ "anvil.morning_briefing": false }, "anvil.morning_briefing")).toBe(
      false,
    );
    expect(
      wantsNotification({ "inventory.low_stock_alert": true }, "inventory.low_stock_alert"),
    ).toBe(true);
  });

  it("lets an unknown key through rather than silently muting it", () => {
    expect(wantsNotification({}, "no.such_key")).toBe(true);
  });
});

describe("keepWanting", () => {
  const people = [{ id: "a" }, { id: "b" }, { userId: "c" }];

  it("drops only people who switched it off, from a plain object or a Map", () => {
    const prefs = { b: { "training.due": false } };
    expect(keepWanting(people, "training.due", prefs).map((p) => p.id ?? p.userId)).toEqual([
      "a",
      "c",
    ]);
    const asMap = new Map([["c", { "training.due": false }]]);
    expect(keepWanting(people, "training.due", asMap).map((p) => p.id ?? p.userId)).toEqual([
      "a",
      "b",
    ]);
  });
});

describe("saving", () => {
  it("stores only what differs from the default, so later default changes apply", () => {
    const form = resolveNotificationPrefs({});
    form["anvil.morning_briefing"] = false;
    form["inventory.low_stock_alert"] = true;
    expect(serializeNotificationPrefs(form)).toEqual({
      "anvil.morning_briefing": false,
      "inventory.low_stock_alert": true,
    });
  });

  it("round-trips through resolve", () => {
    const saved = { "chat.mentioned": false };
    expect(serializeNotificationPrefs(resolveNotificationPrefs(saved))).toEqual(saved);
  });
});

describe("who can receive each notification", () => {
  const byKey = (k) => NOTIFICATIONS.find((n) => n.key === k);

  it("sends job status notices only to the roles a job can be assigned to", () => {
    expect(canReceive(byKey("jobs.approved"), { role: "field" }, {})).toBe(true);
    expect(canReceive(byKey("jobs.approved"), { role: "Site Supervisor" }, {})).toBe(true);
    expect(canReceive(byKey("jobs.approved"), { role: "warehouse" }, {})).toBe(false);
  });

  it("follows the permission a sender checks, and an admin holds every permission", () => {
    const filed = byKey("maintenance.filed");
    expect(canReceive(filed, { role: "field" }, { maint_manage: false })).toBe(false);
    expect(canReceive(filed, { role: "warehouse" }, { maint_manage: true })).toBe(true);
    expect(canReceive(filed, { role: "admin" }, {})).toBe(true);
  });

  it("lets admins receive the instant low-stock email", () => {
    expect(canReceive(byKey("inventory.low_stock_alert"), { role: "admin" }, {})).toBe(true);
    expect(canReceive(byKey("inventory.low_stock_alert"), { role: "field" }, {})).toBe(false);
  });

  it("gives everyone the ones with no rule", () => {
    const keys = notificationsFor({ role: "field" }, {}).map((n) => n.key);
    expect(keys).toEqual(
      expect.arrayContaining(["chat.mentioned", "fleet.oil_due", "training.due"]),
    );
    expect(keys).not.toContain("inventory.reorder_waiting");
  });
});

describe("required notifications", () => {
  it("falls back to the default list when the company saved none", () => {
    expect(requiredKeys(null)).toEqual(DEFAULT_REQUIRED);
    expect(requiredKeys(undefined)).toEqual(DEFAULT_REQUIRED);
  });

  it("keeps a saved empty list, and drops unknown keys", () => {
    expect(requiredKeys([])).toEqual([]);
    expect(requiredKeys(["chat.mentioned", "made.up"])).toEqual(["chat.mentioned"]);
  });

  it("names only real notifications by default", () => {
    for (const k of DEFAULT_REQUIRED) expect(NOTIFICATIONS.some((n) => n.key === k)).toBe(true);
  });

  it("matches the default written out in supabase/73, both places", () => {
    const sql = readFileSync(
      fileURLToPath(
        new URL("../../../supabase/73_self_service_notifications.sql", import.meta.url),
      ),
      "utf8",
    );
    const literal = `'${JSON.stringify(DEFAULT_REQUIRED)}'::jsonb`;
    expect(sql.split(literal).length - 1).toBe(2);
  });
});
