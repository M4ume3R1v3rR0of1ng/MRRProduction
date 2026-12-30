# Database migrations

These files are applied **by hand**, in numeric order, through the Supabase SQL
Editor. There is no migration runner and no Supabase CLI link. Numbering is the
only ordering, and several files depend on the one before it.

## Which ones are applied?

Run [`33_migration_ledger.sql`](33_migration_ledger.sql). It prints the answer
itself: the last statement in the file is a select over the ledger, with
anything `missing` sorted to the top.

That is the authoritative answer. The ledger does not trust a log, it probes the
live schema for the object each migration creates. Re-run the file any time to
refresh it, and after a restore or on a fresh environment.

| status         | meaning                                                                             |
| -------------- | ----------------------------------------------------------------------------------- |
| `missing`      | Not run. The `note` names the object that was looked for and not found.             |
| `undetectable` | Cannot be probed. Confirm by hand with checks A, B and C at the bottom of the file. |
| `verified`     | The object that migration creates is present.                                       |

If the result comes back empty, the probes did not run. If it says "Success. No
rows returned" with no grid at all, you are looking at an older copy of the file
that ended on `commit;`: the Supabase SQL Editor only ever shows the result of
the last statement, so that version did its work and reported nothing.

A stale copy that _does_ print a grid is the subtler version of the same
problem, and it looks like good news: it probes what it knew when it was saved
and omits everything added since, so newer migrations are absent from the
output rather than reported as `missing`. The `33` row names the copy that ran —
its note reads `this copy probes through N`. If `N` is lower than the
highest-numbered file in this directory, everything above `N` was never checked.
Re-run the current file before believing a clean result.

Five files leave no distinguishable trace and are marked `undetectable`: `11`
and `13` are `create or replace` fixes over functions `06` and `12` already
created, `22` is an optional data backfill, `23` is a one-off recovery whose only
footprint was a backup table the file tells you to drop, and `42` is superseded
wholesale by `45`, which drops its policy by name. Confirm those five by hand
using checks A through E in the `Verify` block at the bottom of
`33_migration_ledger.sql`.

## Rules

- **Order matters.** Run them low to high. Do not skip.
- **`02` is destructive.** Take a backup first. It rewrites every business table
  to sit behind a company.
- **`15` drops columns.** Also not reversible.
- Everything else is written to be idempotent and safe to re-run, but confirm
  that in the file's own header before relying on it.
- Most files end with a `Verify` block. Run it. Several of them (notably `32`)
  need a manual follow-up when the check comes back wrong.
- **`00_introspect.sql` is read-only** and writes nothing. It is for inspecting an
  unfamiliar database before you touch it.
- **`platform_ownership_check.sql` is read-only** and is the manual check `32`
  needs. It answers "is Steadwerk the platform operator, and is every roofing
  business a client?" in one cell, and names the statement that fixes anything it
  finds wrong. Unnumbered because it is not a migration — run it whenever you need
  the answer.

## Why the service-role key does not save you

Every Netlify function talks to Supabase with the service-role key, which
**bypasses row level security entirely**. Nothing in these files protects a single
line of code in `netlify/functions/`. That job belongs to
[`_shared/tenant.js`](../netlify/functions/_shared/tenant.js), which resolves the
caller once and scopes queries by their company. If you change an isolation rule
in SQL, change it there too.

## The files

| #   | File                                          | What it does                                                                                                                                                                                                                                                                                                        |
| --- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 00  | `00_introspect.sql`                           | Read-only. Inspect the current schema. Writes nothing.                                                                                                                                                                                                                                                              |
| 01  | `01_tenancy_core.sql`                         | The company layer: `companies`, `memberships`, and the helpers every RLS policy calls.                                                                                                                                                                                                                              |
| 02  | `02_tenancy_tables.sql`                       | **Destructive.** Puts every business table behind a company.                                                                                                                                                                                                                                                        |
| 03  | `03_functions.sql`                            | The functions the app and the nightly cron call.                                                                                                                                                                                                                                                                    |
| 04  | `04_security_fixes.sql`                       | Closes four isolation defects found by `scripts/verify-tenant-isolation.mjs`.                                                                                                                                                                                                                                       |
| 05  | `05_storage.sql`                              | Tenant-scopes the photo buckets.                                                                                                                                                                                                                                                                                    |
| 06  | `06_platform_admin.sql`                       | The Owner Console data layer. The only cross-company RPCs.                                                                                                                                                                                                                                                          |
| 07  | `07_billing.sql`                              | Adds the `incomplete` subscription state for self-serve signup.                                                                                                                                                                                                                                                     |
| 08  | `08_usage.sql`                                | Per-company storage usage for the Owner Console.                                                                                                                                                                                                                                                                    |
| 09  | `09_seats.sql`                                | Seat limits. $99/mo includes 10 users, +$10/mo per extra 5.                                                                                                                                                                                                                                                         |
| 10  | `10_platform_admin_role.sql`                  | `platform_admin` becomes a managed role.                                                                                                                                                                                                                                                                            |
| 11  | `11_fix_admin_list.sql`                       | Fix: `admin_list_companies()` threw "column reference created_at is ambiguous".                                                                                                                                                                                                                                     |
| 12  | `12_permission_enforcement.sql`               | Server-side permission enforcement. Job permissions were UI-only before this.                                                                                                                                                                                                                                       |
| 13  | `13_fix_has_perm.sql`                         | Fix: `has_perm()` threw 42883 on a `text = uuid` comparison.                                                                                                                                                                                                                                                        |
| 14  | `14_atomic_material_moves.sql`                | Makes pulling and returning materials atomic.                                                                                                                                                                                                                                                                       |
| 15  | `15_jobs_schema_debt.sql`                     | **Drops columns.** Retires the duplicate names on `jobs`.                                                                                                                                                                                                                                                           |
| 16  | `16_one_time_seat_packs.sql`                  | Crew packs become a one-time purchase. Superseded by 27.                                                                                                                                                                                                                                                            |
| 17  | `17_multi_crew_jobs.sql`                      | One AccuLynx job can carry more than one inventory job.                                                                                                                                                                                                                                                             |
| 18  | `18_enable_rls.sql`                           | Asserts row level security is actually on. Idempotent.                                                                                                                                                                                                                                                              |
| 19  | `19_maintenance_vehicle_swap.sql`             | Take a vehicle off the road and lend its driver a spare.                                                                                                                                                                                                                                                            |
| 20  | `20_inventory_counts.sql`                     | Monthly physical stock counts and book-vs-shelf variance.                                                                                                                                                                                                                                                           |
| 21  | `21_profiles_readable_after_deactivation.sql` | A deactivated employee keeps their name in your records.                                                                                                                                                                                                                                                            |
| 22  | `22_backfill_batch_by_name.sql`               | **Optional** data backfill. Freezes resolvable names onto batch rows.                                                                                                                                                                                                                                               |
| 23  | `23_recover_orphaned_person.sql`              | Reattaches one person's orphaned batch history. Destructive steps are commented out and gated.                                                                                                                                                                                                                      |
| 24  | `24_job_contract_value.sql`                   | Gives a job a real contract value.                                                                                                                                                                                                                                                                                  |
| 25  | `25_vehicle_out_of_service.sql`               | Lets a person ground a vehicle.                                                                                                                                                                                                                                                                                     |
| 26  | `26_training_media.sql`                       | Admin-uploaded training media, plus the `training-media` bucket.                                                                                                                                                                                                                                                    |
| 27  | `27_recurring_seat_packs.sql`                 | Crew packs go back to being a recurring charge. Supersedes 16.                                                                                                                                                                                                                                                      |
| 28  | `28_acculynx_sync_state.sql`                  | Records what actually reached AccuLynx.                                                                                                                                                                                                                                                                             |
| 29  | `29_mfa_enforcement.sql`                      | Requires a second factor from accounts that have one.                                                                                                                                                                                                                                                               |
| 30  | `30_platform_revenue.sql`                     | Per-company and platform-wide monthly revenue.                                                                                                                                                                                                                                                                      |
| 31  | `31_platform_admin_entry.sql`                 | Lets the platform owner enter a tenant they do not belong to.                                                                                                                                                                                                                                                       |
| 32  | `32_platform_company.sql`                     | Marks one company as the operator's own tenant. **Needs a manual check.**                                                                                                                                                                                                                                           |
| 33  | `33_migration_ledger.sql`                     | Records which of the above are applied, by probing the schema.                                                                                                                                                                                                                                                      |
| 34  | `34_complete_maintenance_service.sql`         | "Complete Service" as one atomic step: logs the service to the vehicle, closes the request, and optionally reassigns the driver.                                                                                                                                                                                    |
| 35  | `35_correct_job_return.sql`                   | Lets a `jobs_close` holder correct a wrong returned quantity on a completed job, without re-triggering completion. Refuses if the stock being clawed back has already been pulled for another job.                                                                                                                  |
| 36  | `36_pull_added_job_materials.sql`             | Lets a `jobs_pull` holder FIFO-pull stock for a line added to a job after its initial pull (job already active/completed, not closed), without re-running the whole pull or changing job status.                                                                                                                    |
| 37  | `37_maintenance_service_details.sql`          | Persists what "Complete Service" collects (service type, date, performed-by, cost) onto the ticket itself, instead of losing it once the request closes.                                                                                                                                                            |
| 38  | `38_complete_service_notifies_driver.sql`     | `complete_maintenance_service()` also flips `newforrequester`, so the driver whose vehicle was serviced sees the same "your vehicle" dashboard alert a new request already gives them.                                                                                                                              |
| 39  | `39_oil_due_push_notices.sql`                 | Storage for the oil-change push notification feature: `device_push_tokens` (APNs tokens) and `oil_due_notices` (default-deny, service-role only).                                                                                                                                                                   |
| 40  | `40_oil_due_notices_driver_visibility.sql`    | Adds `driver_id` to `oil_due_notices` and a read-only policy so the assigned driver can see their own notice.                                                                                                                                                                                                       |
| 41  | `41_chat_message_history.sql`                 | `chat_messages` — gives the Steadwerk Assistant a memory; durable, per-user chat history instead of an in-memory thread lost on reload.                                                                                                                                                                             |
| 42  | `42_training_media_platform_only.sql`         | Training media becomes one shared library visible to every company; only a platform admin (Steadwerk) can add or remove a clip. **Superseded by 45.**                                                                                                                                                               |
| 44  | `44_training_media_editable_and_public.sql`   | Training media becomes readable logged-out too, and seeds "The Full Tour" as a real, editable row instead of a hardcoded one.                                                                                                                                                                                       |
| 45  | `45_training_media_company_admin_edit.sql`    | `is_global` splits the library: Steadwerk's global tier (Owner/platform-admin only) alongside each company's own private tier, managed by that company's Admin. **Widened by 56.**                                                                                                                                  |
| 46  | `46_training_media_unread.sql`                | `training_media_reads` — an unread badge on the sidebar's Training tab until a new clip is opened.                                                                                                                                                                                                                  |
| 47  | `47_billing_contact_name.sql`                 | `companies.billing_contact_name` — the signer's name, distinct from the company name, so it can be pulled for custom billing emails.                                                                                                                                                                                |
| 48  | `48_training_assignments.sql`                 | `training_assignments` — one row per (company, clip, person): assign a clip to named people with an optional due date, and record who actually watched it. 45 gave the crew a shelf where everything was equally optional; this directs one clip at one person.                                                     |
| 49  | `49_training_due_notices.sql`                 | **Required if you use assignments.** Two sent-stamps on the assignment drive a heads-up before an assigned clip's due date and a daily nudge once it has passed. 48 showed the date inside the app, which only reached the person who did not need reminding.                                                       |
| 50  | `50_inventory_count_cadence.sql`              | Widens `inventory_counts.period`'s check constraint to accept an ISO week (`2026-W41`) as well as a calendar month (`2026-10`). 20 wrote it month-only, so the database refused a weekly period before the app ever saw it. No column added, no row rewritten.                                                      |
| 51  | `51_correct_job_pull.sql`                     | Lets a `jobs_pull` holder correct a wrong PULL: credits stock back to the exact batches it came from via the line's `consumed` split, and optionally pulls the right item instead, in one write.                                                                                                                    |
| 52  | `52_add_and_pull_job_materials.sql`           | Lets a `jobs_pull` holder add material to a job that is already pulled and pull it in one write — the crew-needs-more-coil case that used to mean building a second job for the same roof. **Extended by 57.**                                                                                                      |
| 53  | `53_oil_due_stall_escalation.sql`             | A filed maintenance request now PAUSES the oil-due escalation instead of silencing that cycle for good — filing one is a statement of intent, not an oil change. Adds `paused_at` and `stall_last_sent_at` to `oil_due_notices`.                                                                                    |
| 54  | `54_billing_email.sql`                        | `companies.billing_email`. 47 added a billing contact name but no address to send to, and the Stripe customer's `email` was never written after creation — so an accounting address that changed could not be corrected anywhere in the app.                                                                        |
| 55  | `55_chat_photos.sql`                          | `chat_messages.photo_url` and the storage policies behind it, so a photo sent to A.N.V.I.L. survives a reload. `chat.js` persisted the turn as the literal "[Photo attached]" and the image lived only in React state until the page went away.                                                                     |
| 56  | `56_training_media_admin_edit_all.sql`        | Any company's Admin may now edit or remove a GLOBAL clip too, which lands for every tenant. Adding one stays Owner-only, and `training_media_global_guard()` holds the two tiers apart.                                                                                                                             |
| 57  | `57_top_up_pulled_job_line.sql`               | Replaces 52's function so a line that has ALREADY been pulled can take more ("pulled 6 OSB, need 9 more"): a second FIFO draw appended to the same line, with `planned` revised and a `toppedUp` stamp. Closes the loop where 52 and 51 each refused it and named the other.                                        |
| 58  | `58_acculynx_server_retry.sql`                | The AccuLynx sync stops being a person's job: `acculynx_sync_candidates()` plus an attempt counter let an hourly function (`netlify/functions/acculynx-retry-sync.js`) finish the paperwork no browser finished. A changed PO resets the counter. Also grants `jobs_close` to `warehouse` in `default_job_perms()`. |
| 59  | `59_last_admin_guard.sql`                     | **Optional.** Refuses to delete, deactivate or demote a company's last active admin while other members remain. Exempts company deletion, service_role and an explicit per-transaction opt-out.                                                                                                                     |
| 60  | `60_training_media_one_shared_library.sql`    | **Read the file's warnings first.** One training library: every company reads every clip. Removes 45's per-company private tier, which had hidden the whole library inside one tenant — and the backfill publishes any genuinely private clip to everyone.                                                          |
| 61  | `61_inventory_catalog.sql`                    | **Required for "Add from library" in Inventory.** `inventory_catalog` — the generic positions a new company stands its catalog up from. Every signed-in user reads it, a platform admin writes it. Importing COPIES a row into that company's own catalog, with no link left behind.                                |
| 62  | `62_delegated_user_management.sql`            | **Required if you grant "Manage Users" to a non-admin role.** `set_member_role()` now accepts `has_perm('users_manage')`, not just the literal `admin` role — with three refusals: no granting admin, no touching an admin's membership, no changing your own role. Mirrored in `_shared/userAdmin.js`.             |
| 63  | `63_delegated_reads_and_branding.sql`         | **Required with 62 if you grant Manage Users or System Settings.** Lets a `users_manage` holder READ the audit log their nav offers — RLS filtered it to admins, so the page came back silently empty — and gives `set_company_branding()` to `settings_manage`. The AccuLynx key and matrix stay admin-only.       |
| 65  | `65_anvil_pro_reorder.sql`                    | **Required for Anvil Pro.** `companies.anvil_pro` / `anvil_pro_comped`, per-item reorder fields on `inventory`, and the reorder settings and approval-queue tables (read-only from the browser). Run before setting the `STRIPE_ANVIL_PRO_*` env vars.                                                              |
| 67  | `67_fleet_shops.sql`                          | **Required for Fleet → Shops.** The `shops` table (read by the company, written by `fleet_edit`), `maintenance_requests.shop_id`, `complete_maintenance_service()` with `p_shop_id` (keeps 38's driver alert), and `link_shop_history()`.                                                                           |
| 68  | `68_acculynx_out_of_date.sql`                 | **Required for "AccuLynx out of date".** Three `jobs` columns recording what our expense line in AccuLynx says and what a later correction says it should be. Drives the Build Jobs badge, the REVISED report and the email to `jobs_close` holders.                                                                |
| 69  | `69_acculynx_change_watch.sql`                | **Run with 68.** A trigger marks any synced job whose materials or PO change, whoever changed them, and the hourly retry flags the cost out of date or moves the job to its new PO. Catches the corrections the browser could not report.                                                                           |
| 70  | `70_notification_prefs.sql`                   | **Required for per-person notification switches.** Table of which notifications each person gets. Admins set anyone's (Settings → Users → Notifications); since 73, people set their own. Copies the old Profile low-stock opt-in across so nobody's alerts change.                                                                                           |
| 71  | `71_edit_maintenance_service.sql`             | **Required for editing a completed maintenance ticket.** Corrects the ticket, its PDF and the truck's service-log entry together.                                                                                                                                                                                   |
| 72  | `72_platform_company_alerts.sql`              | **Required for Settings → Company Alerts**, with 74. Lets a platform admin follow chosen companies without joining them.                                                                                                                                                                       |
| 73  | `73_self_service_notifications.sql`          | **Required for switching your own notifications on the Profile page.** Lets each person save their own switches through `set_my_notification_prefs`, except the ones the company marks required (Settings → Automations, admins only). |
| 74  | `74_company_alert_choices.sql`               | **Required for Settings → Company Alerts.** A choice per notification for each followed company. Followers get only what the company has on in Settings → Automations. Rows saved under 72 follow nothing until re-chosen. |

## Adding a migration

1. Take the next number. Never renumber an existing file.
2. Open with a header saying what it does, what it runs after, and whether it is
   idempotent. Say so loudly if it is destructive.
3. Close with a `Verify` block a person can paste into the SQL Editor.
4. **Add a probe for it** to the do-block in `33_migration_ledger.sql`, then
   re-run that file. A migration with no probe is one nobody can verify later.

## Who owns the platform

Steadwerk is the platform operator and every roofing business, Maumee River
Roofing included, is a tenant inside it. That split lives entirely in data —
`companies.is_platform_company` (`32`) and `profiles.is_platform_admin` (`01`) —
so the code can be right while the database disagrees, silently.

Run [`platform_ownership_check.sql`](platform_ownership_check.sql). It is
read-only, and `problems` is empty when ownership is set up correctly.

If nobody holds platform admin any more — the account that did was deleted, say —
run [`bootstrap_platform_admin.sql`](bootstrap_platform_admin.sql). Also
unnumbered. It puts all three of the things that have to be true back in place:
`is_platform_admin`, an active `admin` membership in the platform tenant, and an
`active_company_id` pointing there. It cannot be done with
`admin_add_company_admin()`, which checks `is_platform_admin()` and so needs a
platform admin to already exist; and the flag alone is not enough, because an
account with no active membership is signed straight back out at the login form
(`src/features/auth/LoginScreen.jsx`) however many privileges it holds.

## Verification scripts

These run against a live database from Node and are not part of `npm test`:

```
node scripts/verify-tenant-isolation.mjs
node scripts/verify-permission-enforcement.mjs
node scripts/verify-atomic-materials.mjs
```
