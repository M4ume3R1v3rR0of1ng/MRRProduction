# Command Center, Plan 1: Foundation and Approval Loop — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A private Claude artifact where crashes (Sentry) and failing checks (GitHub Actions) arrive with an agent-prepared fix PR, and one tap merges it and sends it to TestFlight.

**Architecture:** GitHub is the record: agent fixes are PRs labelled `agent-fix`, fix-less findings are issues labelled `agent-finding`, each with a hidden source key. A Claude Code cloud task ("Watch and fix") runs on a schedule against the Steadwerk repo. The dashboard is an artifact that reads and acts through the owner's claude.ai connectors (GitHub, Sentry, Claude Code Remote). Its decision logic lives in one tested module in the Steadwerk repo and is published with the page.

**Tech Stack:** Plain HTML + ES modules (no build step), Vitest 5 for the logic module, claude.ai artifact capabilities `mcp`, `db`, `ui`; Claude Code cloud scheduled tasks; GitHub CLI for setup.

**Spec:** `docs/superpowers/specs/2026-12-28-agentic-dashboard-design.md`

**Later plans:** 2 Code scan + Ideas (with Build this); 3 Inbox (Gmail).

## Global Constraints

- Nothing reaches `main`, Netlify or TestFlight without the owner pressing Approve.
- Artifact read mode stays `owner`. No token, key or secret in the page or the repo.
- Agent fixes: branch `agent/<source key slug>`, PR labelled `agent-fix`, never a push to `main`. Approve squash-merges.
- Source key in every agent PR/issue body: `<!-- agent-source: <key> -->`, keys `sentry:<id>`, `check:<workflow>:<sha>`, `scan:<path>:<hash>`, `mail:<id>`.
- Labels: `agent-fix`, `agent-finding`, `agent-idea`, `agent-rejected`, `build-this`, `testflight-owed`. Feed: comments on the pinned issue `Command Center log`.
- iOS paths: `src/**`, `ios/**`, `public/**`, `index.html`, `package.json`, `package-lock.json`, `capacitor.config.json`, `vite.config.js`, `.env.ios`, `.github/workflows/ios-build.yml`.
- Never dispatch `ios-build.yml` while another `ios-build.yml` run is queued or in progress.
- Default schedule: Watch and fix every 2 hours. One "Pause all agents" switch; Approve still works while paused.
- Look: direction A (dark, dense; tiles, approval queue, feed, left nav), one column under 720px. Mockup: `.superpowers/brainstorm/*/content/layout.html`, card A.
- Connector tool names and arguments are read with `describeTool` or a real read call, never guessed.

## Review Focus

1. **Approve pressed twice** (double tap, phone and desktop) → one merge, at most one TestFlight dispatch. Pinned in Task 2 and Task 5.
2. **PR not mergeable or checks failing at Approve** → refused with the reason, nothing merged. Pinned in Task 2.
3. **No Mac available** (run cancelled, "was not acquired by Runner") → "waiting for a Mac", PR back to `testflight-owed`, retried later; never "failed". Pinned in Tasks 2 and 3.
4. **The same crash seen on every run** → one PR, not one per run; a rejected one is not proposed again unless Sentry marks it regressed. Pinned in Task 3.
5. **The agent silently stops** (task deleted, failing, or paused and forgotten) → red banner. Pinned in Task 2 and Task 4.

## File Structure (in the Steadwerk repo)

```
tools/command-center/logic.js          pure decisions, no I/O
tools/command-center/logic.test.js
tools/command-center/connectors.js     thin wrappers over claude.use("mcp")
tools/command-center/index.html        the page, direction A styles, views
tools/command-center/app.js            wiring: load data, render, actions
docs/agents/watch-and-fix.md           the agent's instructions (versioned)
```

---

### Task 1: Connect the services and prepare GitHub

**Files:** none in the repo (setup), plus a note of the verified tool names at the top of `tools/command-center/connectors.js` in Task 4.

- [ ] **Step 1 (owner):** In claude.ai → Settings → Connectors, add **GitHub** (access to `M4ume3R1v3rR0of1ng/MRRProduction`) and **Sentry** (the Steadwerk org). Gmail and Claude Code Remote are already connected.
- [ ] **Step 2:** In a session where those connectors are visible, list their tools and record for each need below the exact tool name and argument shape (from `describeTool` or one real read): list PRs by label; get a PR with mergeable state and changed files; list check runs for a commit; merge a PR (squash); add/remove labels; comment; close a PR/issue; list workflow runs for `ios-build.yml`; read a run's annotations; dispatch a workflow with inputs; list Sentry unresolved issues with regressed status. Any need with no tool is reported to the owner before Task 4, not worked around.
- [ ] **Step 3:** With `gh`, create the six labels and the issue `Command Center log` (pinned).
- [ ] **Step 4 (owner):** Set up a Claude Code cloud environment for `MRRProduction` with `SENTRY_AUTH_TOKEN` (read-only, the Steadwerk project) and GitHub access that can push branches and open PRs.

### Task 2: The decision logic

**Files:**
- Create: `tools/command-center/logic.js`, `tools/command-center/logic.test.js`

**Interfaces (Produces, all pure):**
- `sourceKeyOf(body: string): string | null` — the `agent-source` value.
- `touchesIos(files: string[]): boolean` — Global Constraints list.
- `approveDecision({pr, checks, iosBusy}): {ok: false, reason: string} | {ok: true, after: 'dispatch' | 'owe' | 'none'}` — `pr: {state, merged, mergeable, files}`, `checks: Array<{conclusion}>`; refuse "Already merged" when `merged`, "Has a merge conflict" when `mergeable === false`, "Checks are still running" when any conclusion is null, "Checks are failing" when any is not `success`/`skipped`/`neutral`; otherwise `after` is `none` without iOS files, `owe` when `iosBusy`, else `dispatch`.
- `classifyRun(run: {conclusion}, annotations: string[]): 'ok' | 'no_mac' | 'failed' | 'running'`.
- `queueFrom(prs, issues): Item[]` — `Item = {kind: 'fix'|'finding'|'owed', number, title, url, sourceKey, updatedAt}`; open `agent-fix` PRs, open `agent-finding` issues, merged PRs still labelled `testflight-owed`; newest first; excludes anything labelled `agent-rejected`.
- `agentHealth(trigger: {enabled, schedule_minutes, last_run_at, last_run_ok}, now: Date): 'ok' | 'paused' | 'late' | 'failing'` — `late` when `now - last_run_at > 2 × schedule`.

- [ ] **Step 1: Write the failing tests:**
  - `sourceKeyOf` reads `sentry:123` from a body with other text; `null` without the marker
  - `touchesIos`: `src/a.js` true, `package.json` true, `netlify/functions/x.js` false, `docs/x.md` false
  - `approveDecision` refuses a conflict ("Has a merge conflict"), a failing check ("Checks are failing"), a pending check, and an already-merged PR ("Already merged", Review Focus 1); returns `owe` for an iOS PR while a Mac build is busy (Review Focus 3), `dispatch` when idle, `none` for a functions-only PR
  - `classifyRun` with annotation "The job was not acquired by Runner of type hosted even after multiple attempts" → `no_mac`
  - `queueFrom` drops `agent-rejected`, includes a merged `testflight-owed` PR as `owed`
  - `agentHealth`: 2-hour schedule, last run 5 h ago → `late`; disabled → `paused`; last run failed → `failing`
- [ ] **Step 2:** `npx vitest run tools/command-center/logic.test.js` → FAIL. **Step 3:** Implement. **Step 4:** → PASS. **Step 5:** Commit.

### Task 3: The Watch and fix agent

**Files:**
- Create: `docs/agents/watch-and-fix.md`

The instructions say, in this order:
1. Dispatch owed uploads: if any merged PR is labelled `testflight-owed` and no `ios-build` run is queued or in progress, dispatch `ios-build.yml` (`ref: main`, `upload: true`) once and remove the label from all of them.
2. Find problems: Sentry unresolved issues seen in the last 24h; completed runs of `test`, `e2e`, `iOS build` on `main` since the last log comment. A run cancelled with "was not acquired by Runner" is not a problem: if it was a `workflow_dispatch` upload, put `testflight-owed` back on the PRs merged since the last successful upload.
3. For each problem, compute its source key and skip it when an open `agent-fix`/`agent-finding` has that key, or a closed one is labelled `agent-rejected` (unless Sentry's substatus is `regressed`).
4. If the cause is in the code: branch `agent/<key slug>`, failing test first, then the fix, run `npm test`, `npm run lint`, `npm run format:check`, `npm run check:styles`, open a PR labelled `agent-fix` with the source key and a plain-English explanation. Otherwise open an `agent-finding` issue with the cause.
5. Never push to `main`. At most 3 new PRs per run.
6. End with one comment on `Command Center log`: time, what was checked, what was opened.

- [ ] **Step 1:** Write the instructions file. Commit.
- [ ] **Step 2:** Create the cloud task "Watch and fix" (every 2 hours, the Task 1 environment, prompt: "Follow docs/agents/watch-and-fix.md").
- [ ] **Step 3: Prove dedup** (Review Focus 4): fire it twice by hand. Expected: the first run opens PRs or issues for current problems and logs; the second opens nothing new and logs "0 new".
- [ ] **Step 4: Prove the Mac rule** (Review Focus 3): label one already-merged iOS PR `testflight-owed`, start a simulator `ios-build` by hand, fire the task. Expected: no dispatch while it runs; after it finishes, the next fire dispatches once and clears the label.

### Task 4: The dashboard, read side

**Files:**
- Create: `tools/command-center/connectors.js`, `tools/command-center/index.html`, `tools/command-center/app.js`

**Interfaces:**
- Consumes: Task 2 functions; Task 1's recorded tool names.
- Produces (`connectors.js`, each returning plain data, throwing on tool errors): `agentPRs()`, `agentIssues()`, `prDetail(n)` → `{state, merged, mergeable, files, headSha, url}`, `checksFor(sha)`, `iosRuns()` → recent `ios-build` runs with annotations, `sentryIssues()`, `logFeed(limit)` → `[{at, text}]` from `Command Center log` comments, `agents()` → the Claude Code Remote triggers with schedule and last run.
- Page: direction A. Tiles: Crashes 24h, Awaiting you (queue length), Checks (latest `test`/`e2e`/`iOS build` on main via `classifyRun`), TestFlight (`building` / `waiting for a Mac` / `idle`). Left nav: Overview, Approvals, Crashes, Builds. Queue from `queueFrom`. Feed from `logFeed`. Red banner when any `agentHealth` is not `ok` (Review Focus 5). Data loads with `watchTool` where it refreshes and shows when each part was last fetched.

- [ ] **Step 1:** Read the artifacts `pages` and `design` guide topics, and `describe_capabilities` for `mcp`, `db`, `ui`.
- [ ] **Step 2:** Build the three files; logic stays in `logic.js` (imported, not copied).
- [ ] **Step 3:** Publish with `publish_files` (title "Steadwerk Command Center", icon `dashboard`), then `declare_capabilities`: `mcp` with exactly the GitHub, Sentry and Claude Code Remote tools from Task 1, `db`, `ui` without the share bar. Read mode stays `owner`.
- [ ] **Step 4:** Open it on desktop and in the Claude app on the phone. Expected: the real queue, crashes and feed; one column on the phone; a banner if the agent is late.
- [ ] **Step 5:** Commit the three files.

### Task 5: Approve, Reject, owed uploads, and agent controls

**Files:**
- Modify: `tools/command-center/connectors.js` (add actions), `tools/command-center/app.js`, `tools/command-center/index.html`

**Interfaces:**
- Produces (`connectors.js`): `mergePR(n, title)` (squash), `labelPR(n, add[], remove[])`, `commentAndClose(n, text)`, `dispatchUpload()`, `setAgent(id, {enabled, schedule})`, `fireAgent(id)`.
- Approve: disable the button, re-read with `prDetail` + `checksFor` + `iosRuns` (busy = any queued/in_progress), run `approveDecision`; refused → show `reason` on the item and re-enable; ok → `mergePR`, then `dispatchUpload()` for `dispatch`, `labelPR(n, ['testflight-owed'])` for `owe`. A merge answered "already merged" counts as done and does not dispatch (Review Focus 1). Record each action in the artifact `db` log.
- Reject: ask for a reason → `commentAndClose`, label `agent-rejected`.
- Owed: on page open, if any `owed` item and no Mac build busy → one `dispatchUpload()`, remove `testflight-owed` from all.
- Open in VS Code: copies `gh pr checkout <n>`.
- Controls (Builds view): each agent's schedule and health, **Run now** (`fireAgent`), **Pause all agents** / **Resume** (`setAgent` enabled false/true), schedule picker (1, 2, 4, 8 hours).

- [ ] **Step 1:** Implement, reusing Task 2's decisions; no new decision logic outside `logic.js`. If a decision is needed that Task 2 lacks, add it there with its test first.
- [ ] **Step 2:** Republish and redeclare (add the action tools to `mcp`).
- [ ] **Step 3: Prove it** on a throwaway agent PR (a comment-only change under `docs/`): Approve twice quickly from two tabs → one squash commit, no TestFlight (not an iOS path); a second throwaway PR with a deliberate merge conflict → refused with "Has a merge conflict".
- [ ] **Step 4:** Commit.

### Task 6: End-to-end on real data

- [ ] **Step 1:** Let the agent run on its schedule. Take one real `agent-fix` PR for an iOS path from the dashboard on the phone through Approve. Expected: squash commit on `main`, Netlify deploy, exactly one `ios-build` upload run that does not overlap another.
- [ ] **Step 2:** Reject one finding; expected: closed with the reason, labelled `agent-rejected`, not proposed on the next two runs.
- [ ] **Step 3:** Pause all agents; expected: banner shows "paused", no new log comments, Approve still works. Resume.
- [ ] **Step 4:** Add a short `tools/command-center/README.md`: what each label means, how to change an agent's instructions, how to republish the page. Commit.
