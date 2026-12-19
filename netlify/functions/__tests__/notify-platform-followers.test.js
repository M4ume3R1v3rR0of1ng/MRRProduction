import { describe, it, expect } from "vitest";
import { EVENTS, buildAlert, loadFollowers } from "../notify-platform-followers.js";

function fakeAdmin(tables) {
  return {
    from: (name) => {
      const result = { data: tables[name] || [], error: null };
      const q = { select: () => q, eq: async () => result, in: async () => result };
      return q;
    },
  };
}

describe("loadFollowers", () => {
  const profile = (id, extra) => ({
    id,
    email: `${id}@x.com`,
    active: true,
    is_platform_admin: true,
    ...extra,
  });

  it("keeps only current platform admins with a channel on, never the actor", async () => {
    const admin = fakeAdmin({
      platform_company_alerts: [
        { user_id: "both", email: true, push: true },
        { user_id: "pushOnly", email: false, push: true },
        { user_id: "off", email: false, push: false },
        { user_id: "actor", email: true, push: true },
        { user_id: "revoked", email: true, push: true },
        { user_id: "inactive", email: true, push: true },
      ],
      profiles: [
        profile("both"),
        profile("pushOnly"),
        profile("revoked", { is_platform_admin: false }),
        profile("inactive", { active: false }),
      ],
    });
    expect(await loadFollowers(admin, "co", "actor")).toEqual([
      { userId: "both", address: "both@x.com", push: true },
      { userId: "pushOnly", address: null, push: true },
    ]);
  });
});

describe("buildAlert", () => {
  it("leads with the company and names the job", () => {
    expect(buildAlert("jobs.closed", { title: "Smith roof", po: "22614" }, "Acme")).toEqual({
      title: "Acme: Job closed",
      body: "Smith roof · PO 22614",
    });
  });

  it("marks an urgent request", () => {
    const a = buildAlert(
      "maintenance.filed",
      { vname: "Truck 2", type: ["Brakes", "Tires"], urgency: "urgent", notes: "Pulls\nleft" },
      "Acme",
    );
    expect(a.title).toBe("Acme: URGENT maintenance request");
    expect(a.body).toBe("Truck 2 · Brakes, Tires · Pulls left");
  });
});

describe("EVENTS", () => {
  it("refuses an event the saved record does not agree with", () => {
    expect(EVENTS["jobs.closed"].is({ status: "active" })).toBe(false);
    expect(EVENTS["fleet.assigned"].is({ assignedTo: "" })).toBe(false);
  });
});
