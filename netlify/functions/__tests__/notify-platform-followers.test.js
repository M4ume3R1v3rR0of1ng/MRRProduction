import { describe, it, expect } from "vitest";
import {
  EVENTS,
  buildAlert,
  companyChannels,
  keysFor,
  loadFollowers,
} from "../notify-platform-followers.js";
import { FOLLOWABLE } from "../../../src/shared/utils/notificationCatalog.js";

// A tiny stand-in for the Supabase client: each table returns its rows, and .eq()
// filters on the column it names so a settings lookup finds the right row.
function fakeAdmin(tables) {
  return {
    from: (name) => {
      let rows = tables[name] || [];
      const q = {
        select: () => q,
        eq: (col, val) => {
          rows = rows.filter((r) => !(col in r) || r[col] === val);
          return q;
        },
        in: async () => ({ data: rows, error: null }),
        maybeSingle: async () => ({ data: rows[0] || null, error: null }),
        then: (res) => res({ data: rows, error: null }),
      };
      return q;
    },
  };
}

const profile = (id, extra) => ({
  id,
  email: `${id}@x.com`,
  active: true,
  is_platform_admin: true,
  ...extra,
});

describe("what an event counts as", () => {
  it("with the scheduled jobs, covers exactly the followable notifications", () => {
    const covered = new Set(
      Object.keys(EVENTS).flatMap((e) => [
        ...keysFor(e, { urgency: "normal" }),
        ...keysFor(e, { urgency: "urgent" }),
      ]),
    );
    // The rest are found by the scheduled jobs, which call alertFollowers themselves.
    const scheduled = [
      "inventory.low_stock_digest",
      "inventory.reorder_waiting",
      "fleet.oil_due",
      "jobs.acculynx_correction",
    ];
    expect([...covered, ...scheduled].sort()).toEqual([...FOLLOWABLE].sort());
  });

  it("treats a new urgent request as both filed and urgent", () => {
    expect(keysFor("maintenance.filed", { urgency: "Urgent" })).toEqual([
      "maintenance.filed",
      "maintenance.urgent",
    ]);
    expect(keysFor("maintenance.filed", { urgency: "normal" })).toEqual(["maintenance.filed"]);
  });
});

describe("company channels", () => {
  it("reads each row's switches from the company's Automations settings", async () => {
    const admin = fakeAdmin({
      settings: [
        { company_id: "co", key: "job_notifications", value: JSON.stringify({ active: true }) },
      ],
    });
    expect(await companyChannels(admin, "co", ["jobs.active", "jobs.approved"])).toEqual({
      "jobs.active": { email: true, push: false },
      "jobs.approved": { email: true, push: false },
    });
  });

  it("leaves a row off when the company switched it off", async () => {
    const admin = fakeAdmin({
      settings: [
        {
          company_id: "co",
          key: "job_notifications",
          value: JSON.stringify({ approved: false, approved_push: false }),
        },
      ],
    });
    expect(await companyChannels(admin, "co", ["jobs.approved"])).toEqual({
      "jobs.approved": { email: false, push: false },
    });
  });
});

describe("loadFollowers", () => {
  const on = { email: true, push: false };
  const both = { email: true, push: true };
  const off = { email: false, push: false };

  it("keeps only current platform admins who chose it, never the actor", async () => {
    const admin = fakeAdmin({
      platform_company_alerts: [
        { user_id: "chose", prefs: { "jobs.approved": true } },
        { user_id: "other", prefs: { "jobs.closed": true } },
        { user_id: "none", prefs: {} },
        { user_id: "actor", prefs: { "jobs.approved": true } },
        { user_id: "revoked", prefs: { "jobs.approved": true } },
        { user_id: "inactive", prefs: { "jobs.approved": true } },
      ],
      profiles: [
        profile("chose"),
        profile("revoked", { is_platform_admin: false }),
        profile("inactive", { active: false }),
      ],
    });
    expect(
      await loadFollowers(admin, "co", "actor", ["jobs.approved"], { "jobs.approved": on }),
    ).toEqual([{ userId: "chose", address: "chose@x.com", push: false }]);
  });

  it("tells nobody when the company has the row off", async () => {
    const admin = fakeAdmin({
      platform_company_alerts: [{ user_id: "chose", prefs: { "jobs.approved": true } }],
      profiles: [profile("chose")],
    });
    expect(
      await loadFollowers(admin, "co", "actor", ["jobs.approved"], { "jobs.approved": off }),
    ).toEqual([]);
  });

  it("uses the company's channels for whichever rows the follower chose", async () => {
    const admin = fakeAdmin({
      platform_company_alerts: [
        { user_id: "urgentOnly", prefs: { "maintenance.urgent": true } },
        { user_id: "filedOnly", prefs: { "maintenance.filed": true } },
      ],
      profiles: [profile("urgentOnly"), profile("filedOnly")],
    });
    const channels = { "maintenance.filed": on, "maintenance.urgent": both };
    const out = await loadFollowers(
      admin,
      "co",
      "actor",
      ["maintenance.filed", "maintenance.urgent"],
      channels,
    );
    expect(out).toEqual([
      { userId: "urgentOnly", address: "urgentOnly@x.com", push: true },
      { userId: "filedOnly", address: "filedOnly@x.com", push: false },
    ]);
  });
});

describe("buildAlert", () => {
  it("puts the company first and marks urgent requests", () => {
    const a = buildAlert(
      "maintenance.filed",
      { vname: "Truck 4", type: ["Brakes"], urgency: "urgent", notes: "Grinding" },
      "MRR",
    );
    expect(a.title).toBe("MRR: URGENT maintenance request");
    expect(a.body).toBe("Truck 4 · Brakes · Grinding");
  });

  it("names a job by title and PO", () => {
    expect(buildAlert("jobs.approved", { title: "Smith roof", po: "1042" }, "MRR")).toEqual({
      title: "MRR: Job approved",
      body: "Smith roof · PO 1042",
    });
  });
});
