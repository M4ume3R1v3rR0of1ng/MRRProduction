-- Phase 72 — a platform admin can follow chosen companies and be notified about them.
--
-- Run after 39 (device_push_tokens). Idempotent. Not destructive.
--
-- WHY
--
-- Every notification goes to ACTIVE MEMBERS of the company it happened in. A platform
-- admin visiting a customer (supabase/31) holds no membership there, so they were never
-- told anything, and joining the customer's team just to get alerts would take a seat
-- and put them in that company's staff list.
--
-- WHAT THIS ADDS
--
--   platform_company_alerts   One row per (platform admin, company) with an email switch
--                             and a push switch. No row means no alerts.
--
-- WHO MAY DO WHAT
--
-- A platform admin reads and writes their OWN rows, nothing else. A company's own people
-- cannot see who follows them. netlify/functions/notify-platform-followers.js reads the
-- table with the service role and re-checks that each follower is still an active
-- platform admin, so revoking the role stops the alerts without touching this table.

begin;

create table if not exists public.platform_company_alerts (
  user_id    uuid not null default auth.uid() references auth.users(id) on delete cascade,
  company_id uuid not null references public.companies(id) on delete cascade,
  email      boolean not null default false,
  push       boolean not null default false,
  updated_at timestamptz not null default now(),
  primary key (user_id, company_id)
);

create index if not exists platform_company_alerts_company_idx
  on public.platform_company_alerts (company_id);

alter table public.platform_company_alerts enable row level security;

revoke all on public.platform_company_alerts from anon;
grant select, insert, update, delete on public.platform_company_alerts to authenticated;

drop policy if exists platform_company_alerts_own on public.platform_company_alerts;
create policy platform_company_alerts_own on public.platform_company_alerts
  for all to authenticated
  using      (user_id = auth.uid() and public.is_platform_admin())
  with check (user_id = auth.uid() and public.is_platform_admin());

commit;

-- ─────────────────────────────────────────────────────────────────────────────
-- Verify
--
--   select relrowsecurity from pg_class where relname = 'platform_company_alerts';  -- true
--   select policyname from pg_policies where tablename = 'platform_company_alerts';
--   -- platform_company_alerts_own, and nothing else
-- ─────────────────────────────────────────────────────────────────────────────
