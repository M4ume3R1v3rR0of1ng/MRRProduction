-- Phase 71 — a completed maintenance ticket can be corrected after it is saved.
--
-- Run after 67 (it reads shops and maintenance_requests.shop_id). Idempotent.
--
-- WHY
--
-- "Complete Service" was a one-way door: once saved, a typo in the cost, the wrong
-- shop or a missed note stayed on the ticket, the PDF and the truck's service history
-- forever. The only way out was deleting the ticket, which loses the history too.
--
-- WHAT THIS ADDS
--
--   edit_maintenance_service(...)   Rewrites the service details on a COMPLETED ticket
--                                   and the vehicles.sl entry that completing it wrote,
--                                   in one transaction, so the ticket, its PDF and the
--                                   truck's service history can never disagree.
--
-- FINDING THE SERVICE-LOG ENTRY
--
-- complete_maintenance_service() never stored which sl entry it appended. Rather than
-- replace that function to start recording one, the entry is found by what both rows
-- were written with: the same type, date and "performed by". Because this function
-- writes the same new values to both, the match still holds for the next edit. When no
-- entry matches (a ticket completed before supabase/37, or a log edited by hand on the
-- fleet board), only the ticket is corrected — never a guess at some other entry.
--
-- THE TRUCK'S OWN FIELDS
--
-- The odometer (mi), last-oil-change mileage (lomi) and last-detail date (ldd) are
-- corrected only while they still hold exactly what this ticket set. Once a later
-- service or reading has moved them on, the newer value is the true one and is left
-- alone.
--
-- WHO: maint_manage, the same permission that completes a ticket. SECURITY INVOKER, as
-- 34/37/67, so has_perm() and RLS evaluate as the caller.

begin;

-- A mileage as a number, whatever it was stored as: "120,400", " 120400 ", 120400.
-- Null when there is no number in it, instead of failing the whole edit.
create or replace function public.maint_num(v text)
returns numeric
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
           when regexp_replace(coalesce(v, ''), '[^0-9.]', '', 'g') ~ '^[0-9]+(\.[0-9]+)?$'
             then regexp_replace(v, '[^0-9.]', '', 'g')::numeric
         end
$$;

grant execute on function public.maint_num(text) to authenticated, service_role;

create or replace function public.edit_maintenance_service(
  p_request_id    text,
  p_service_type  text,
  p_service_date  date,
  p_performed_by  text,
  p_notes         text default '',
  p_cost          numeric default 0,
  p_mileage       numeric default null,
  p_shop_id       uuid default null
)
returns jsonb
language plpgsql
set search_path = public, pg_temp
as $$
declare
  co         uuid := public.active_company_id();
  req        public.maintenance_requests%rowtype;
  veh        public.vehicles%rowtype;
  shop_name  text;
  by_text    text;
  hit        integer;
  entry      jsonb;
  new_sl     jsonb;
  old_mi     numeric;
begin
  if co is null then
    raise exception 'No active company for this session.' using errcode = '42501';
  end if;

  if not public.has_perm('maint_manage') then
    raise exception 'You do not have permission to edit maintenance requests.'
      using errcode = '42501';
  end if;

  if p_service_type is null or btrim(p_service_type) = '' then
    raise exception 'A service type is required.' using errcode = '22004';
  end if;
  if p_service_date is null then
    raise exception 'A service date is required.' using errcode = '22004';
  end if;

  if p_shop_id is not null then
    select s.name into shop_name
    from public.shops s
    where s.company_id = co and s.id = p_shop_id;
    if not found then
      raise exception 'Shop % not found in your company.', p_shop_id using errcode = 'P0002';
    end if;
  end if;

  by_text := coalesce(nullif(btrim(coalesce(p_performed_by, '')), ''), shop_name);
  if by_text is null then
    raise exception 'Performed by is required.' using errcode = '22004';
  end if;

  select * into req
  from public.maintenance_requests
  where company_id = co and id = p_request_id
  for update;

  if not found then
    raise exception 'Maintenance request % not found in your company.', p_request_id
      using errcode = 'P0002';
  end if;

  if req.status is distinct from 'completed' then
    raise exception 'Only a completed request can be edited this way (this one is "%").',
      coalesce(req.status, 'null') using errcode = '42501';
  end if;

  select * into veh
  from public.vehicles
  where company_id = co and id = req.vid
  for update;

  if found and jsonb_typeof(veh.sl) = 'array' then
    -- The LAST entry written with this ticket's current values.
    select max(ord)::integer into hit
    from jsonb_array_elements(veh.sl) with ordinality as x(e, ord)
    where coalesce(e ->> 'type', '') = coalesce(req.service_type, '')
      and left(coalesce(e ->> 'dt', ''), 10) = left(coalesce(req.service_date::text, ''), 10)
      and lower(btrim(coalesce(e ->> 'by', ''))) = lower(btrim(coalesce(req.performed_by, '')));

    if hit is not null then
      select coalesce(jsonb_agg(
               case when ord = hit then
                 (e - 'shop_id')
                 || jsonb_build_object(
                      'type',  p_service_type,
                      'dt',    p_service_date::text,
                      'by',    by_text,
                      'notes', coalesce(p_notes, ''),
                      'cost',  coalesce(p_cost, 0),
                      'mi',    coalesce(p_mileage, public.maint_num(e ->> 'mi'), 0))
                 || case when p_shop_id is not null
                         then jsonb_build_object('shop_id', p_shop_id::text)
                         else '{}'::jsonb end
               else e end
               order by ord), '[]'::jsonb)
        into new_sl
      from jsonb_array_elements(veh.sl) with ordinality as x(e, ord);

      update public.vehicles set sl = new_sl where company_id = co and id = veh.id;

      -- Column types are NOT assumed here. maintenance_requests.mileage predates
      -- supabase/37 on some databases and is text there (the filing form writes what
      -- was typed), while vehicles.mi is numeric: comparing them directly failed with
      -- "operator does not exist: numeric = text". Everything is compared through
      -- maint_num(), and each column is written in its own statement so Postgres's
      -- assignment cast fits the value to whatever type the column really has.
      old_mi := public.maint_num(req.mileage::text);
      if p_mileage is not null and old_mi is not null then
        if public.maint_num(veh.mi::text) = old_mi then
          update public.vehicles set mi = p_mileage where company_id = co and id = veh.id;
        end if;
        if p_service_type = 'Oil Change' and public.maint_num(veh.lomi::text) = old_mi then
          update public.vehicles set lomi = p_mileage where company_id = co and id = veh.id;
        end if;
      end if;
      if p_service_type = 'Detail'
         and left(coalesce(veh.ldd::text, ''), 10) = left(coalesce(req.service_date::text, ''), 10) then
        update public.vehicles set ldd = p_service_date::text where company_id = co and id = veh.id;
      end if;

      select e into entry
      from jsonb_array_elements(new_sl) with ordinality as x(e, ord)
      where ord = hit;
    end if;
  end if;

  update public.maintenance_requests
     set service_type = p_service_type,
         service_date = p_service_date,
         performed_by = by_text,
         cost         = coalesce(p_cost, 0),
         mileage      = p_mileage,
         wh_notes     = coalesce(p_notes, ''),
         shop_id      = p_shop_id
   where company_id = co and id = req.id;

  return jsonb_build_object(
    'request_id', req.id,
    'vehicle_id', req.vid,
    'service',    entry,
    'log_updated', entry is not null
  );
end;
$$;

grant execute on function public.edit_maintenance_service(
  text, text, date, text, text, numeric, numeric, uuid
) to authenticated, service_role;

commit;

-- ─────────────────────────────────────────────────────────────────────────────
-- Verify
--
--   -- A. The function exists:
--   select proname from pg_proc where proname = 'edit_maintenance_service';   -- 1 row
--
--   -- B. As a maint_manage user, on a completed ticket:
--   --   select public.edit_maintenance_service('<ticket id>', 'Oil Change',
--   --          current_date, 'Shop', 'fixed typo', 89.99, null, null);
--   --   -> log_updated true, and the truck's sl entry shows the new cost.
-- ─────────────────────────────────────────────────────────────────────────────
