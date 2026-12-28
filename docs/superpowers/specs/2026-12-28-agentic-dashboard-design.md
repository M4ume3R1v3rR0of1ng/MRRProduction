# Steadwerk Command Center: design

Date: 2026-12-28. Status: approved by the owner 2026-12-28; revised the same day
at his request to run as a Claude artifact instead of its own website.

## Intent

Kindja builds and runs Steadwerk alone. Problems reach him late and by accident:
this month a broken APNs key stopped every push for weeks, and the e2e check failed
on every commit from Dec 1 to Dec 28, and both were found only when someone noticed
a symptom. Customer reports arrive as forwarded emails.

The Command Center is his private control room. Agents work in the background on a
schedule: they watch for crashes and failing checks, scan the code for bugs, and
suggest improvements to the app's productivity and UI. Each finding arrives on one
dashboard with a fix already prepared and tested. Nothing ships until he approves
it, from his desk or his phone. Approving merges the fix and sends it to TestFlight.

## Goals

- Catch crashes, errors and failing checks within a few hours, without anyone
  having to notice a symptom first.
- Arrive at every problem with a prepared fix, its diff and its test results.
- Bring a steady stream of concrete ideas for productivity and UI.
- One-tap approve that merges to `main` and starts the TestFlight upload.
- Usable from his phone through the Claude app.
- Customer emails that report problems become dashboard items instead of
  forwarded messages.

## Non-goals

- Not a feature of Steadwerk. Customers, and staff such as Sam, never see it.
- Not a replacement for GitHub, Sentry or App Store Connect. It reads them and
  acts through them; their own screens stay the source of truth.
- No phone notifications (an artifact cannot send them; accepted by the owner).
- No Google Chat (claude.ai has no Google Chat connector; accepted by the owner).
- No general-purpose mail client: replying to people stays in Gmail.

## Anti-goals: it has failed, even if it works, if

- anything reaches `main`, Netlify or TestFlight without his explicit approval;
- anyone but him can see it or act through it;
- it puts GitHub, Sentry, App Store Connect or Google credentials into the
  Steadwerk app or into the page itself;
- it floods him: the same crash proposed over and over, or ideas he has to wade
  through to find the one real problem;
- it fails silently, the way the push key and the e2e check did. The agents'
  own health is on the dashboard.

## Decisions made with the owner

- **Autonomy:** the agent prepares the fix and waits for approval. Never ships
  on its own.
- **Runs in the cloud** so it works while his PC is off.
- **Form:** a private Claude artifact, opened in claude.ai or the Claude app on
  his phone. Not its own website (the first version of this design); he chose
  the artifact knowing it means no phone notifications and Gmail only.
- **Look:** direction A, "command center": dark and dense. Live numbers across the
  top (crashes in 24h, items awaiting him, checks passing, TestFlight state), the
  approval queue in the middle, a feed of agent activity on the right, and a left
  nav (Overview, Approvals, Crashes, Ideas, Builds, Inbox). On a phone it stacks:
  numbers, then the approval queue, with Approve and View on each item.
  Mockup: `.superpowers/brainstorm/*/content/layout.html`, card A.
- **Inbox account:** kindja@maumeeriverroofing.com (Gmail).
- **A usage limit**, set by the writer at his request (below).

## Approaches considered

| | Form | Trade-off | Verdict |
|---|---|---|---|
| A1 | Cloud agents + own website (Netlify, Supabase, MFA login) | Phone notifications, Google Chat possible; a website, login and server secrets to build and secure | First choice, replaced |
| A2 | Cloud agents + Claude artifact | No website, login or secrets to build; acts through his connectors; no notifications, Gmail only | **Chosen** |
| B | On his PC, inside VS Code | Only watches while the PC is on; not on the phone | Rejected |
| C | Inside Steadwerk's Owner Console | Puts deploy credentials in the customer app | Dropped |

## How it fits together

```
 Sentry ─┐   Claude Code cloud      ┌─> pull request, label agent-fix ─┐
 Actions ┼─> tasks on a schedule ───┤                                  ├─> artifact
 code ───┤   (Steadwerk repo)       └─> issue, label agent-finding ────┘  (dashboard)
 Gmail ──┘                              or agent-idea                         │ Approve
                                                                              v
                             squash-merge PR (GitHub connector) ─> Netlify deploys main
                             ─> ios-build upload=true when iOS paths changed
```

**GitHub is the record.** There is no separate findings database. A prepared fix is
a pull request labelled `agent-fix`; a finding with no code fix (the cause is
outside the repo, such as no Mac available) is an issue labelled `agent-finding`;
an idea is an issue labelled `agent-idea`. Each carries a hidden source key in its
body, `<!-- agent-source: sentry:<issue id> -->`, `check:<workflow>:<sha>`,
`scan:<path>:<summary hash>` or `mail:<message id>`, which is how duplicates are
recognised.

### The dashboard (artifact)

- A private artifact (read mode `owner`). It uses his claude.ai connectors with
  his own credentials; nothing secret is in the page, and anyone else who opens
  it gets no data.
- Reads: GitHub (agent PRs and issues, their checks, Actions runs), Sentry
  (unresolved issues), Claude Code Remote (the agents' scheduled tasks and their
  last runs), Gmail (Plan 3).
- Acts: Approve, Reject, Build this idea, pause or change the agents' schedule.
- Keeps in the artifact's own database only what GitHub does not hold: his
  settings (schedules, paused) and a log of his own actions.

### Agents

Claude Code cloud tasks running against the Steadwerk repo, with its CLAUDE.md,
memory rules and checks. Their instructions are versioned in the repo
(`docs/agents/*.md`) so a change to an agent is a reviewed commit.

| Agent | Default schedule | Reads | Produces |
|---|---|---|---|
| Watch and fix | every 2 hours | Sentry issues, GitHub Actions runs (`test`, `e2e`, `iOS build`) | an `agent-fix` PR per new or regressed problem whose cause is in the code; an `agent-finding` issue otherwise; dispatches owed TestFlight uploads |
| Code scan | nightly | the codebase, recent commits | `agent-fix` PRs for real bugs; no style nits |
| Ideas | weekly | the app's screens and code, recent findings | 3 to 5 `agent-idea` issues, each with what it changes and why |
| Inbox | every 2 hours | Gmail for kindja@maumeeriverroofing.com | an `agent-finding` issue when a message reports a problem or asks for a change, with sender, subject, a short excerpt and a link back; nothing else kept |

Rules every agent follows:

- Never push to `main`. A fix is a branch `agent/<source key slug>` and a PR whose
  body explains the cause and the fix in plain English, with a failing test that
  the fix makes pass, and Steadwerk's checks (`npm test`, `npm run lint`,
  `npm run format:check`, `npm run check:styles`) passing.
- Before acting on a source key, look for an open PR or issue with it (skip), or a
  closed one labelled `agent-rejected` (skip unless Sentry marks the issue
  regressed).
- An idea is not built until he presses **Build this**, which labels the issue
  `build-this`; the next agent run turns it into an `agent-fix` PR.
- Each run ends by posting a one-line summary (what it looked at, what it opened)
  as a comment on a pinned issue `Command Center log`, which the dashboard shows
  as the feed.

### Approve

1. The page re-reads the PR: if it is not mergeable, or its checks are not all
   passing, Approve is refused with the reason.
2. Squash-merge into `main` (Netlify then deploys as it does today).
3. If the PR changed iOS paths (those `ios-build.yml` watches: `src/**`, `ios/**`,
   `public/**`, `index.html`, `package.json`, `package-lock.json`,
   `capacitor.config.json`, `vite.config.js`, `.env.ios`,
   `.github/workflows/ios-build.yml`): if no `ios-build` run is queued or running,
   dispatch it with `upload=true`; otherwise label the merged PR `testflight-owed`.
   Owed uploads are dispatched by the next agent run or the next time the
   dashboard opens, whichever comes first, once no Mac build is running. On
   2026-12-28 three uploads were dropped because each started while another iOS
   build held the only Mac.
4. A run cancelled with "was not acquired by Runner" is shown as "waiting for a
   Mac", never as a failure, and its PRs go back to `testflight-owed`.

**Reject** closes the PR (or issue) with his reason as a comment and labels it
`agent-rejected`. **View** opens the PR. **Open in VS Code** copies
`gh pr checkout <n>` for the terminal in his existing clone.

### Usage limit

Cloud tasks use his Claude plan's usage, not a separate bill, so the limit is how
often the agents run. The dashboard shows each agent's schedule and runs this
month, lets him change a schedule, and has one **Pause all agents** switch.
Approving work already prepared still works while paused.

### Agent health

The dashboard shows a red banner when an agent's last run is older than twice its
schedule, or its last run failed, so a silent stop is visible.

## Constraints

- iOS builds need GitHub's hosted Macs (`xcode-27`), apparently one at a time.
- Steadwerk's CI checks and style ratchet apply to every agent PR unchanged.
- The GitHub and Sentry connectors must be added to his claude.ai account; Gmail
  and Claude Code Remote already are. The page gets only the Claude Code Remote
  tools for triggers (list, create, update, delete, fire), not sessions.
- The artifact only runs while open; anything that must happen on its own is the
  agents' job.

## Calls made in writing this up (owner to check)

- **Source lives in the Steadwerk repo** (`tools/command-center/`), with its logic
  tested by the existing Vitest setup. With no website or secrets, a separate repo
  no longer buys anything.
- **Default schedules** above, chosen to keep plan usage modest; he can change them.
- **Squash-merge** on Approve, one commit per approved change, as `main` has today.

## Left to the builder

- Exact connector tool names and argument shapes (read with `describeTool` once
  connected; never guessed).
- Exact visual design within direction A.
