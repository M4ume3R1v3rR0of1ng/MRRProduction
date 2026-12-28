// Pure decision logic for the Command Center. No I/O; loads in Node and browsers.

const IOS_PATHS = [
  /^src\//,
  /^ios\//,
  /^public\//,
  /^index\.html$/,
  /^package\.json$/,
  /^package-lock\.json$/,
  /^capacitor\.config\.json$/,
  /^vite\.config\.js$/,
  /^\.env\.ios$/,
  /^\.github\/workflows\/ios-build\.yml$/,
];

export function sourceKeyOf(body) {
  const m = /<!--\s*agent-source:\s*(.+?)\s*-->/.exec(body || "");
  return m ? m[1] : null;
}

export function touchesIos(files) {
  return (files || []).some((f) => IOS_PATHS.some((re) => re.test(f)));
}

const PASSING = ["success", "skipped", "neutral"];

export function approveDecision({ pr, checks, iosBusy }) {
  if (pr.merged) return { ok: false, reason: "Already merged" };
  if (pr.state !== "open") return { ok: false, reason: "Pull request is closed" };
  if (pr.mergeable === false) return { ok: false, reason: "Has a merge conflict" };
  if (checks.some((c) => c.conclusion == null))
    return { ok: false, reason: "Checks are still running" };
  if (checks.some((c) => !PASSING.includes(c.conclusion)))
    return { ok: false, reason: "Checks are failing" };
  if (!touchesIos(pr.files)) return { ok: true, after: "none" };
  return { ok: true, after: iosBusy ? "owe" : "dispatch" };
}

export function classifyRun(run, annotations) {
  if (run.conclusion == null) return "running";
  if (run.conclusion === "success") return "ok";
  if ((annotations || []).some((a) => /not acquired by Runner/i.test(a))) return "no_mac";
  return "failed";
}

const hasLabel = (x, name) => (x.labels || []).some((l) => l.name === name);

export function queueFrom(prs, issues) {
  const items = [];
  const make = (kind, x) => ({
    kind,
    number: x.number,
    title: x.title,
    url: x.html_url,
    sourceKey: sourceKeyOf(x.body),
    updatedAt: x.updated_at,
  });
  for (const pr of prs || []) {
    if (hasLabel(pr, "agent-rejected")) continue;
    if (pr.merged_at) {
      if (hasLabel(pr, "testflight-owed")) items.push(make("owed", pr));
    } else if (pr.state === "open" && hasLabel(pr, "agent-fix")) {
      items.push(make("fix", pr));
    }
  }
  for (const issue of issues || []) {
    if (hasLabel(issue, "agent-rejected")) continue;
    if (issue.state === "open" && hasLabel(issue, "agent-finding"))
      items.push(make("finding", issue));
  }
  return items.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
}

export function agentHealth(trigger, now) {
  if (!trigger) return "missing";
  if (!trigger.enabled) return "paused";
  if (trigger.last_run_ok === false) return "failing";
  const last = trigger.last_run_at ? new Date(trigger.last_run_at).getTime() : 0;
  if (typeof trigger.schedule_minutes !== "number" || Number.isNaN(trigger.schedule_minutes))
    return "late";
  if (now.getTime() - last > 2 * trigger.schedule_minutes * 60000) return "late";
  return "ok";
}
