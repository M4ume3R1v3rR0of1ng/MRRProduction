import { describe, it, expect } from "vitest";
import {
  AUTOMATIONS,
  AUTOMATION_GROUPS,
  automationsForGroup,
  defaultPrefs,
  mergePrefs,
  serializePrefs,
} from "./automations";

describe("registry shape", () => {
  it("keeps every automation attached to a declared group", () => {
    const ids = new Set(AUTOMATION_GROUPS.map((g) => g.id));
    for (const a of AUTOMATIONS) expect(ids.has(a.group)).toBe(true);
  });

  it("keeps keys unique within a group", () => {
    for (const g of AUTOMATION_GROUPS) {
      const keys = automationsForGroup(g.id).map((a) => a.key);
      expect(new Set(keys).size).toBe(keys.length);
    }
  });

  it("gives each group its own settings row", () => {
    const keys = AUTOMATION_GROUPS.map((g) => g.settingsKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it("keeps the stored job shape the database already has", () => {
    expect(automationsForGroup("jobs").map((a) => a.key)).toEqual([
      "approved",
      "active",
      "completed",
      "closed",
    ]);
  });

  it("ships every maintenance automation off, since none of them sent mail before", () => {
    for (const a of automationsForGroup("maintenance")) expect(a.default).toBe(false);
  });

  it("ships every fleet automation off, for the same reason", () => {
    const fleet = automationsForGroup("fleet");
    expect(fleet.length).toBeGreaterThan(0);
    for (const a of fleet) expect(a.default).toBe(false);
  });

  it("ships every chat automation off, since chat is the noisiest of them", () => {
    const chat = automationsForGroup("chat");
    expect(chat.length).toBeGreaterThan(0);
    for (const a of chat) expect(a.default).toBe(false);
  });

  it("gives every group a blurb and every automation a recipient, which the UI renders", () => {
    for (const g of AUTOMATION_GROUPS) {
      expect(typeof g.blurb).toBe("string");
      expect(g.blurb.length).toBeGreaterThan(0);
      expect(g.icon).toBeTruthy();
    }
    for (const a of AUTOMATIONS) {
      expect(typeof a.recipient).toBe("string");
      expect(a.recipient.length).toBeGreaterThan(0);
      expect(typeof a.default).toBe("boolean");
    }
  });
});

describe("defaultPrefs", () => {
  it("preserves the one job default that was already firing", () => {
    expect(defaultPrefs("jobs")).toEqual({
      approved: true,
      approved_push: false,
      active: false,
      active_push: false,
      completed: false,
      completed_push: false,
      closed: false,
      closed_push: false,
    });
  });

  it("returns an empty object for an unknown group", () => {
    expect(defaultPrefs("nope")).toEqual({});
  });
});

describe("mergePrefs", () => {
  it("layers a stored blob over the registry defaults", () => {
    expect(mergePrefs("jobs", { closed: true, active_push: true })).toEqual({
      approved: true,
      approved_push: false,
      active: false,
      active_push: true,
      completed: false,
      completed_push: false,
      closed: true,
      closed_push: false,
    });
  });

  it("falls back to defaults when nothing is stored yet", () => {
    expect(mergePrefs("maintenance", null)).toEqual(defaultPrefs("maintenance"));
    expect(mergePrefs("maintenance", "not json")).toEqual(defaultPrefs("maintenance"));
  });

  it("drops keys the registry no longer defines, so a removed automation stops firing", () => {
    expect(mergePrefs("jobs", { closed: true, deleted: true })).not.toHaveProperty("deleted");
  });

  it("ignores non-boolean values rather than coercing them on", () => {
    expect(mergePrefs("jobs", { active: "yes" }).active).toBe(false);
  });
});

describe("serializePrefs", () => {
  it("writes a real boolean for every registry key", () => {
    expect(serializePrefs("maintenance", { filed: 1, urgent: true, urgent_push: 1 })).toEqual({
      filed: true,
      filed_push: false,
      urgent: true,
      urgent_push: true,
      scheduled: false,
      scheduled_push: false,
      completed: false,
      completed_push: false,
    });
  });

  it("drops anything the registry does not define", () => {
    expect(serializePrefs("jobs", { approved: true, bogus: true })).not.toHaveProperty("bogus");
  });
});
