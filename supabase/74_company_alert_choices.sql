-- Phase 74 — Company Alerts, per notification.
--
-- Run after 72 (platform_company_alerts). Idempotent. Not destructive.
--
-- WHY
--
-- 72 let a platform admin follow a company with one email and one push switch, which
-- sent them every job, maintenance and vehicle change and ignored the company's own
-- Settings → Automations switches. It was removed for that. This brings following back
-- with a choice per notification, and netlify/functions/notify-platform-followers.js now
-- sends only what the company has switched on in Automations, on the channels it chose.
--
-- WHAT THIS ADDS
--
--   platform_company_alerts.prefs   { "<notification key>": true } for each notification
--                                   followed (keys from FOLLOWABLE in
--                                   src/shared/utils/notificationCatalog.js). Empty means
--                                   nothing is followed.
--
-- The old email and push columns are left in place and no longer read, so a row saved
-- under 72 follows nothing until its owner ticks what they want. Nobody starts getting
-- alerts again because this ran.
--
-- Access is unchanged from 72: a platform admin reads and writes only their own rows.

begin;

alter table public.platform_company_alerts
  add column if not exists prefs jsonb not null default '{}'::jsonb;

alter table public.platform_company_alerts
  drop constraint if exists platform_company_alerts_prefs_is_object;
alter table public.platform_company_alerts
  add constraint platform_company_alerts_prefs_is_object check (jsonb_typeof(prefs) = 'object');

commit;

-- ─────────────────────────────────────────────────────────────────────────────
-- Verify
--
--   select column_name from information_schema.columns
--   where table_name = 'platform_company_alerts' and column_name = 'prefs';   -- 1 row
-- ─────────────────────────────────────────────────────────────────────────────
