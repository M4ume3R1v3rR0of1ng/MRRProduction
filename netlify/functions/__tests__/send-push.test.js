import { describe, it, expect, vi } from "vitest";
import { cleanRoute } from "../send-push.js";
import { apnsConfigured, pushToUsers } from "../_shared/pushFanout.js";

describe("cleanRoute", () => {
  it("allows in-app paths only", () => {
    expect(cleanRoute("/requests")).toBe("/requests");
    expect(cleanRoute("/fleet?open=v1")).toBe("/fleet?open=v1");
    expect(cleanRoute("https://evil.example")).toBeNull();
    expect(cleanRoute("//evil.example")).toBeNull();
    expect(cleanRoute(42)).toBeNull();
  });
});

describe("apnsConfigured", () => {
  it("needs all four APNs settings", () => {
    const full = { APNS_KEY: "k", APNS_KEY_ID: "i", APNS_TEAM_ID: "t", APNS_BUNDLE_ID: "b" };
    expect(apnsConfigured(full)).toBe(true);
    expect(apnsConfigured({ ...full, APNS_KEY: "" })).toBe(false);
  });
});

function fakeAdmin(tokens) {
  const deleted = [];
  const admin = {
    from: () => ({
      select: () => ({
        in: async () => ({ data: tokens.map((token) => ({ token })), error: null }),
      }),
      delete: () => ({
        in: async (_col, list) => {
          deleted.push(...list);
          return { error: null };
        },
      }),
    }),
  };
  return { admin, deleted };
}

describe("pushToUsers", () => {
  it("pushes every registered device and prunes the ones Apple calls dead", async () => {
    const { admin, deleted } = fakeAdmin(["good", "dead", "flaky"]);
    const send = vi.fn(async (token) =>
      token === "good"
        ? { ok: true, statusCode: 200 }
        : token === "dead"
          ? { ok: false, statusCode: 410, reason: "Unregistered" }
          : { ok: false, statusCode: 500, reason: "InternalServerError" },
    );
    const r = await pushToUsers(admin, ["u1", "u2"], { title: "t", body: "b" }, { send });
    expect(r).toMatchObject({ devices: 3, delivered: 1, pruned: 1 });
    expect(r.errors).toHaveLength(1);
    expect(deleted).toEqual(["dead"]);
  });

  it("does nothing for nobody", async () => {
    const { admin } = fakeAdmin([]);
    expect(await pushToUsers(admin, [], { title: "t" })).toMatchObject({ devices: 0 });
  });
});
