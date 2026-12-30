-- Phase 73 — people switch their own notifications, except the ones the company requires.
--
-- Run after 70 (notification_prefs). Idempotent. Not destructive.
--
-- WHY
--
-- 70 let only an admin change anyone's notifications, so muting one email meant asking
-- an admin. Now each person can switch their own on the Profile page, and an admin
-- chooses which notifications are REQUIRED: those stay however the admin left them, and
-- the person cannot turn them off.
--
-- WHAT THIS ADDS
--
--   notification_rules           One row per company: `required`, a JSON array of
--                                notification keys (src/shared/utils/notificationCatalog.js).
--                                No row means the defaults below. Members read it, only an
--                                admin writes it — unlike `settings`, which any member can
--                                write (supabase/02), so it could not hold this.
--
--   my_notification_settings()   The caller's own saved switches and the company's
--                                required list, for the Profile page, in one call.
--
--   set_my_notification_prefs()  Saves the caller's own switches. Every required key
--                                keeps the value already stored (an admin's choice, or
--                                nothing = the default), whatever the browser sent. This is
--                                the ONLY way a non-admin writes notification_prefs; 70's
--                                admin-only policy is unchanged.
--
-- THE DEFAULT REQUIRED LIST
--
-- jobs.approved, fleet.oil_due, maintenance.urgent. It is written out twice, here and in
-- DEFAULT_REQUIRED in notificationCatalog.js; notificationCatalog.test.js reads this file
-- and fails if the two differ.

begin;

create table if not exists public.notification_rules (
  company_id uuid primary key default public.active_company_id()
               references public.companies(id) on delete cascade,
  required   jsonb not null default '["jobs.approved","fleet.oil_due","maintenance.urgent"]'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid,
  constraint notification_rules_is_array check (jsonb_typeof(required) = 'array')
);

alter table public.notification_rules enable row level security;

drop policy if exists notification_rules_select on public.notification_rules;
create policy notification_rules_select on public.notification_rules
  for select to authenticated
  using (company_id = public.active_company_id() or public.is_platform_admin());

drop policy if exists notification_rules_admin_write on public.notification_rules;
create policy notification_rules_admin_write on public.notification_rules
  for all to authenticated
  using      (company_id = public.active_company_id() and public.active_role() = 'admin')
  with check (company_id = public.active_company_id() and public.active_role() = 'admin');

-- The company's required keys, or the default list when it never saved any.
create or replace function public._notification_required(p_company uuid)
returns jsonb
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select coalesce(
    (select r.required from public.notification_rules r where r.company_id = p_company),
    '["jobs.approved","fleet.oil_due","maintenance.urgent"]'::jsonb
  );
$$;

revoke all on function public._notification_required(uuid) from public, anon, authenticated;

create or replace function public.my_notification_settings()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_company uuid := public.active_company_id();
  v_prefs   jsonb;
begin
  if auth.uid() is null or v_company is null then
    raise exception 'Not signed in to a company.' using errcode = '42501';
  end if;
  select n.prefs into v_prefs
  from public.notification_prefs n
  where n.company_id = v_company and n.user_id = auth.uid();
  return jsonb_build_object(
    'prefs', coalesce(v_prefs, '{}'::jsonb),
    'required', public._notification_required(v_company)
  );
end;
$$;

create or replace function public.set_my_notification_prefs(p_prefs jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = public, pg_temp
as $$
declare
  v_user     uuid := auth.uid();
  v_company  uuid := public.active_company_id();
  v_required jsonb;
  v_old      jsonb;
  v_new      jsonb;
begin
  if v_user is null or v_company is null then
    raise exception 'Not signed in to a company.' using errcode = '42501';
  end if;
  -- A platform admin visiting a company holds no membership there and has no
  -- notifications in it to set.
  if not exists (
    select 1 from public.memberships m
    where m.user_id = v_user and m.company_id = v_company
  ) then
    raise exception 'You are not a member of this company.' using errcode = '42501';
  end if;
  if p_prefs is null or jsonb_typeof(p_prefs) <> 'object' then
    raise exception 'Notification switches must be an object.' using errcode = '22023';
  end if;
  if (select count(*) from jsonb_object_keys(p_prefs)) > 200 then
    raise exception 'Too many notification switches.' using errcode = '22023';
  end if;

  v_required := public._notification_required(v_company);

  select n.prefs into v_old
  from public.notification_prefs n
  where n.company_id = v_company and n.user_id = v_user;
  v_old := coalesce(v_old, '{}'::jsonb);

  -- What the person sent, true/false values only, minus every required key...
  select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_new
  from jsonb_each(p_prefs) e
  where jsonb_typeof(e.value) = 'boolean'
    and not (v_required ? e.key);

  -- ...plus the required keys exactly as they were stored before.
  select v_new || coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) into v_new
  from jsonb_each(v_old) e
  where v_required ? e.key;

  insert into public.notification_prefs (company_id, user_id, prefs, updated_at, updated_by)
  values (v_company, v_user, v_new, now(), v_user)
  on conflict (company_id, user_id) do update
    set prefs = excluded.prefs, updated_at = excluded.updated_at, updated_by = excluded.updated_by;

  return v_new;
end;
$$;

revoke all on function public.my_notification_settings() from public, anon;
revoke all on function public.set_my_notification_prefs(jsonb) from public, anon;
grant execute on function public.my_notification_settings() to authenticated;
grant execute on function public.set_my_notification_prefs(jsonb) to authenticated;

commit;

-- ─────────────────────────────────────────────────────────────────────────────
-- Verify
--
--   -- A. The table exists with RLS on:
--   select relrowsecurity from pg_class where relname = 'notification_rules';   -- true
--
--   -- B. As a signed-in NON-admin member, turning off a required key changes nothing:
--   --   select public.set_my_notification_prefs('{"jobs.approved": false, "chat.mentioned": false}');
--   --   -- returns {"chat.mentioned": false}, with no jobs.approved key
--
--   -- C. As a signed-in NON-admin member, writing the rules is refused:
--   --   insert into public.notification_rules (required) values ('[]');   -- expect an RLS error
-- ─────────────────────────────────────────────────────────────────────────────
