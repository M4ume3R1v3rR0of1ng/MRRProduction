-- Phase 70 — an admin can turn each notification on or off for each person.
--
-- Run after 69. Idempotent.
--
-- WHAT THIS ADDS
--
--   notification_prefs   One row per (company, person): a flat { "<key>": true|false }
--                        blob. Keys are listed in src/shared/utils/notificationCatalog.js.
--                        Only switches that differ from the catalog default are stored,
--                        so a person with no row, or a key missing from their row, gets
--                        the default. Nothing is backfilled for anyone except below.
--
-- HOW IT COMBINES WITH THE COMPANY SWITCHES
--
-- Settings → Automations stays the master switch: company off means nobody gets it. This
-- table only ever REMOVES a person from a notification the company has on. The senders
-- apply it (browser notifiers and the Netlify cron jobs alike); the database sends nothing.
--
-- WHO MAY DO WHAT
--
--   - Any member of the company may READ every row. That is not a leak: a crew member's
--     browser is what emails the shop when they file a request, so it has to know who
--     the shop has muted. The rows say only which notices someone receives.
--   - Only an ADMIN (memberships.role = 'admin') may write, per the product decision that
--     people do not manage their own notifications. Same rule as the permission matrix in
--     supabase/02, and the same expression.
--
-- THE ONE BACKFILL
--
-- The instant low-stock email used to be opt-in from each person's Profile page
-- (profiles.receive_email_alerts). That checkbox goes away with this change, so everyone
-- who had ticked it gets inventory.low_stock_alert = true here, in every company they
-- belong to. Without this their alerts would stop the day this ships.

begin;

create table if not exists public.notification_prefs (
  -- Defaulted like every other tenant table (02, 20, 26), so the browser's upsert
  -- never names a company and cannot name the wrong one.
  company_id uuid not null default public.active_company_id()
               references public.companies(id) on delete cascade,
  user_id    uuid not null,
  prefs      jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  primary key (company_id, user_id),
  constraint notification_prefs_is_object check (jsonb_typeof(prefs) = 'object')
);

alter table public.notification_prefs enable row level security;

drop policy if exists notification_prefs_select on public.notification_prefs;
create policy notification_prefs_select on public.notification_prefs
  for select to authenticated
  using (company_id = public.active_company_id() or public.is_platform_admin());

drop policy if exists notification_prefs_admin_write on public.notification_prefs;
create policy notification_prefs_admin_write on public.notification_prefs
  for all to authenticated
  using      (company_id = public.active_company_id() and public.active_role() = 'admin')
  with check (company_id = public.active_company_id() and public.active_role() = 'admin');

-- Carry the Profile-page opt-in across. on conflict merges rather than overwrites, so
-- re-running this file after an admin has changed someone's switches changes nothing
-- they set.
insert into public.notification_prefs (company_id, user_id, prefs)
select m.company_id, m.user_id, jsonb_build_object('inventory.low_stock_alert', true)
from public.memberships m
join public.profiles p on p.id = m.user_id
where p.receive_email_alerts is true
on conflict (company_id, user_id) do update
  set prefs = jsonb_build_object('inventory.low_stock_alert', true) || public.notification_prefs.prefs;

commit;

-- ─────────────────────────────────────────────────────────────────────────────
-- Verify
--
--   -- A. The table exists with RLS on:
--   select relrowsecurity from pg_class where relname = 'notification_prefs';   -- true
--
--   -- B. Everyone who had ticked the Profile checkbox has the switch on:
--   select count(*) from public.profiles p
--   join public.memberships m on m.user_id = p.id
--   left join public.notification_prefs n on n.company_id = m.company_id and n.user_id = m.user_id
--   where p.receive_email_alerts is true
--     and coalesce((n.prefs ->> 'inventory.low_stock_alert')::boolean, false) = false;  -- 0
--
--   -- C. As a signed-in NON-admin member, a write is refused:
--   --   insert into public.notification_prefs (company_id, user_id)
--   --   values (public.active_company_id(), auth.uid());            -- expect an RLS error
-- ─────────────────────────────────────────────────────────────────────────────
