import { describe, it, expect, vi } from "vitest";
import { deliverAutomation, pushFromMail } from "./pushNotice";
import { channelsFor, pushView } from "./automations";
import { notifyMaintFiled } from "./maintenanceNotifications";
import { notifyChatMention } from "./chatNotifications";

const mail = {
  subject: "Job Approved: Lance Smith (PO 22424)",
  html: "<h2>Job Approved</h2><p>Your job <strong>Lance Smith</strong> has been approved &amp; assigned.</p>",
};

describe("pushFromMail", () => {
  it("uses the subject as the title and the email's text, without its heading, as the body", () => {
    expect(pushFromMail(mail)).toEqual({
      title: "Job Approved: Lance Smith (PO 22424)",
      body: "Your job Lance Smith has been approved & assigned.",
    });
  });

  it("cuts a long body to fit a lock screen", () => {
    const { body } = pushFromMail({ subject: "x", html: `<p>${"word ".repeat(100)}</p>` }, 40);
    expect(body.length).toBeLessThanOrEqual(40);
    expect(body.endsWith("…")).toBe(true);
  });
});

describe("channelsFor / pushView", () => {
  it("reads the email and push switches separately", () => {
    expect(channelsFor({ filed: true, filed_push: false }, "filed")).toEqual({
      email: true,
      push: false,
    });
    expect(channelsFor({ filed_push: true }, "filed")).toEqual({ email: false, push: true });
    expect(pushView({ filed: true, urgent_push: true })).toEqual({ urgent: true });
  });
});

describe("deliverAutomation", () => {
  it("sends only the channels that are on", async () => {
    const send = vi.fn().mockResolvedValue({});
    const push = vi.fn().mockResolvedValue({ success: true });
    const r = await deliverAutomation({
      to: "a@x.com",
      channels: { email: false, push: true },
      mail,
      route: "/pull",
      send,
      push,
    });
    expect(send).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith({
      to: "a@x.com",
      title: mail.subject,
      body: expect.stringContaining("Lance Smith"),
      route: "/pull",
    });
    expect(r).toEqual({ sent: true, emailed: false, pushed: true });
  });

  it("splits more than ten recipients into several requests on both channels", async () => {
    const to = Array.from({ length: 12 }, (_, i) => `p${i}@x.com`);
    const send = vi.fn().mockResolvedValue({});
    const push = vi.fn().mockResolvedValue({ success: true });
    await deliverAutomation({ to, channels: { email: true, push: true }, mail, send, push });
    expect(send).toHaveBeenCalledTimes(2);
    expect(push).toHaveBeenCalledTimes(2);
    expect(push.mock.calls[0][0].to).toHaveLength(10);
  });

  it("reports a failed push without losing the email", async () => {
    const r = await deliverAutomation({
      to: "a@x.com",
      channels: { email: true, push: true },
      mail,
      send: vi.fn().mockResolvedValue({}),
      push: vi.fn().mockResolvedValue({ success: false, error: "offline" }),
    });
    expect(r).toMatchObject({ sent: true, emailed: true, pushed: false, error: "offline" });
  });
});

describe("notifiers with push", () => {
  const shop = [{ id: "m1", email: "shop@x.com" }];
  const urgentReq = { id: "r1", urgency: "urgent", vid: "v1", issue: "Brakes" };

  it("pushes an urgent ticket as urgent while emailing it as an ordinary filing", async () => {
    const send = vi.fn().mockResolvedValue({});
    const push = vi.fn().mockResolvedValue({ success: true });
    const r = await notifyMaintFiled({
      req: urgentReq,
      recipients: shop,
      prefs: { filed: true, urgent: false, urgent_push: true },
      send,
      push,
    });
    expect(r).toMatchObject({ sent: true, emailed: true, pushed: true });
    expect(send.mock.calls[0][0].subject).not.toMatch(/urgent/i);
    expect(push.mock.calls[0][0].title).toMatch(/urgent/i);
    expect(push.mock.calls[0][0].route).toBe("/requests");
  });

  it("stays silent when both of a row's switches are off", async () => {
    const r = await notifyMaintFiled({
      req: urgentReq,
      recipients: shop,
      prefs: { filed: false, urgent: false },
      send: vi.fn(),
      push: vi.fn(),
    });
    expect(r).toEqual({ sent: false, reason: "disabled" });
  });

  it("pushes a chat mention with push on and email off", async () => {
    const users = [
      { id: "u1", name: "Sam Schwartz", email: "sam@x.com", active: true },
      { id: "u2", name: "Jerry Knuth", email: "jerry@x.com", active: true },
    ];
    const send = vi.fn();
    const push = vi.fn().mockResolvedValue({ success: true });
    const r = await notifyChatMention({
      message: "@Sam Schwartz tape comes Tuesday",
      users,
      prefs: { mentioned: false, mentioned_push: true },
      actorId: "u2",
      senderName: "Jerry Knuth",
      send,
      push,
    });
    expect(send).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledOnce();
    expect(push.mock.calls[0][0]).toMatchObject({ to: ["sam@x.com"], route: "/dashboard" });
    expect(r).toMatchObject({ sent: true, emailed: false, pushed: true });
  });
});
