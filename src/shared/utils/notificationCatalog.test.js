import { describe, it, expect } from "vitest";
import {
  NOTIFICATIONS,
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
