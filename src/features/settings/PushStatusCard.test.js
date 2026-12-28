import { describe, it, expect } from "vitest";
import { describeTestResult } from "./PushStatusCard.jsx";
import { translations } from "@/shared/utils/translations";

const t = translations.en;

describe("describeTestResult", () => {
  it("says nothing before a test has run", () => {
    expect(describeTestResult(null, t)).toBeNull();
  });

  it("calls a push to zero phones what it is, not a success", () => {
    // send-push answers 200 when the person has no registered phone. That reply
    // used to read as "sent" and hid a week of missing registrations.
    const r = describeTestResult({ success: true, pushed: 0, devices: 0 }, t);
    expect(r.tone).toBe("warn");
    expect(r.text).toBe(t.stPushTestNoDevices);
  });

  it("shows Apple's reason when it refuses some phones", () => {
    const r = describeTestResult(
      { success: true, pushed: 1, devices: 2, errors: ["APNs 400 BadDeviceToken"] },
      t,
    );
    expect(r.tone).toBe("danger");
    expect(r.text).toContain("1 of 2");
    expect(r.text).toContain("BadDeviceToken");
  });

  it("is a success only when every phone was accepted", () => {
    const r = describeTestResult({ success: true, pushed: 2, devices: 2 }, t);
    expect(r.tone).toBe("success");
    expect(r.text).toContain("2 of 2");
  });

  it("reports a server that cannot push at all", () => {
    const r = describeTestResult(
      { success: true, pushed: 0, skipped: "APNs is not configured." },
      t,
    );
    expect(r.tone).toBe("danger");
    expect(r.text).toContain("APNs is not configured.");
  });

  it("reports a refused request", () => {
    const r = describeTestResult({ success: false, error: "Push failed (403)" }, t);
    expect(r.tone).toBe("danger");
    expect(r.text).toContain("403");
  });
});
