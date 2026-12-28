# Steadwerk Command Center: design

Date: 2026-12-28. Status: approved by the owner 2026-12-28.

## Intent

Kindja builds and runs Steadwerk alone. Problems reach him late and by accident:
this month a broken APNs key stopped every push for weeks, and the e2e check failed
on every commit from Dec 1 to Dec 28, and both were found only when someone noticed
a symptom. Customer reports arrive as forwarded emails and chat messages.

The Command Center is his private control room. Agents work in the background
around the clock: they watch for crashes and errors, scan the code for bugs, and
suggest improvements to the app's productivity and UI. Each finding arrives on one
dashboard with a fix already prepared and tested. Nothing ships until he approves
it, from his desk or his phone. Approving merges the fix and sends it to TestFlight.

## Goals

- Catch crashes, errors and failing checks within the hour, without anyone having
  to notice a symptom first.
- Arrive at every problem with a prepared fix, its diff and its test results.
- Bring a steady stream of concrete ideas for productivity and UI.
- One-tap approve that merges to `main` and starts the TestFlight upload.
- Usable from a phone, with a notification when something needs him.
- Customer emails and Google Chat messages that report problems become dashboard
  items instead of forwarded messages.

## Non-goals

- Not a feature of Steadwerk. Customers, and staff such as Sam, never see it.
- Not a replacement for GitHub, Sentry or App Store Connect. It reads them and
  acts through them; their own screens stay the source of truth.
- Not an App Store app. It installs to the home screen as a web app.
- No general-purpose chat client: email and Google Chat feed it findings, and
  replying to people stays in Gmail and Google Chat.

## Anti-goals: it has failed, even if it works, if

- anything reaches `main`, Netlify or TestFlight without his explicit approval;
- it can be reached or driven by anyone but him;
- it puts GitHub, App Store Connect or Google credentials into the Steadwerk app
  that customers use;
- it floods him: the same crash reported fifty times, or ideas he has to wade
  through to find the one real problem;
- it fails silently, the way the push key and the e2e check did. The agents'
  own health is on the dashboard.

## Decisions made with the owner

- **Autonomy:** the agent prepares the fix and waits for approval. Never ships
  on its own.
- **Where it runs:** in the cloud (option A), so it works while his PC is off.
  Not on his PC inside VS Code (option B, rejected: watches only while the PC is
  on; unreachable from the phone). Not inside Steadwerk's Owner Console
  (rejected: puts deploy credentials in the customer-facing app).
- **Phone:** the same dashboard, laid out for a phone, installable to the home
  screen, with notifications.
- **Look:** direction A, "command center": dark and dense. Live numbers across the
  top (crashes in 24h, items awaiting him, checks passing, TestFlight state), the
  approval queue in the middle, a live feed of agent activity on the right, and a
  left nav (Overview, Approvals, Crashes, Ideas, Builds, Inbox). On a phone it
  stacks: numbers, then the approval queue, with Approve and View on each item.
  Mockup: `.superpowers/brainstorm/*/content/layout.html`, card A.

## Approaches considered

| | Where it runs | Trade-off | Verdict |
|---|---|---|---|
| A | Cloud agents on a schedule, web dashboard | Runs 24/7, reachable from the phone; fixes reviewed on the dashboard or GitHub rather than inside VS Code | **Chosen** |
| B | On his PC, inside VS Code | Closest to the editor; only watches while the PC and VS Code are on; not on the phone | Rejected |
| C | Inside Steadwerk's Owner Console | Reuses the app's login and UI; puts deploy credentials in the customer app | Dropped |

## How it fits together

```
 Sentry ─┐                      ┌─> pull request (fix + tests, CI runs) ─┐
 CI runs ┼─> agents (cloud, ────┤                                        ├─> dashboard
 code ───┤    scheduled)        └─> idea / finding record ───────────────┘      │
 Gmail ──┤                                                                      │ Approve
 G Chat ─┘                                                                      v
                                            merge PR into main ─> ios-build (upload=true)
                                                                 ─> Netlify deploys main
```

### Agents

Each is a scheduled job that runs Claude Code against the Steadwerk repo, with the
same CLAUDE.md, memory rules and checks a person's session uses.

| Agent | Runs | Reads | Produces |
|---|---|---|---|
| Crash watch | every 30 min | Sentry issues, Netlify function errors | a finding per new or regressed issue, grouped by Sentry fingerprint; a fix PR when the cause is in the code |
| Check watch | on every CI run | GitHub Actions results for `test`, `e2e`, `iOS build` | a finding when a check fails, with the cause; a fix PR when the fix is in the repo; "infrastructure" label when it is not (e.g. no Mac available) |
| Code scan | nightly | the codebase, recent commits | findings for real bugs, each with a fix PR; no style nits |
| Ideas | weekly | the app's screens and code, recent findings | 3 to 5 concrete ideas for productivity and UI, each with what it changes and why |
| Inbox | every 15 min | Gmail and Google Chat for kindja@maumeeriverroofing.com (Google Workspace) | a finding when a message reports a problem or request, linked to the message |

Rules every agent follows:

- A fix is a pull request against `main`, never a push to `main`. CI must pass on
  it before it can show as ready. This is the one place the repo's "commit
  straight to main" rule does not apply to work in progress; what reaches `main`
  is still only what he approved.
- An idea is not built until he approves the idea. Approving an idea starts an
  agent run that turns it into a fix PR, which he approves again before it ships.
- Duplicates fold into the existing finding (same Sentry fingerprint, same
  failing check, same file and cause) and bump its count.
- Each run records success or failure, and a run that has not happened on time
  shows on the dashboard as a warning.

### Approve

One button, two effects, in this order:

1. Merge the PR into `main` (Netlify then deploys the web app and functions as it
   does today).
2. If the change touches what the iOS app bundles (the same paths `ios-build.yml`
   watches), dispatch `ios-build.yml` with `upload=true`. If GitHub cannot get a
   Mac, the dashboard shows "waiting for a Mac" and retries, rather than reporting
   a failure.

Also on every item: **View** (the diff, test results, and the agent's
explanation in plain English), **Reject** (closes the PR, records why, so the
agent does not propose it again) and **Open in VS Code** (a `vscode://` link that
checks out the PR branch).

### Dashboard

- A web app, its own Netlify site, separate from steadwerk.com.
- Installable to the iPhone home screen; Web Push notifications when an item
  needs approval or a new crash appears (iOS supports Web Push for home-screen
  web apps).
- Data: findings, ideas, agent runs and notification subscriptions in a database
  owned by the Command Center, not in Steadwerk's tables.

### Access and credentials

- Sign-in for one person only, with a second factor (TOTP, as Steadwerk's MFA
  already does). Every other account is refused.
- Credentials live only in the Command Center's own server environment: GitHub
  (scoped to this repo: pull requests, contents, actions), Sentry (read), App
  Store Connect (read builds), Google (Gmail read, Chat read), Anthropic (agents).
  None are added to Steadwerk's Netlify site or app.

## Constraints

- iOS builds need GitHub's hosted Macs (`xcode-27`); nobody on the team has one,
  and availability is not guaranteed (two runs on 2026-12-28 were cancelled for
  lack of one).
- Steadwerk's CI checks (`test`, `e2e`, `iOS build`) and its style ratchet apply
  to every agent PR unchanged.
- Agents run on paid Claude usage; the schedules above set the cost.

### Usage limit (owner asked for one)

- A monthly limit on the agents' Claude spend, **$100 by default**, changeable on
  the dashboard. The dashboard shows spend against it at all times.
- At 80% he gets a notification. At 100% the agents pause until the next month
  or until he raises the limit, and the dashboard says so plainly. Approving an
  item already prepared still works while paused.
- The always-on checks stay cheap: crash watch and check watch are plain API
  lookups and call Claude only when something new turns up. The nightly scan
  and weekly ideas run are the main cost.

### Inbox scope

- One account: kindja@maumeeriverroofing.com, a Google Workspace account with
  both Gmail and Google Chat. Connecting may need his approval as the Workspace
  admin.
- The agent reads new messages but stores only those that report a problem or
  ask for a change in Steadwerk: the sender, the subject, a short excerpt and a
  link back. Everything else is not kept.

## Calls made in writing this up (owner to check)

- **Its own repository**, not a folder in the Steadwerk repo. It keeps the Command
  Center's credentials, CI and deploys apart from the customer app, and stops its
  own changes from triggering Steadwerk's iOS builds.
- **Its own database** (a separate Supabase project), for the same reason.
- **Squash-merge** on Approve, so `main` keeps one commit per approved change, as it
  has today.
- **The $100 default limit and the inbox filter** above, set at his request.
- **No overlapping Mac builds.** Approve waits for any running iOS build before
  dispatching TestFlight: on 2026-12-28 three uploads were dropped because each
  started while another iOS build held the only available Mac.
- **Crash watch reads Sentry first.** Netlify function errors are a second source
  where Sentry does not already capture them.

## Left to the builder

- Where the scheduled agents run (GitHub Actions with the Claude Code action, or
  Claude Code cloud scheduled tasks), as long as they run without his PC.
- The dashboard's framework, database and hosting details, within the
  constraints above.
- Exact visual design within direction A.
- Grouping rules for duplicates, beyond the examples given.
