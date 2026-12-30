import { describe, it, expect } from "vitest";
import { AUTOMATION_SETTINGS_KEYS, automationChannels } from "./automationChannels.js";
import { AUTOMATIONS, AUTOMATION_GROUPS } from "./automations.js";

describe("automation channels on the server", () => {
  it("knows every group's settings row", () => {
    for (const g of AUTOMATION_GROUPS) expect(AUTOMATION_SETTINGS_KEYS[g.id]).toBe(g.settingsKey);
  });

  it("defaults every row the way Settings → Automations does", () => {
    for (const a of AUTOMATIONS) {
      expect(automationChannels(null, a.group, a.key)).toEqual({ email: a.default, push: false });
    }
  });

  it("reads saved switches over the defaults", () => {
    const saved = JSON.stringify({ approved: false, approved_push: true });
    expect(automationChannels(saved, "jobs", "approved")).toEqual({ email: false, push: true });
  });
});
