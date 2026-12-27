-- W1: the database enforces stock-adjustment approvals.
-- Safe to run more than once. Nothing is dropped or renamed. It does nothing until an administrator
-- switches on "Also enforce in the database" under Inventory > Approvals > Limit; until then every
-- write behaves exactly as before.
--
-- When switched on:
--  1. A manual stock adjustment (a stock move of type 'adjust' whose reference starts with ADJ) worth more
--     than the approval limit can only be written by an approver (admin, manager, inventory).
--     Everyone else must send an adjustment request instead.
--  2. A request (adjreqs) can only be marked approved or rejected by an approver, and never by the person
--     who made it. A request cannot be created already approved unless an approver creates it.
-- Writes made with no signed-in user (the service key, the Render server) are not checked.

create or replace function public.approver_role() returns boolean
  language sql stable security definer set search_path = public as
$$ select coalesce(public.my_role() in ('admin','manager','inventory'), false) $$;
grant execute on function public.approver_role() to authenticated;

create or replace function public.approvals_guard() returns trigger
  language plpgsql security definer set search_path = public as
$$
declare s jsonb; lim numeric; v numeric;
begin
  if auth.uid() is null then return new; end if;                       -- server-side writes are trusted
  if new.coll not in ('moves','adjreqs') then return new; end if;
  select data into s from public.records where coll = '_settings' and id = 'main';
  if s is null or coalesce(s ->> 'adjEnforce','') not in ('true','1') then return new; end if;   -- switched off

  if new.coll = 'moves' then
    if tg_op = 'INSERT' and new.data ->> 'type' = 'adjust' and coalesce(new.data ->> 'ref','') like 'ADJ%' then
      begin lim := nullif(s ->> 'adjLimit','')::numeric; exception when others then lim := 0; end;
      begin v := abs((new.data ->> 'q')::numeric) * coalesce(nullif(new.data ->> 'cost','')::numeric, 0);
      exception when others then v := 0; end;
      if coalesce(lim,0) > 0 and v > lim and not public.approver_role() then
        raise exception 'This stock adjustment is worth more than the approval limit. Send it for approval.';
      end if;
    end if;
    return new;
  end if;

  -- adjreqs
  if tg_op = 'INSERT' then
    if coalesce(new.data ->> 'status','pending') <> 'pending' and not public.approver_role() then
      raise exception 'Only an approver can record a decision on an adjustment request.';
    end if;
  else
    if coalesce(old.data ->> 'status','') = 'pending' and coalesce(new.data ->> 'status','') in ('approved','rejected') then
      if not public.approver_role() then
        raise exception 'Only an approver can decide an adjustment request.';
      end if;
      if coalesce(old.data ->> 'by','') = auth.uid()::text then
        raise exception 'You cannot decide your own adjustment request.';
      end if;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists records_approvals on public.records;
create trigger records_approvals before insert or update on public.records
  for each row execute function public.approvals_guard();
