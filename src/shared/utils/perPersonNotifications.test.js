// The admin's per-person switch (Settings → Users → Notifications) removes someone
// from a notification the company has on, on email AND push. One test per notifier.
import { describe, it, expect, vi } from "vitest";

// email.js and pushNotice's default sender import the Vite-only supabase client.
vi.mock("./email", () => ({ sendEmail: vi.fn(), escapeHtml: (v) => String(v ?? "") }));
vi.mock("@/shared/utils/email", () => ({ sendEmail: vi.fn(), escapeHtml: (v) => String(v ?? "") }));
vi.mock("./supabase", () => ({ getAccessToken: async () => "t", supabase: {} }));
vi.mock("@/shared/utils/supabase", () => ({ getAccessToken: async () => "t", supabase: {} }));

const { notifyChatMention } = await import("./chatNotifications");
const { notifyMaintFiled, notifyMaintStatus } = await import("./maintenanceNotifications");
const { notifyVehicleAssigned } = await import("./fleetNotifications");
const { notifyJobMove } = await import("@/features/jobs/jobNotifications");

const both = (key) => ({ [key]: true, [`${key}_push`]: true });
const spies = () => ({ send: vi.fn(async () => ({})), push: vi.fn(async () => ({})) });
const allTo = (fn) => fn.mock.calls.flatMap((c) => [].concat(c[0].to));

const on = { id: "on", full_name: "Ona Reyes", email: "on@x.com", active: true };
const off = (key) => ({
  id: "off",
  full_name: "Otto Fenn",
  email: "off@x.com",
  active: true,
  notify: { [key]: false },
});

describe("per-person notification switches", () => {
  it("chat: a muted person is not emailed or pushed about a mention", async () => {
    const { send, push } = spies();
    await notifyChatMention({
      message: "@Ona Reyes @Otto Fenn look",
      users: [on, off("chat.mentioned")],
      prefs: both("mentioned"),
      send,
      push,
    });
    expect(allTo(send)).toEqual(["on@x.com"]);
    expect(allTo(push)).toEqual(["on@x.com"]);
  });

  it("maintenance filed: a muted manager is dropped", async () => {
    const { send, push } = spies();
    await notifyMaintFiled({
      req: { vname: "Truck 3", type: "Brakes", urgency: "standard" },
      recipients: [on, off("maintenance.filed")],
      prefs: both("filed"),
      send,
      push,
    });
    expect(allTo(send)).toEqual(["on@x.com"]);
    expect(allTo(push)).toEqual(["on@x.com"]);
  });

  it("maintenance status: a muted requester is skipped", async () => {
    const { send, push } = spies();
    const res = await notifyMaintStatus({
      status: "scheduled",
      req: { uid: "off", vid: "v1", vname: "Truck 3" },
      users: [off("maintenance.scheduled")],
      vehicles: [{ id: "v1" }],
      prefs: both("scheduled"),
      send,
      push,
    });
    expect(res.sent).toBe(false);
    expect(send).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("vehicle assigned: a muted driver is not told", async () => {
    const { send, push } = spies();
    const res = await notifyVehicleAssigned({
      vehicle: { id: "v1", name: "Truck 3" },
      driverId: "off",
      users: [off("fleet.assigned")],
      prefs: both("assigned"),
      send,
      push,
    });
    expect(res.reason).toBe("muted");
    expect(send).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("job move: a muted supervisor is not told", async () => {
    const { send, push } = spies();
    const res = await notifyJobMove({
      transition: "completed",
      job: { po: "1", name: "Roof", assignedto: "off" },
      users: [off("jobs.completed")],
      prefs: both("completed"),
      send,
      push,
    });
    expect(res.reason).toBe("muted");
    expect(send).not.toHaveBeenCalled();
    expect(push).not.toHaveBeenCalled();
  });

  it("a person with no switches saved still gets everything", async () => {
    const { send } = spies();
    const res = await notifyJobMove({
      transition: "completed",
      job: { po: "1", name: "Roof", assignedto: "on" },
      users: [on],
      prefs: both("completed"),
      send,
      push: vi.fn(async () => ({})),
    });
    expect(res.sent).toBe(true);
    expect(allTo(send)).toEqual(["on@x.com"]);
  });
});
