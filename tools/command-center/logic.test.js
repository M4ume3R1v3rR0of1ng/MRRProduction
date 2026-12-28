import { describe, it, expect } from "vitest";
import {
  sourceKeyOf,
  touchesIos,
  approveDecision,
  classifyRun,
  queueFrom,
  agentHealth,
} from "./logic.js";

describe("sourceKeyOf", () => {
  it("reads the key from a body with other text", () => {
    expect(sourceKeyOf("Hello\n<!-- agent-source: sentry:123 -->\nbye")).toBe("sentry:123");
  });
  it("returns null without the marker", () => {
    expect(sourceKeyOf("nothing here")).toBeNull();
    expect(sourceKeyOf(null)).toBeNull();
  });
});

describe("touchesIos", () => {
  it("detects iOS paths", () => {
    expect(touchesIos(["src/a.js"])).toBe(true);
    expect(touchesIos(["package.json"])).toBe(true);
  });
  it("ignores other paths", () => {
    expect(touchesIos(["netlify/functions/x.js"])).toBe(false);
    expect(touchesIos(["docs/x.md"])).toBe(false);
  });
});

describe("approveDecision", () => {
  const pr = (o = {}) => ({
    state: "open",
    merged: false,
    mergeable: true,
    files: ["src/a.js"],
    ...o,
  });
  const ok = [{ conclusion: "success" }];
  it("refuses an already merged PR", () => {
    expect(approveDecision({ pr: pr({ merged: true }), checks: ok, iosBusy: false })).toEqual({
      ok: false,
      reason: "Already merged",
    });
  });
  it("refuses a closed, unmerged PR", () => {
    expect(approveDecision({ pr: pr({ state: "closed" }), checks: ok, iosBusy: false })).toEqual({
      ok: false,
      reason: "Pull request is closed",
    });
  });
  it("refuses a conflict", () => {
    expect(
      approveDecision({ pr: pr({ mergeable: false }), checks: ok, iosBusy: false }).reason,
    ).toBe("Has a merge conflict");
  });
  it("refuses pending checks", () => {
    expect(
      approveDecision({ pr: pr(), checks: [{ conclusion: null }], iosBusy: false }).reason,
    ).toBe("Checks are still running");
  });
  it("refuses failing checks", () => {
    expect(
      approveDecision({ pr: pr(), checks: [{ conclusion: "failure" }], iosBusy: false }).reason,
    ).toBe("Checks are failing");
  });
  it("owes while a Mac build is busy", () => {
    expect(approveDecision({ pr: pr(), checks: ok, iosBusy: true })).toEqual({
      ok: true,
      after: "owe",
    });
  });
  it("dispatches when idle", () => {
    expect(approveDecision({ pr: pr(), checks: ok, iosBusy: false })).toEqual({
      ok: true,
      after: "dispatch",
    });
  });
  it("does nothing extra for functions-only PRs", () => {
    expect(
      approveDecision({ pr: pr({ files: ["netlify/functions/x.js"] }), checks: ok, iosBusy: true }),
    ).toEqual({ ok: true, after: "none" });
  });
});

describe("classifyRun", () => {
  it("detects no Mac runner", () => {
    expect(
      classifyRun({ conclusion: "failure" }, [
        "The job was not acquired by Runner of type hosted even after multiple attempts",
      ]),
    ).toBe("no_mac");
  });
  it("classifies other outcomes", () => {
    expect(classifyRun({ conclusion: "success" }, [])).toBe("ok");
    expect(classifyRun({ conclusion: "failure" }, [])).toBe("failed");
    expect(classifyRun({ conclusion: null }, [])).toBe("running");
  });
});

describe("queueFrom", () => {
  const lbl = (...n) => n.map((name) => ({ name }));
  const base = {
    html_url: "u",
    body: "<!-- agent-source: k:1 -->",
    state: "open",
    merged_at: null,
  };
  it("drops rejected and includes owed merged PRs", () => {
    const prs = [
      {
        ...base,
        number: 1,
        title: "a",
        labels: lbl("agent-fix"),
        updated_at: "2026-01-01T00:00:00Z",
      },
      {
        ...base,
        number: 2,
        title: "b",
        labels: lbl("agent-fix", "agent-rejected"),
        updated_at: "2026-01-02T00:00:00Z",
      },
      {
        ...base,
        number: 3,
        title: "c",
        state: "closed",
        merged_at: "2026-01-03T00:00:00Z",
        labels: lbl("agent-fix", "testflight-owed"),
        updated_at: "2026-01-03T00:00:00Z",
      },
    ];
    const issues = [
      {
        ...base,
        number: 4,
        title: "d",
        labels: lbl("agent-finding"),
        updated_at: "2026-01-04T00:00:00Z",
      },
    ];
    const q = queueFrom(prs, issues);
    expect(q.map((i) => [i.number, i.kind])).toEqual([
      [4, "finding"],
      [3, "owed"],
      [1, "fix"],
    ]);
    expect(q[0]).toMatchObject({ url: "u", sourceKey: "k:1", updatedAt: "2026-01-04T00:00:00Z" });
  });
});

describe("agentHealth", () => {
  const now = new Date("2026-01-01T12:00:00Z");
  const t = (o) => ({
    enabled: true,
    schedule_minutes: 120,
    last_run_at: "2026-01-01T11:00:00Z",
    last_run_ok: true,
    ...o,
  });
  it("ok", () => expect(agentHealth(t({}), now)).toBe("ok"));
  it("late", () =>
    expect(agentHealth(t({ last_run_at: "2026-01-01T07:00:00Z" }), now)).toBe("late"));
  it("paused", () => expect(agentHealth(t({ enabled: false }), now)).toBe("paused"));
  it("failing", () => expect(agentHealth(t({ last_run_ok: false }), now)).toBe("failing"));
  it("missing", () => {
    expect(agentHealth(undefined, now)).toBe("missing");
    expect(agentHealth(null, now)).toBe("missing");
  });
  it("late when schedule_minutes is missing or not a number", () => {
    expect(agentHealth(t({ schedule_minutes: undefined }), now)).toBe("late");
    expect(agentHealth(t({ schedule_minutes: "x" }), now)).toBe("late");
  });
});
