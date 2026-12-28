# Command Center, Plan 1: Foundation and Approval Loop — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A private, phone-installable dashboard where crashes (Sentry) and failing checks (GitHub Actions) arrive as findings, an agent prepares a fix pull request for each, and one tap merges it and sends it to TestFlight.

**Architecture:** A new private repo, `steadwerk-command-center`: a Vite + React dashboard and Netlify Functions (the API and the scheduled watchers) on its own Netlify site, with its own Supabase project for auth and data. The fix agent is a GitHub Actions workflow in the same repo that checks out the Steadwerk repo, runs the Claude Code action, opens a PR against Steadwerk `main`, and reports back. The browser never talks to the database directly; every call goes through a function that checks the owner's session.

**Tech Stack:** React 19, Vite 8, Vitest 5, `@supabase/supabase-js` 2, Netlify Functions (Node 22, ESM, scheduled functions), GitHub REST API, Sentry REST API, `anthropics/claude-code-action@v1`.

**Spec:** `docs/superpowers/specs/2026-12-28-agentic-dashboard-design.md` (in the Steadwerk repo).

**Later plans (not in this one):** 2 Code scan + Ideas agents; 3 Inbox (Gmail + Google Chat for kindja@maumeeriverroofing.com); 4 Phone notifications (Web Push).

## Global Constraints

- Nothing reaches Steadwerk `main`, Netlify or TestFlight without the owner pressing Approve.
- One user only: `OWNER_EMAIL=kindja@maumeeriverroofing.com`, signed in with a second factor (session `aal` = `aal2`). Everyone else gets 403.
- No credential is added to the Steadwerk repo's Netlify site or app. GitHub, Sentry, Anthropic and Supabase service keys live only in the Command Center's Netlify env and GitHub Actions secrets.
- Agent fixes are PRs against Steadwerk `main`; Approve squash-merges.
- iOS paths (copied from Steadwerk `.github/workflows/ios-build.yml`): `src/**`, `ios/**`, `public/**`, `index.html`, `package.json`, `package-lock.json`, `capacitor.config.json`, `vite.config.js`, `.env.ios`, `.github/workflows/ios-build.yml`.
- Never dispatch `ios-build.yml` while another `ios-build.yml` run is queued or in progress.
- Monthly Claude spend limit: `$100` default, stored in `settings.monthly_limit_usd`; agents pause at 100%.
- Look: direction A, "command center" (dark, dense): tiles row, approval queue, live feed, left nav; stacks to one column under 720px. Mockup: Steadwerk repo `.superpowers/brainstorm/*/content/layout.html`, card A.

## Review Focus

1. **Approve pressed twice** (double tap, two devices) → merges once, dispatches TestFlight once. Pinned in Task 5.
2. **PR not mergeable at Approve time** (conflict, or a required check failing) → refused with the reason shown; nothing dispatched. Pinned in Task 5.
3. **No Mac available** (`ios-build` cancelled with "not acquired by Runner") → the finding shows "waiting for a Mac" and is re-dispatched later, never "failed". Pinned in Tasks 5 and 6.
4. **The same Sentry issue every 30 minutes** → one finding with a rising count; a resolved issue that comes back reopens it. Pinned in Task 3.
5. **Signed in without a second factor, or as any other account** → 403 and no data. Pinned in Task 2.

## File Structure (new repo `steadwerk-command-center`)

```
package.json, vite.config.js, netlify.toml, index.html, .env.example
public/manifest.webmanifest, public/icon-192.png, public/icon-512.png
supabase/01_schema.sql                      tables, RLS on with no policies
netlify/functions/_lib/http.js              json(), HttpError, handler wrapper
netlify/functions/_lib/auth.js              requireOwner()
netlify/functions/_lib/db.js                adminClient()
netlify/functions/_lib/findings.js          upsertFinding(), transition()
netlify/functions/_lib/sentry.js            listIssues()
netlify/functions/_lib/github.js            PR, merge, dispatch, run queries
netlify/functions/_lib/iosPaths.js          touchesIos()
netlify/functions/_lib/budget.js            monthSpend(), canSpend()
netlify/functions/_lib/agent.js             requestFix()
netlify/functions/api-overview.js           GET dashboard data
netlify/functions/api-approve.js            POST approve
netlify/functions/api-reject.js             POST reject
netlify/functions/api-settings.js           GET/POST limit
netlify/functions/agent-callback.js         POST from the fix workflow (HMAC)
netlify/functions/crash-watch.js            scheduled */30
netlify/functions/check-watch.js            scheduled */10
netlify/functions/ship-pending.js           scheduled */5
.github/workflows/fix-agent.yml             repository_dispatch "prepare-fix"
src/main.jsx, src/App.jsx, src/api.js, src/auth/SignIn.jsx
src/theme.css                               direction A tokens
src/views/Overview.jsx, src/views/Findings.jsx, src/views/Builds.jsx
src/components/Tiles.jsx, ApprovalItem.jsx, Feed.jsx, Nav.jsx
tests mirror each _lib file and component: *.test.js(x) beside it
```

---

### Task 1: Repo, site, database, and the deploy skeleton

**Files:**
- Create: everything under "repo setup" above except `_lib/*` beyond `http.js`/`db.js`, and `supabase/01_schema.sql`.

**Interfaces:**
- Produces: `adminClient(): SupabaseClient` (service role, `persistSession:false`) in `_lib/db.js`; `json(status, body)`, `class HttpError(status, message)`, `wrap(fn)` (catches `HttpError` → its status, anything else → 500 with message) in `_lib/http.js`.
- Produces tables (in `supabase/01_schema.sql`):
  - `findings(id uuid pk default gen_random_uuid(), kind text check in ('crash','check','bug','idea','inbox'), source_key text unique not null, title text not null, summary text, status text not null default 'new' check in ('new','fixing','ready','approving','waiting_for_mac','shipped','rejected','failed','no_fix'), count int not null default 1, pr_number int, pr_url text, needs_ios boolean not null default false, details jsonb not null default '{}', reject_reason text, created_at timestamptz default now(), updated_at timestamptz default now(), last_seen_at timestamptz default now())`
  - `agent_runs(id uuid pk, agent text not null, finding_id uuid references findings on delete set null, started_at timestamptz default now(), finished_at timestamptz, ok boolean, note text, cost_usd numeric(10,4) not null default 0)`
  - `settings(key text pk, value jsonb not null)` seeded with `('monthly_limit_usd', '100')`.
  - RLS enabled on all three, no policies (service role only).

- [ ] **Step 1:** Create the private GitHub repo `steadwerk-command-center` under the same owner as `MRRProduction` (`gh repo create --private`), clone it beside the Steadwerk folder, scaffold Vite + React, add Vitest, `@supabase/supabase-js`, `@netlify/functions`.
- [ ] **Step 2 (owner):** Create a new Supabase project "steadwerk-command-center"; enable MFA (TOTP) in Auth settings; create the owner user `kindja@maumeeriverroofing.com`. Run `supabase/01_schema.sql` in its SQL editor.
- [ ] **Step 3:** Create the Netlify site (`netlify sites:create`), link it, set env: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `OWNER_EMAIL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`. Leave GitHub/Sentry/agent keys for their tasks.
- [ ] **Step 4:** Test `wrap()`: an `HttpError(403,"x")` thrown inside returns `{statusCode:403, body:'{"error":"x"}'}`; a plain `Error("boom")` returns 500 with `"boom"`. Run `npx vitest run netlify/functions/_lib/http.test.js` → FAIL, implement, → PASS.
- [ ] **Step 5:** `npm run build` succeeds; `netlify deploy --prod` serves the empty app. Commit and push.

### Task 2: Owner-only access with a second factor

**Files:**
- Create: `netlify/functions/_lib/auth.js`, `auth.test.js`, `src/auth/SignIn.jsx`, `src/api.js`

**Interfaces:**
- Consumes: `adminClient`, `HttpError`.
- Produces: `requireOwner(event, {admin, ownerEmail = process.env.OWNER_EMAIL}): Promise<{userId: string, email: string}>` — reads `Authorization: Bearer <token>`, `admin.auth.getUser(token)`, decodes the JWT payload for `aal`. Throws `HttpError(401)` with no/invalid token, `HttpError(403,"Not allowed")` for another email, `HttpError(403,"Second factor required")` when `aal !== 'aal2'`. Email compare is case-insensitive.
- Produces (browser): `api(path, {method='GET', body}) : Promise<any>` in `src/api.js`, attaching the current session's access token, throwing `Error(body.error)` on non-2xx.

- [ ] **Step 1: Write the failing tests** in `auth.test.js` with a stub `admin.auth.getUser` and hand-made JWTs (`header.base64url({aal}).sig`):
  - `rejects a missing token` → 401
  - `rejects another account` (`someone@else.com`, aal2) → 403 "Not allowed"
  - `rejects the owner without a second factor` (aal1) → 403 "Second factor required"
  - `accepts the owner with aal2, any letter case` (`Kindja@MaumeeRiverRoofing.com`) → `{userId, email}`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** `SignIn.jsx`: email + password, then enrol TOTP on first sign-in (show the QR from `supabase.auth.mfa.enroll`) or challenge/verify on later ones; only after `aal2` render `App`. Manually verify on the deployed site that the dashboard loads only after the code. Commit.

### Task 3: Findings store and crash watch (Sentry)

**Files:**
- Create: `_lib/findings.js`, `_lib/findings.test.js`, `_lib/sentry.js`, `_lib/sentry.test.js`, `crash-watch.js`
- Modify: `netlify.toml` (schedule)

**Interfaces:**
- Produces: `upsertFinding(admin, {kind, sourceKey, title, summary, details}): Promise<{finding, isNew: boolean, reopened: boolean}>` — new `source_key` inserts with status `new`; an existing one increments `count`, sets `last_seen_at`; if its status is `shipped` or `rejected` and `details.regressed === true`, sets status back to `new` and returns `reopened: true`.
- Produces: `transition(admin, id, from: string[], to: string, patch = {}): Promise<object|null>` — one conditional `update ... where id = ? and status in (from)` returning the row, or `null` if no row matched (someone else moved it first). Every status change in later tasks goes through this.
- Produces: `listIssues({token, org, project, fetch = globalThis.fetch}): Promise<Array<{id, shortId, title, count, permalink, isRegressed}>>` — GET `/api/0/projects/{org}/{project}/issues/?query=is:unresolved&statsPeriod=24h`.
- Produces: `crash-watch` scheduled `*/30 * * * *`: for each issue, `upsertFinding({kind:'crash', sourceKey:'sentry:'+id, title, summary: count+' events in 24h', details:{permalink, shortId, regressed:isRegressed}})`; calls `requestFix(admin, finding, {github})` (Task 4) only when `isNew || reopened`; writes one `agent_runs` row (`agent:'crash-watch'`, `ok`, `note`).
- Env: `SENTRY_AUTH_TOKEN`, `SENTRY_ORG`, `SENTRY_PROJECT` (read the org/project from Steadwerk's Sentry DSN setup).

- [ ] **Step 1: Write the failing tests** (`findings.test.js`, against a small in-memory fake of the `from().select/insert/update` chain):
  - `the same issue twice is one finding with count 2` → second call `isNew:false`, `count:2`
  - `a shipped issue that regresses reopens` → status `new`, `reopened:true`
  - `transition only moves from an allowed status` → `transition(id,['ready'],'approving')` on a `new` row returns `null` and leaves it `new`
- [ ] **Step 2: Write the failing test** (`sentry.test.js`): stubbed fetch returning two issues → mapped shape, `isRegressed` from `substatus === 'regressed'`; non-2xx → throws with Sentry's status.
- [ ] **Step 3:** Run → FAIL. **Step 4:** Implement both. **Step 5:** Run → PASS.
- [ ] **Step 6:** Wire `crash-watch.js` + schedule; deploy; trigger once with `netlify functions:invoke crash-watch`; confirm Steadwerk's current unresolved issues appear in `findings`. Commit.

### Task 4: The fix agent (prepares a PR) and its spend limit

**Files:**
- Create: `_lib/budget.js`, `_lib/budget.test.js`, `_lib/agent.js`, `_lib/agent.test.js`, `agent-callback.js`, `agent-callback.test.js`, `.github/workflows/fix-agent.yml`, `api-settings.js`

**Interfaces:**
- Produces: `monthSpend(admin, now = new Date()): Promise<number>` (sum of `agent_runs.cost_usd` since the 1st, UTC); `canSpend(admin, now): Promise<{ok: boolean, spent: number, limit: number}>` (`ok` when `spent < limit`).
- Produces: `requestFix(admin, finding, {github, now}): Promise<'dispatched'|'paused'|'skipped'>` — `paused` (writes an `agent_runs` row `ok:false, note:'Paused: monthly limit reached'`) when `!canSpend`; `skipped` unless status is `new`; otherwise `transition(['new'],'fixing')` then `github.repositoryDispatch(COMMAND_CENTER_REPO, 'prepare-fix', {finding_id, kind, title, summary, details})` (Task 5 defines `repositoryDispatch`; this task adds it to `github.js` first if Task 5 has not run).
- Produces: `agent-callback` POST, body `{finding_id, ok, pr_number?, pr_url?, cost_usd, note}`, header `X-Signature: sha256=<hex HMAC of raw body with AGENT_CALLBACK_SECRET>`; bad signature → 401. `ok && pr_number` → `transition(['fixing'],'ready',{pr_number, pr_url, needs_ios})` where `needs_ios = touchesIos(files of the PR)` (Task 5's `iosPaths.js`, fetched via `github.prFiles`); `ok && !pr_number` → `no_fix` (the agent found the cause is not in the code); `!ok` → `failed`. Always inserts the `agent_runs` row with `cost_usd`.
- Produces workflow `fix-agent.yml`: `on: repository_dispatch: types: [prepare-fix]`; checks out `M4ume3R1v3rR0of1ng/MRRProduction` with `STEADWERK_TOKEN`; runs `anthropics/claude-code-action@v1` with `ANTHROPIC_API_KEY` and a prompt that: reads CLAUDE.md, investigates the finding, writes a failing test then the fix, runs `npm test`, `npm run lint`, `npm run format:check`, `npm run check:styles`, pushes branch `agent/fix-<finding_id first 8>`, opens a PR whose body explains the cause and fix in plain English, and never pushes to `main`. A final step posts the callback with the PR number and the action's reported `total_cost_usd`.
- `api-settings`: GET `{monthly_limit_usd, spent}`; POST `{monthly_limit_usd: number > 0}`; both behind `requireOwner`.

- [ ] **Step 1: Write the failing tests:**
  - `budget`: runs of $60 and $45 this month and $500 last month → `monthSpend` 105, `canSpend` `{ok:false, limit:100}`; limit raised to 150 → `ok:true`
  - `agent`: over the limit → `'paused'` and no dispatch call; status `fixing` already → `'skipped'`; status `new` under the limit → one dispatch with `finding_id`, status now `fixing`
  - `agent-callback`: wrong signature → 401; good callback with a PR touching `src/App.jsx` → status `ready`, `needs_ios:true`; with a PR touching only `netlify/functions/x.js` → `needs_ios:false`; `ok:true` without a PR → `no_fix`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS.
- [ ] **Step 5:** Add secrets to the Command Center repo (`ANTHROPIC_API_KEY`, `STEADWERK_TOKEN` = fine-grained token on `MRRProduction` with Contents, Pull requests and Actions read/write, `AGENT_CALLBACK_SECRET`, `CALLBACK_URL`) and Netlify env (`GITHUB_TOKEN` for both repos, `AGENT_CALLBACK_SECRET`). Trigger on one real finding; confirm a PR appears on `MRRProduction`, its CI runs, and the finding turns `ready`. Commit.

### Task 5: Approve and Reject

**Files:**
- Create: `_lib/github.js`, `_lib/github.test.js`, `_lib/iosPaths.js`, `_lib/iosPaths.test.js`, `api-approve.js`, `api-approve.test.js`, `api-reject.js`

**Interfaces:**
- Produces: `touchesIos(files: string[]): boolean` matching the Global Constraints list (`src/**` etc., exact names for the files).
- Produces (`github.js`, all taking `{token, fetch}`): `getPR(repo, n) → {mergeable, mergeable_state, head_sha, state}`; `prFiles(repo, n) → string[]`; `checksPassing(repo, sha) → boolean` (every check run concluded `success`/`skipped`/`neutral`); `mergePR(repo, n, title) → {merged, sha}` with `merge_method:'squash'`; `closePR(repo, n, comment)`; `iosBuildBusy(repo) → boolean` (any `ios-build.yml` run `queued` or `in_progress`); `dispatchTestFlight(repo) → void` (`workflow_dispatch` on `ios-build.yml`, `ref:'main'`, `inputs:{upload:'true'}`); `repositoryDispatch(repo, type, payload)`.
- Produces: `api-approve` POST `{finding_id}` → `{status}`. Order: `transition(['ready'],'approving')` (null → 409 "Already being approved"); `getPR` not mergeable or `checksPassing` false → `transition(['approving'],'ready')`, 409 with the reason; `mergePR`; if `needs_ios`: `iosBuildBusy` ? `waiting_for_mac` : (`dispatchTestFlight`, `shipped`); else `shipped`. Any GitHub error after the merge leaves it `waiting_for_mac` when `needs_ios` (the merge happened; only the upload is owed).
- Produces: `api-reject` POST `{finding_id, reason}` → `closePR` with the reason, `transition(['ready','no_fix','failed'],'rejected',{reject_reason})`. A rejected `source_key` is never re-dispatched by `requestFix` unless it regresses (Task 3).

- [ ] **Step 1: Write the failing tests** (stubbed `github`):
  - `touchesIos`: `src/a.js` true, `netlify/functions/x.js` false, `package.json` true, `docs/x.md` false
  - `approve twice merges once` (Review Focus 1): two concurrent calls → one `mergePR`, one `dispatchTestFlight`, the second returns 409
  - `refuses a PR with a conflict` (Review Focus 2): `mergeable:false` → 409 "has a merge conflict", status back to `ready`, no merge
  - `refuses a PR with failing checks` (Review Focus 2) → 409 "checks are failing", no merge
  - `waits when a Mac build is running` (Review Focus 3): `iosBuildBusy:true` → merged, status `waiting_for_mac`, no dispatch
  - `web-only fix ships without TestFlight`: `needs_ios:false` → `shipped`, no dispatch
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5:** Commit.

### Task 6: Check watch and owed TestFlight uploads

**Files:**
- Create: `check-watch.js`, `check-watch.test.js`, `ship-pending.js`, `ship-pending.test.js`
- Modify: `_lib/github.js` (add `recentRuns`, `runAnnotations`), `netlify.toml`

**Interfaces:**
- Consumes: `upsertFinding`, `requestFix`, `transition`, `iosBuildBusy`, `dispatchTestFlight`.
- Produces: `classifyRun(run, annotations): 'ok'|'no_mac'|'failed'` — `no_mac` when any annotation contains "was not acquired by Runner".
- Produces: `check-watch` scheduled `*/10`: for each completed Steadwerk run since the last check (stored in `settings.check_watch_cursor`) of `test`, `e2e`, `iOS build`: `failed` → `upsertFinding({kind:'check', sourceKey:'check:'+workflow+':'+head_sha, ...})` + `requestFix`; `no_mac` on a `workflow_dispatch` run → move the finding that dispatched it (`shipped` with `needs_ios`) back to `waiting_for_mac`, and record an `agent_runs` note "no Mac available"; no finding for `no_mac` itself.
- Produces: `ship-pending` scheduled `*/5`: if any finding is `waiting_for_mac` and `!iosBuildBusy` → `dispatchTestFlight` once, then mark every `waiting_for_mac` finding `shipped` (one upload carries all merged changes).

- [ ] **Step 1: Write the failing tests:**
  - `classifyRun`: annotation "The job was not acquired by Runner of type hosted even after multiple attempts" → `no_mac`; conclusion `failure` without it → `failed`; `success` → `ok`
  - `a dropped upload goes back to waiting, not failed` (Review Focus 3)
  - `ship-pending dispatches once for three waiting findings and marks all shipped`
  - `ship-pending does nothing while a Mac build is busy`
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement. **Step 4:** Run → PASS. **Step 5:** Deploy, invoke `check-watch` once, confirm today's failed runs are classified correctly. Commit.

### Task 7: The dashboard (direction A) and phone install

**Files:**
- Create: `api-overview.js`, `api-overview.test.js`, `src/theme.css`, `src/App.jsx`, `src/components/{Nav,Tiles,ApprovalItem,Feed}.jsx`, `src/views/{Overview,Findings,Builds}.jsx`, `src/components/ApprovalItem.test.jsx`, `public/manifest.webmanifest`, icons
- Modify: `index.html` (manifest link, `apple-mobile-web-app-capable`, theme color)

**Interfaces:**
- Consumes: `requireOwner`, `api()`, `monthSpend`, `iosBuildBusy`.
- Produces: `api-overview` GET → `{tiles:{crashes24h, awaiting, checks:{passing,total}, testflight:'idle'|'building'|'waiting_for_mac'}, spend:{spent, limit}, queue: Finding[] (status in ready, approving, waiting_for_mac, no_fix, failed; newest first), feed: Array<{at, text}> (last 30 agent_runs and finding changes), agentsLate: string[]}`. `agentsLate` lists any watcher whose last `agent_runs` row is older than twice its schedule (crash-watch 60 min, check-watch 20 min, ship-pending 10 min).
- UI: left `Nav` (Overview, Approvals, Crashes, Builds); `Tiles` row (Crashes 24h, Awaiting you, Checks, TestFlight, Spend `$x of $100`); `ApprovalItem` with **Approve & ship**, **View** (opens the PR), **Reject** (asks for a reason), **Open in VS Code** (copies `gh pr checkout <n>` to the clipboard and says "Paste in VS Code's terminal": it works in the existing Steadwerk clone with no extension, where a `vscode://` link would need one); `Feed` on the right. The Spend tile turns amber at 80% of the limit and red at 100% (the 80% phone notification comes with Plan 4). Under 720px: one column, nav becomes a bottom bar, feed moves below the queue. A red banner when `agentsLate` is non-empty or the agents are paused by the limit.
- Approve shows the server's 409 reason inline on the item.

- [ ] **Step 1: Write the failing tests:**
  - `api-overview`: two `ready` + one `shipped` → `awaiting:2`, queue excludes the shipped one; crash-watch last ran 2 h ago → `agentsLate:['crash-watch']`
  - `ApprovalItem`: clicking Approve calls `api('/api-approve', {method:'POST', body:{finding_id}})` once even when clicked twice quickly (button disabled while pending); a 409 shows its message on the item
- [ ] **Step 2:** Run → FAIL. **Step 3:** Implement API, theme, components. **Step 4:** Run → PASS.
- [ ] **Step 5:** Deploy. On the iPhone: open the site in Safari → Share → Add to Home Screen; it opens full-screen with the dark theme, sign-in requires the code, Approve works. Commit.

### Task 8: End-to-end proof on real data

- [ ] **Step 1:** With everything deployed, pick one real open Sentry issue (or create a harmless test error in a Steadwerk preview) and watch it go: finding → `fixing` → PR on `MRRProduction` with CI → `ready` on the dashboard.
- [ ] **Step 2:** Approve from the phone. Confirm: squash commit on `main`, Netlify deploy, and (if `needs_ios`) one `ios-build` run with `upload=true` that does not overlap another iOS build.
- [ ] **Step 3:** Reject a second finding; confirm the PR is closed with the reason and it is not proposed again on the next crash-watch.
- [ ] **Step 4:** Set the limit to `$0.01`; confirm the next new finding shows "Paused: monthly limit reached" and the banner appears; set it back to `$100`.
- [ ] **Step 5:** Write `README.md` in the Command Center repo: env vars and secrets, how to rotate them, how to change the limit. Commit and push.
