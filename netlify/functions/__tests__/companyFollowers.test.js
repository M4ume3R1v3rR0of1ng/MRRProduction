import { describe, it, expect, vi, afterEach } from "vitest";
import { alertFollowers } from "../_shared/companyFollowers.js";

function fakeAdmin(tables, { fail } = {}) {
  return {
    from: (name) => {
      const rows = tables[name] || [];
      const result =
        fail === name ? { data: null, error: { message: "down" } } : { data: rows, error: null };
      const q = { select: () => q, eq: async () => result, in: async () => result };
      return q;
    },
  };
}

const follower = (id, prefs) => ({ user_id: id, prefs });
const admin = (id) => ({ id, email: `${id}@x.com`, active: true, is_platform_admin: true });

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("alertFollowers", () => {
  it("emails each follower who ticked it, one email each", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    const told = await alertFollowers(
      fakeAdmin({
        platform_company_alerts: [
          follower("a", { "fleet.oil_due": true }),
          follower("b", { "fleet.oil_due": true }),
          follower("c", { "jobs.closed": true }),
        ],
        profiles: [admin("a"), admin("b"), admin("c")],
      }),
      {
        companyId: "co",
        keys: ["fleet.oil_due"],
        channelsByKey: { "fleet.oil_due": { email: true, push: false } },
        title: "MRR: Oil change due soon: Truck 4",
        body: "Truck 4 is projected due around 2027-01-06.",
      },
    );
    expect(told).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const sentTo = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).to[0]).sort();
    expect(sentTo).toEqual(["a@x.com", "b@x.com"]);
  });

  it("sends the members' richer email when given one", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true }));
    vi.stubGlobal("fetch", fetchMock);
    await alertFollowers(
      fakeAdmin({
        platform_company_alerts: [follower("a", { "inventory.reorder_waiting": true })],
        profiles: [admin("a")],
      }),
      {
        companyId: "co",
        keys: ["inventory.reorder_waiting"],
        channelsByKey: { "inventory.reorder_waiting": { email: true, push: false } },
        title: "MRR: 2 reorders waiting for approval",
        body: "OSB, Caulk",
        html: "<table>the list</table>",
      },
    );
    expect(JSON.parse(fetchMock.mock.calls[0][1].body).html).toContain("<table>the list</table>");
  });

  it("never throws, and reports nobody told, when the lookup fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const told = await alertFollowers(fakeAdmin({}, { fail: "platform_company_alerts" }), {
      companyId: "co",
      keys: ["fleet.oil_due"],
      channelsByKey: { "fleet.oil_due": { email: true, push: true } },
      title: "t",
      body: "b",
    });
    expect(told).toBe(0);
  });
});
