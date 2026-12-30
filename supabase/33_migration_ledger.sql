-- Phase 33 — write down which of these files have actually been run.
--
-- Run after 32. Idempotent, non-destructive, and safe to re-run any time.
--
-- THE PROBLEM
--
-- Files 01 through 32 are applied by hand in the Supabase SQL Editor. Nothing in
-- the database records that this happened. After a gap, or on a second environment,
-- there is no way to answer "is 28 in yet?" short of hunting for a column and
-- guessing. Most of these files are idempotent, so re-running the wrong one is
-- usually harmless — but 02 is explicitly destructive and 15 drops columns, so
-- "just run them all again" is not a safe default.
--
-- WHAT THIS DOES
--
-- Creates public.schema_migrations and then PROBES the live schema for one
-- signature object per migration. It does not take anyone's word for it: a row is
-- marked present because the function, table, column, index or constraint that
-- migration creates is actually there right now.
--
-- So this is a detector, not a log. Re-running it re-probes and refreshes every
-- row, which is what makes it useful after a restore or on a fresh environment.
--
-- FIVE FILES CANNOT BE DETECTED, by their nature:
--
--   11 and 13 are bug fixes that CREATE OR REPLACE a function 06 and 12 already
--   created. The function exists either way, so presence proves nothing about
--   which version is installed. They are recorded as 'undetectable'.
--
--   22 is an optional data backfill that writes no schema. Same treatment.
--
--   23 is a one-off data recovery whose only schema footprint was a dated backup
--   table you are meant to DROP once the recovery is done. Probing for that table
--   reported "missing" on every correctly-finished recovery — the desired end
--   state read as an alarm.
--
--   42 was probed by the policy it created, which 45 then drops BY NAME before
--   installing its replacement (see 45 line 70). So the probe could only ever
--   report missing once 45 was in, forever, on every healthy database. 42's own
--   state is moot anyway: 45 supersedes it wholesale, so a verified 45 is the
--   thing worth reading.
--
-- For those five, check `note` and confirm by hand. Everything else is verified.
--
-- WHY THIS MATTERS, AND WHY 23 AND 42 MOVED
--
-- The output below puts 'missing' first because those are the rows that need
-- action. 23 and 42 sat permanently at the top of that list on a database with
-- nothing wrong with it. Two standing false alarms in the "needs action" section
-- is how a reader learns to skip the section, which costs more than the two rows
-- were ever worth. A probe that cannot come back true is not a probe.

begin;

create table if not exists public.schema_migrations (
  filename    text primary key,
  present     boolean,
  -- 'verified'     — the signature object was found; the migration is in.
  -- 'missing'      — it was not found; the migration has almost certainly not run.
  -- 'undetectable' — nothing about this file leaves a distinguishable trace.
  status      text not null default 'missing',
  note        text,
  checked_at  timestamptz not null default now()
);

-- Immediately after the create, and before anything else touches the table: the
-- SQL Editor's advisor reads statements in order and warns about a table that is
-- created without RLS following right behind it.
--
-- Only the platform operator needs to read this, and nothing should write it from
-- a browser session. Service role (which bypasses RLS) and platform admins only.
alter table public.schema_migrations enable row level security;

-- Guarded create rather than `drop policy if exists` + `create policy`. The two
-- are equivalent here, but DROP makes the SQL Editor flag the whole script as
-- containing destructive operations, and this file is meant to be the one thing
-- in this directory you can run without reading it twice.
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public'
      and tablename  = 'schema_migrations'
      and policyname = 'schema_migrations_platform_admin_read'
  ) then
    create policy schema_migrations_platform_admin_read on public.schema_migrations
      for select using (public.is_platform_admin());
  end if;
end $$;

comment on table public.schema_migrations is
  'Which supabase/*.sql files are applied to this database. Populated by probing the live schema, not by trusting a log. Re-run supabase/33_migration_ledger.sql to refresh.';

-- ─────────────────────────────────────────────────────────────────────────────
-- Probe helpers. Each returns true when the named object exists.
-- ─────────────────────────────────────────────────────────────────────────────
create or replace function public._mig_has_function(fn text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = fn
  );
$$;

create or replace function public._mig_has_table(tbl text, sch text default 'public')
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = sch and c.relname = tbl and c.relkind in ('r', 'p')
  );
$$;

create or replace function public._mig_has_column(tbl text, col text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = tbl and column_name = col
  );
$$;

create or replace function public._mig_has_index(idx text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = idx and c.relkind = 'i'
  );
$$;

create or replace function public._mig_has_policy(pol text, tbl text, sch text default 'public')
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from pg_policies
    where schemaname = sch and tablename = tbl and policyname = pol
  );
$$;

create or replace function public._mig_has_constraint(con text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from pg_constraint where conname = con);
$$;

create or replace function public._mig_rls_on(tbl text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select coalesce((
    select c.relrowsecurity from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relname = tbl
  ), false);
$$;

create or replace function public._mig_has_bucket(b text)
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (select 1 from storage.buckets where id = b);
$$;

-- Unlike _mig_has_policy, this checks WHO a policy applies to, not just whether it
-- exists by name - needed for 44, which widens an existing policy's roles rather
-- than creating a differently-named one.
create or replace function public._mig_policy_has_role(pol text, tbl text, role_name text, sch text default 'public')
returns boolean language sql stable set search_path = public, pg_temp as $$
  select exists (
    select 1 from pg_policies
    where schemaname = sch and tablename = tbl and policyname = pol
      and role_name = any(roles)
  );
$$;

-- Record one probe result.
create or replace function public._mig_record(fname text, found boolean, why text)
returns void language sql set search_path = public, pg_temp as $$
  insert into public.schema_migrations (filename, present, status, note, checked_at)
  values (fname, found, case when found then 'verified' else 'missing' end, why, now())
  on conflict (filename) do update
    set present    = excluded.present,
        status     = excluded.status,
        note       = excluded.note,
        checked_at = excluded.checked_at;
$$;

-- ─────────────────────────────────────────────────────────────────────────────
-- The probes. One signature object per migration, chosen as the thing that file
-- creates which nothing else does.
-- ─────────────────────────────────────────────────────────────────────────────
do $$
begin
  perform public._mig_record('01_tenancy_core.sql',
    public._mig_has_table('companies') and public._mig_has_table('memberships'),
    'tables companies + memberships');

  perform public._mig_record('02_tenancy_tables.sql',
    public._mig_has_column('jobs', 'company_id'),
    'jobs.company_id');

  perform public._mig_record('03_functions.sql',
    public._mig_has_function('archive_old_audit_logs'),
    'function archive_old_audit_logs()');

  perform public._mig_record('04_security_fixes.sql',
    public._mig_has_table('company_secrets'),
    'table company_secrets');

  perform public._mig_record('05_storage.sql',
    public._mig_has_policy('tenant_objects_select', 'objects', 'storage'),
    'storage.objects policy tenant_objects_select');

  perform public._mig_record('06_platform_admin.sql',
    public._mig_has_function('admin_list_companies'),
    'function admin_list_companies()');

  perform public._mig_record('07_billing.sql',
    public._mig_has_constraint('companies_subscription_status_check'),
    'constraint companies_subscription_status_check (adds the incomplete state)');

  perform public._mig_record('08_usage.sql',
    public._mig_has_function('admin_storage_usage'),
    'function admin_storage_usage()');

  perform public._mig_record('09_seats.sql',
    public._mig_has_function('company_seat_status'),
    'function company_seat_status()');

  perform public._mig_record('10_platform_admin_role.sql',
    public._mig_has_function('admin_list_platform_admins'),
    'function admin_list_platform_admins()');

  perform public._mig_record('12_permission_enforcement.sql',
    public._mig_has_function('has_perm'),
    'function has_perm()');

  perform public._mig_record('14_atomic_material_moves.sql',
    public._mig_has_function('commit_job_materials'),
    'function commit_job_materials()');

  -- Inverted on purpose: 15 DROPS the legacy duplicate columns, so the migration
  -- is in when jobs."name" is gone.
  perform public._mig_record('15_jobs_schema_debt.sql',
    not public._mig_has_column('jobs', 'name'),
    'legacy jobs."name" column removed');

  perform public._mig_record('16_one_time_seat_packs.sql',
    public._mig_has_function('record_seat_pack_purchase'),
    'function record_seat_pack_purchase()');

  perform public._mig_record('17_multi_crew_jobs.sql',
    public._mig_has_index('jobs_company_acculynx_job_id_idx'),
    'index jobs_company_acculynx_job_id_idx');

  perform public._mig_record('18_enable_rls.sql',
    public._mig_rls_on('jobs') and public._mig_rls_on('inventory'),
    'row level security on jobs + inventory');

  perform public._mig_record('19_maintenance_vehicle_swap.sql',
    public._mig_has_function('assign_replacement_vehicle'),
    'function assign_replacement_vehicle()');

  perform public._mig_record('20_inventory_counts.sql',
    public._mig_has_table('inventory_counts'),
    'table inventory_counts');

  perform public._mig_record('21_profiles_readable_after_deactivation.sql',
    public._mig_has_function('shares_company_any_status'),
    'function shares_company_any_status()');

  -- 23 is not probed here; it is recorded as 'undetectable' below. Its only
  -- schema trace was a backup table the recovery tells you to drop afterwards.

  perform public._mig_record('24_job_contract_value.sql',
    public._mig_has_column('jobs', 'contract_value'),
    'jobs.contract_value');

  perform public._mig_record('25_vehicle_out_of_service.sql',
    public._mig_has_column('vehicles', 'oos_reason'),
    'vehicles.oos_reason');

  perform public._mig_record('26_training_media.sql',
    public._mig_has_table('training_media') and public._mig_has_bucket('training-media'),
    'table training_media + storage bucket training-media');

  perform public._mig_record('27_recurring_seat_packs.sql',
    public._mig_has_column('companies', 'recurring_seat_packs'),
    'companies.recurring_seat_packs');

  perform public._mig_record('28_acculynx_sync_state.sql',
    public._mig_has_column('jobs', 'report_uploaded_at'),
    'jobs.report_uploaded_at');

  perform public._mig_record('29_mfa_enforcement.sql',
    public._mig_has_function('mfa_satisfied'),
    'function mfa_satisfied()');

  perform public._mig_record('30_platform_revenue.sql',
    public._mig_has_function('admin_revenue_summary'),
    'function admin_revenue_summary()');

  perform public._mig_record('31_platform_admin_entry.sql',
    public._mig_has_function('is_visiting_company'),
    'function is_visiting_company()');

  perform public._mig_record('32_platform_company.sql',
    public._mig_has_column('companies', 'is_platform_company'),
    'companies.is_platform_company');

  perform public._mig_record('33_migration_ledger.sql',
    public._mig_has_table('schema_migrations'),
    'this file');

  perform public._mig_record('34_complete_maintenance_service.sql',
    public._mig_has_function('complete_maintenance_service'),
    'function complete_maintenance_service()');

  perform public._mig_record('35_correct_job_return.sql',
    public._mig_has_function('correct_job_return'),
    'function correct_job_return()');

  perform public._mig_record('36_pull_added_job_materials.sql',
    public._mig_has_function('pull_added_job_materials'),
    'function pull_added_job_materials()');

  perform public._mig_record('37_maintenance_service_details.sql',
    public._mig_has_column('maintenance_requests', 'service_type'),
    'maintenance_requests.service_type');

  -- create-or-replace on the SAME function 34 already created, so presence
  -- alone proves nothing (same shape as check A/B for 11/13 below) — this
  -- checks the installed body actually sets the flag 38 adds, not just that
  -- a function by this name exists.
  perform public._mig_record('38_complete_service_notifies_driver.sql',
    coalesce((
      select pg_get_functiondef(p.oid) like '%newforrequester%'
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'complete_maintenance_service'
    ), false),
    'function complete_maintenance_service() body sets newforrequester');

  perform public._mig_record('39_oil_due_push_notices.sql',
    public._mig_has_table('device_push_tokens') and public._mig_has_table('oil_due_notices'),
    'tables device_push_tokens + oil_due_notices');

  perform public._mig_record('40_oil_due_notices_driver_visibility.sql',
    public._mig_has_column('oil_due_notices', 'driver_id'),
    'oil_due_notices.driver_id');

  perform public._mig_record('41_chat_message_history.sql',
    public._mig_has_table('chat_messages'),
    'table chat_messages');

  -- 42 is not probed here; it is recorded as 'undetectable' below. 45 drops the
  -- policy it created, by name, so the probe could only ever report missing.

  perform public._mig_record('44_training_media_editable_and_public.sql',
    public._mig_policy_has_role('training_media_row_select', 'training_media', 'anon'),
    'training_media policy training_media_row_select includes anon');

  perform public._mig_record('45_training_media_company_admin_edit.sql',
    public._mig_has_column('training_media', 'is_global'),
    'training_media.is_global');

  perform public._mig_record('46_training_media_unread.sql',
    public._mig_has_table('training_media_reads'),
    'table training_media_reads');

  perform public._mig_record('47_billing_contact_name.sql',
    public._mig_has_column('companies', 'billing_contact_name'),
    'companies.billing_contact_name');

  perform public._mig_record('48_training_assignments.sql',
    public._mig_has_table('training_assignments'),
    'table training_assignments');

  perform public._mig_record('49_training_due_notices.sql',
    public._mig_has_column('training_assignments', 'heads_up_sent_at'),
    'training_assignments.heads_up_sent_at');

  -- Probed by the constraint's DEFINITION, not its existence: 20 already created
  -- inventory_counts_period_fmt, and 50 only widens the pattern it checks. So
  -- _mig_has_constraint would read 'verified' on a database that has 20 and not
  -- 50 — the same trap as 11/13 and 38, and solved the same way.
  perform public._mig_record('50_inventory_count_cadence.sql',
    coalesce((
      select pg_get_constraintdef(oid) like '%-W%'
      from pg_constraint
      where conrelid = 'public.inventory_counts'::regclass
        and conname = 'inventory_counts_period_fmt'
    ), false),
    'constraint inventory_counts_period_fmt also accepts the ISO week shape');

  perform public._mig_record('51_correct_job_pull.sql',
    public._mig_has_function('correct_job_pull'),
    'function correct_job_pull');

  perform public._mig_record('52_add_and_pull_job_materials.sql',
    public._mig_has_function('add_and_pull_job_materials'),
    'function add_and_pull_job_materials');

  -- 53 only adds two columns to 39's oil_due_notices, so the columns are the
  -- probe rather than the table, which 39 creates. stall_last_sent_at is the
  -- distinctive half: nothing before 53 has any notion of a stalled notice.
  perform public._mig_record('53_oil_due_stall_escalation.sql',
    public._mig_has_column('oil_due_notices', 'stall_last_sent_at')
      and public._mig_has_column('oil_due_notices', 'paused_at'),
    'oil_due_notices.stall_last_sent_at + paused_at');

  perform public._mig_record('54_billing_email.sql',
    public._mig_has_column('companies', 'billing_email'),
    'companies.billing_email');

  -- Probed by the COLUMN, not by the four storage policies 55 also installs:
  -- those reuse 05's names (tenant_objects_select and its siblings), which the
  -- 05 probe above already reads, so they are true on a database that has only
  -- 05 — the same trap as 11/13. chat_messages.photo_url appears only in 55.
  perform public._mig_record('55_chat_photos.sql',
    public._mig_has_column('chat_messages', 'photo_url'),
    'chat_messages.photo_url');

  -- Probed by its GUARD, not by its policies: 56 replaces 45's one FOR ALL policy
  -- with three narrower ones, and a policy probe would have to read definitions to
  -- tell the two states apart. training_media_global_guard() exists only in 56.
  --
  -- 60 rewrites that function in place, keeping the name. So this probe reads
  -- 'verified' on a database carrying 60, which is correct — 56 did run, and its
  -- update and delete policies are still what govern writes here — but it says
  -- nothing about which VISIBILITY rule is live. The 60 probe below answers that.
  perform public._mig_record('56_training_media_admin_edit_all.sql',
    public._mig_has_function('training_media_global_guard'),
    'function training_media_global_guard');

  -- Probed by reading the function's SOURCE, not by its existence: 57 replaces
  -- 52's function in place, so _mig_has_function would read 'verified' on a
  -- database carrying only 52 — the same trap as 11/13, 38 and 50, and solved
  -- the same way. `toppedUp` is the stamp only 57's accumulate branch writes.
  perform public._mig_record('57_top_up_pulled_job_line.sql',
    coalesce((
      select pg_get_functiondef(p.oid) like '%toppedUp%'
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'add_and_pull_job_materials'
      limit 1
    ), false),
    'add_and_pull_job_materials accumulates onto an already-pulled line');

  -- 58 adds a function AND rewrites 12's default_job_perms in place, so two probes.
  -- The candidates function is new and can be probed by existence; the permission
  -- change cannot — default_job_perms exists either way, and reading it wrong means
  -- believing a warehouse lead can close a job when the database still refuses.
  perform public._mig_record('58_acculynx_server_retry.sql',
    public._mig_has_function('acculynx_sync_candidates')
      and public._mig_has_column('jobs', 'sync_attempts'),
    'function acculynx_sync_candidates + jobs.sync_attempts');

  perform public._mig_record('58_acculynx_server_retry.sql (warehouse close)',
    coalesce((public.default_job_perms('warehouse') ->> 'jobs_close')::boolean, false),
    'default_job_perms(warehouse).jobs_close is true');

  -- 59 is optional (the README says so), which makes 'missing' here a decision
  -- rather than a fault: it means this database will still let a company be left
  -- with no active admin. Probed by the guard function, which no earlier file
  -- creates under this or any other name; the trigger that calls it is created
  -- in the same transaction, so one implies the other.
  perform public._mig_record('59_last_admin_guard.sql',
    public._mig_has_function('membership_last_admin_guard'),
    'function membership_last_admin_guard');

  -- Probed by the COLUMN DEFAULT, because 60 reuses 45's column and 56's function
  -- name and replaces same-named policies — existence proves nothing about which
  -- rule is live. is_global defaults to false under 45 and true under 60, and that
  -- one difference is what separates "every upload is private to one company" from
  -- "every upload is published to all of them". Reading this wrong means believing
  -- the training library is shared when new clips still land visible only to
  -- whichever tenant the Owner uploaded them from.
  --
  -- 'verified' here says the library is shared. It says nothing about who may
  -- write to it: 60 left 56's update and delete policies in place on purpose, so a
  -- verified 60 also means any company's Admin can edit or delete any clip in it.
  -- See point 2 of 60's header.
  perform public._mig_record('60_training_media_one_shared_library.sql',
    coalesce((
      select column_default = 'true'
      from information_schema.columns
      where table_schema = 'public' and table_name = 'training_media'
        and column_name = 'is_global'
    ), false),
    'training_media.is_global defaults to true');

  -- Probed by the table, which only 61 creates — no earlier file makes an
  -- inventory_catalog, so unlike 60 there is no older state to be confused with
  -- and existence is proof enough. The ROW COUNT is deliberately not probed: 61's
  -- seed is a starting point Steadwerk edits and prunes, so 'how many positions'
  -- says nothing about whether the file ran.
  perform public._mig_record('61_inventory_catalog.sql',
    public._mig_has_table('inventory_catalog'),
    'table inventory_catalog');

  -- 62 replaces set_member_role() rather than adding anything, so
  -- _mig_has_function would report 'present' against 03's version and tell the
  -- reader nothing — the same trap 11 and 13 fell into and were moved out of the
  -- probed list for. The body is what changed, so the body is what gets probed:
  -- only 62's version mentions users_manage.
  perform public._mig_record('62_delegated_user_management.sql',
    coalesce((
      select pg_get_functiondef(p.oid) like '%users_manage%'
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'set_member_role'
    ), false),
    'set_member_role() honours users_manage');

  -- 63 swaps audit_select_admin for a policy by a new name, so unlike 62 this one
  -- has a clean existence probe: the new name cannot predate the file. A database
  -- still carrying audit_select_admin reads 'missing' here, which is the truth —
  -- its users_manage holders are still seeing an empty audit log.
  perform public._mig_record('63_delegated_reads_and_branding.sql',
    public._mig_has_policy('audit_select_member_manager', 'audit_logs'),
    'policy audit_select_member_manager');

  -- 64 replaces 56's update and delete policies under the same names, so existence
  -- proves nothing. What changed is their text: 56's reads `or is_global`, 64's does
  -- not. Probed by reading the delete policy's expression.
  perform public._mig_record('64_training_media_write_own_clips_only.sql',
    coalesce((
      select qual not like '%is_global%'
      from pg_policies
      where schemaname = 'public' and tablename = 'training_media'
        and policyname = 'training_media_row_delete'
    ), false),
    'training_media delete policy no longer reaches is_global rows');

  -- 65 adds companies.anvil_pro, a column nothing earlier made, plus the two reorder
  -- tables. The column alone is a clean probe; the proposals table is checked as well
  -- because it is the part a half-run file would be missing.
  perform public._mig_record('65_anvil_pro_reorder.sql',
    public._mig_has_column('companies', 'anvil_pro')
      and public._mig_has_table('anvil_reorder_proposals'),
    'companies.anvil_pro and table anvil_reorder_proposals');

  -- 67 creates the shops table and the shop_id column on maintenance_requests,
  -- neither of which anything earlier made. Both are probed: the column is the
  -- part a half-run file would be missing.
  perform public._mig_record('67_fleet_shops.sql',
    public._mig_has_table('shops')
      and public._mig_has_column('maintenance_requests', 'shop_id'),
    'table shops and maintenance_requests.shop_id');

  -- 68 adds three jobs columns nothing earlier made. The last of the three is
  -- probed, since it is the one a half-run file would be missing.
  perform public._mig_record('68_acculynx_out_of_date.sql',
    public._mig_has_column('jobs', 'acculynx_out_of_date_at'),
    'jobs.acculynx_out_of_date_at');

  -- 69 adds the watch columns and their trigger. The trigger is probed with the
  -- column, since a half-run file could leave either without the other.
  perform public._mig_record('69_acculynx_change_watch.sql',
    public._mig_has_column('jobs', 'acculynx_po_moved_from')
      and public._mig_has_function('acculynx_watch_job_changes'),
    'jobs.acculynx_po_moved_from + function acculynx_watch_job_changes');

  -- 70 adds one table nothing earlier made.
  perform public._mig_record('70_notification_prefs.sql',
    public._mig_has_table('notification_prefs'),
    'table notification_prefs');

  -- 72 adds one table nothing earlier made.
  perform public._mig_record('72_platform_company_alerts.sql',
    public._mig_has_table('platform_company_alerts'),
    'table platform_company_alerts');

  -- 73 adds one table and the two functions people call from their Profile.
  perform public._mig_record('73_self_service_notifications.sql',
    public._mig_has_table('notification_rules')
      and public._mig_has_function('set_my_notification_prefs'),
    'table notification_rules + function set_my_notification_prefs');

  -- 74 adds one column to 72's table.
  perform public._mig_record('74_company_alert_choices.sql',
    public._mig_has_column('platform_company_alerts', 'prefs'),
    'platform_company_alerts.prefs');
end $;

-- The five that leave no distinguishable trace. Recorded so the ledger lists
-- every file rather than silently omitting the ones it cannot check.
--
-- 23 and 42 were probed rather than listed here until this pass, and both
-- reported 'missing' on a perfectly healthy database — 23 because its backup
-- table is meant to be dropped, 42 because 45 drops its policy by name. Rows
-- that can never come back true belong here, not at the top of the list the
-- reader is told to act on.
--
-- The notes are deliberately PROSE, with the confirming queries kept in the
-- Verify block at the bottom of this file instead. The SQL Editor's advisor reads
-- table names out of string literals too, so an embedded `from public.inventory`
-- here made it warn that this script exposes inventory.batches, which it does not.
insert into public.schema_migrations (filename, present, status, note, checked_at)
values
  ('11_fix_admin_list.sql', null, 'undetectable',
   'Bug fix replacing admin_list_companies() from 06. The function exists either way, so presence proves nothing. See Verify block, check A.', now()),
  ('13_fix_has_perm.sql', null, 'undetectable',
   'Bug fix replacing has_perm() from 12. The function exists either way, so presence proves nothing. See Verify block, check B.', now()),
  ('22_backfill_batch_by_name.sql', null, 'undetectable',
   'Optional data backfill stamping byName onto stored batch rows. No schema change. See Verify block, check C.', now()),
  ('23_recover_orphaned_person.sql', null, 'undetectable',
   'One-off data recovery reattaching an orphaned account''s batch history. Its only schema footprint was a dated backup table the file tells you to drop once finished, so a completed recovery leaves nothing to probe. See Verify block, check D.', now()),
  ('42_training_media_platform_only.sql', null, 'undetectable',
   'Superseded wholesale by 45, which drops the policy this file created by name before installing its replacement. Nothing of 42 survives on a database that has 45, so a verified 45 is the thing to read instead. See Verify block, check E.', now())
on conflict (filename) do update
  set present = excluded.present,
      status  = excluded.status,
      note    = excluded.note,
      checked_at = excluded.checked_at;

-- ── How far THIS COPY of the file reaches ───────────────────────────────────
--
-- The one failure mode the ledger could not report was itself being out of
-- date. A copy sitting in a SQL Editor tab probes what it knew when it was
-- saved and silently omits everything added since, so a newer migration does
-- not read as unchecked — it does not appear at all. A run can therefore come
-- back with no 'missing' rows and still leave several files unaccounted for,
-- which looks exactly like a clean bill of health.
--
-- So the 33 row says which copy produced the output. Compare it against the
-- highest-numbered file in supabase/: if this says less, the tab is stale and
-- the answer is incomplete rather than good.
--
-- Self-maintaining on purpose, rather than a number somebody has to remember
-- to bump: now() is fixed for the whole transaction, so checked_at = now()
-- selects precisely the rows this run just wrote.
update public.schema_migrations
set note = 'this file — this copy probes through ' ||
  coalesce((
    select max((substring(filename from '^[0-9]+'))::int)::text
    from public.schema_migrations
    where checked_at = now()
  ), '??')
where filename = '33_migration_ledger.sql';

commit;

-- ═════════════════════════════════════════════════════════════════════════════
-- The answer.
--
-- This select is the last statement in the file ON PURPOSE, and it must stay
-- last. The Supabase SQL Editor displays the result of the FINAL statement only,
-- so a file that ends on `commit;` reports "Success. No rows returned" and shows
-- you nothing at all. The first version of this file did exactly that: it did all
-- its work correctly, said nothing about it, and left the reader to go and find
-- a verification query buried in a comment. That is what running it several times
-- looking for an answer feels like. See the same warning in 00_introspect.sql.
--
-- Missing first, because those are the ones that need action. 'undetectable'
-- next, then everything verified.
--
--   missing       this migration has NOT been run. The note says which object
--                 was looked for and not found.
--   undetectable  cannot be probed. Confirm by hand with checks A through E below.
--   verified      the object that migration creates is present.
-- ═════════════════════════════════════════════════════════════════════════════
select
  status,
  filename,
  note
from public.schema_migrations
order by
  case status when 'missing' then 0 when 'undetectable' then 1 else 2 end,
  filename;

-- ═════════════════════════════════════════════════════════════════════════════
-- The five that have to be confirmed by hand
--
-- ── Check A · did 11_fix_admin_list.sql run? ─────────────────────────────────
-- Read the installed source, do NOT call the function.
--
-- Calling it here cannot answer the question. admin_list_companies() opens with
--     if not public.is_platform_admin() then raise exception ...
-- and the SQL Editor carries no JWT, so auth.uid() is NULL, is_platform_admin()
-- is false, and it raises "Platform admin access required" on line 4. That is the
-- guard doing its job, not the bug: the ambiguous max(created_at) sits further
-- down in the return query, which the raise never reaches. An earlier version of
-- this check called the function and was useless for exactly that reason.
--
-- 11 fixed the ambiguity by aliasing the audit-log subquery, turning
-- max(created_at) into max(al.created_at). So look for the alias:
--
--   select pg_get_functiondef('public.admin_list_companies()'::regprocedure)
--            like '%max(al.created_at)%' as fix_11_applied;
--
-- true = 11 is in. false = the pre-fix version is installed, and the Owner
-- Console company list is throwing 42702 for anyone who actually is an admin.
--
-- ── Check B · did 13_fix_has_perm.sql run? ───────────────────────────────────
-- Before the fix this threw 42883: operator does not exist: text = uuid.
-- RETURNING AT ALL is the pass. The value is not the answer: in the SQL Editor
-- auth.uid() is NULL, so false is the correct and expected result even on a
-- database where everything is applied. Only an exception means 13 is missing.
--
--   select public.has_perm('jobs_pull');
--
-- ── Check C · did 22_backfill_batch_by_name.sql run? ─────────────────────────
-- Counts stored batch entries that still carry no byName stamp even though their
-- 'by' id resolves to a live profile. Zero means the backfill has been applied
-- (or there was nothing it could stamp). Anything above zero means 22 has work
-- left to do. Rows whose 'by' matches no profile are correctly excluded: 22
-- cannot invent what was already lost.
--
--   select count(*)
--   from public.inventory i
--   cross join lateral jsonb_array_elements(i.batches) as b
--   join public.profiles p on p.id::text = b->>'by'
--   where jsonb_typeof(i.batches) = 'array'
--     and not (b ? 'byName');
--
-- ── Check D · did 23_recover_orphaned_person.sql run? ────────────────────────
-- There is nothing left to probe, by design: the file's own instructions end
-- with dropping the backup table it made, so a finished recovery and a recovery
-- that never happened look identical in the schema.
--
-- What 23 actually did was stamp byName onto 24 batch rows whose 'by' id no
-- longer resolved to a profile. Check C above counts the rows that still need
-- stamping AND still resolve; this counts the other half — orphaned ids that
-- 23 was meant to have labelled by hand:
--
--   select count(*)
--   from public.inventory i
--   cross join lateral jsonb_array_elements(i.batches) as b
--   left join public.profiles p on p.id::text = b->>'by'
--   where jsonb_typeof(i.batches) = 'array'
--     and b ? 'by'
--     and p.id is null
--     and not (b ? 'byName');
--
-- Zero means every orphaned batch carries a name, which is the state 23 leaves
-- behind. Anything above zero is history nobody can attribute any more, and 23
-- is the file that describes how to go and look for it.
--
-- ── Check E · did 42_training_media_platform_only.sql run? ───────────────────
-- Unanswerable, and it does not matter. 45 drops 42's policy by name (its line
-- 70) and installs training_media_row_write in its place, so on any database
-- carrying 45 there is no trace of 42 left to find. If 45 shows verified above,
-- the library's three-tier write rules are in force and 42's own history is a
-- dead question. The one thing worth confirming is the policy 45 leaves behind:
--
--   select policyname, cmd from pg_policies
--   where schemaname = 'public' and tablename = 'training_media'
--   order by policyname;
--
-- Expect training_media_row_select and training_media_row_write, and NOT
-- training_media_row_write_platform_admin.
--
-- ─────────────────────────────────────────────────────────────────────────────
-- Re-run this whole file after applying any future migration, and add a probe for
-- it in the do-block above. A migration with no probe is a migration nobody can
-- verify later.
-- ═════════════════════════════════════════════════════════════════════════════
