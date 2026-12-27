-- ASO-TECH SERVICES: permissions for restaurant, recruitment and helpdesk data, plus the customer and vendor portal.
-- Run AFTER supabase_setup.sql, supabase_batch3.sql, supabase_phase3.sql, supabase_roles.sql and supabase_grants.sql.
-- Supabase dashboard -> SQL Editor -> New query -> paste everything -> Run. Safe to run more than once. Deletes nothing.
-- If you ever run supabase_roles.sql again, run this file again afterwards.

-- (Policies point at a function by its internal id, so the insert and update policies are recreated below.)
-- 1. Who may write the new record types.
--    jobs, applicants       : admin, manager and the HR officer only (personal data), and only they can read them
--    torders, ktickets      : the cashier (waiter) may also write these; all other roles follow their normal rules
do $$
begin
  if position('role_may_write_base' in (select prosrc from pg_proc where oid = 'public.role_may_write(text)'::regprocedure)) = 0 then
    drop function if exists public.role_may_write_base(text);
    alter function public.role_may_write(text) rename to role_may_write_base;
  end if;
end $$;

create or replace function public.role_may_write(c text) returns boolean
language sql stable security definer set search_path = public as $$
  select case
    when c = any (array['jobs','applicants','rlinks']) then public.my_role() in ('admin','manager','hr')
    when c = any (array['torders','ktickets']) and public.my_role() = 'cashier' then true
    else public.role_may_write_base(c)
  end
$$;
grant execute on function public.role_may_write(text) to authenticated;
grant execute on function public.role_may_write_base(text) to authenticated;

drop policy if exists records_read on public.records;
create policy records_read on public.records for select to authenticated
  using (public.is_active()
    and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns','jobs','applicants','rlinks']) or public.my_role() in ('admin','manager','hr')));

drop policy if exists records_insert on public.records;
create policy records_insert on public.records for insert to authenticated
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));

drop policy if exists records_update on public.records;
create policy records_update on public.records for update to authenticated
  using (public.is_active() and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns','jobs','applicants','rlinks']) or public.my_role() in ('admin','manager','hr')))
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches','companies') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));

-- 2. Customer and vendor portal. A contact in the ERP can be given a private link. Whoever holds the link sees ONLY that contact's
--    own documents, read-only. The link holds a 32-character random code (128 bits). Turning the link off in the ERP deletes the code.
--    The public (anon) role can call portal_view and nothing else.
create or replace function public.portal_view(tok text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare p record; res jsonb;
begin
  if tok is null or tok !~ '^[0-9a-f]{32}$' then return null; end if;
  select r.id, r.data into p from public.records r
   where r.coll = 'partners' and r.data ->> 'portalTok' = tok and coalesce((r.data ->> 'del')::boolean, false) = false
     and (coalesce(r.data ->> 'portalExp','') = '' or (r.data ->> 'portalExp') >= to_char(current_date, 'YYYY-MM-DD')) limit 1;
  if not found then return null; end if;
  res := jsonb_build_object('name', p.data ->> 'name', 'type', p.data ->> 'type');
  if coalesce(p.data ->> 'type','') <> 'vendor' then
    res := res || jsonb_build_object('invoices', coalesce((
      select jsonb_agg(jsonb_build_object('no', i.data ->> 'no', 'date', i.data ->> 'date', 'total', (i.data ->> 'total')::numeric,
               'paid', coalesce(pa.paid, 0), 'due', (i.data ->> 'total')::numeric - coalesce(pa.paid, 0)) order by i.data ->> 'date' desc)
      from public.records i
      left join lateral (select sum((x.data ->> 'amt')::numeric) paid from public.records x
                          where x.coll = 'payments' and x.data ->> 'kind' = 'inv' and x.data ->> 'doc' = i.id
                            and coalesce((x.data ->> 'del')::boolean, false) = false) pa on true
      where i.coll = 'invoices' and i.data ->> 'custId' = p.id and coalesce((i.data ->> 'del')::boolean, false) = false), '[]'::jsonb));
    res := res || jsonb_build_object('orders', coalesce((
      select jsonb_agg(jsonb_build_object('no', d.data ->> 'no', 'date', d.data ->> 'date', 'status', d.data ->> 'status') order by d.data ->> 'date' desc)
      from public.records d where d.coll = 'dos' and d.data ->> 'custId' = p.id and coalesce((d.data ->> 'del')::boolean, false) = false), '[]'::jsonb));
  end if;
  if coalesce(p.data ->> 'type','') <> 'customer' then
    res := res || jsonb_build_object('purchase_orders', coalesce((
      select jsonb_agg(jsonb_build_object('no', o.data ->> 'no', 'date', o.data ->> 'date', 'status', o.data ->> 'status') order by o.data ->> 'date' desc)
      from public.records o where o.coll = 'po' and o.data ->> 'vendorId' = p.id and coalesce((o.data ->> 'del')::boolean, false) = false), '[]'::jsonb));
    res := res || jsonb_build_object('bills', coalesce((
      select jsonb_agg(jsonb_build_object('no', b.data ->> 'no', 'date', b.data ->> 'date', 'total', (b.data ->> 'total')::numeric,
               'paid', coalesce(pa.paid, 0), 'due', (b.data ->> 'total')::numeric - coalesce(pa.paid, 0)) order by b.data ->> 'date' desc)
      from public.records b
      left join lateral (select sum((x.data ->> 'amt')::numeric) paid from public.records x
                          where x.coll = 'payments' and x.data ->> 'kind' = 'bill' and x.data ->> 'doc' = b.id
                            and coalesce((x.data ->> 'del')::boolean, false) = false) pa on true
      where b.coll = 'bills' and b.data ->> 'vendorId' = p.id and coalesce((b.data ->> 'del')::boolean, false) = false), '[]'::jsonb));
  end if;
  return res;
end $$;
revoke all on function public.portal_view(text) from public;
grant execute on function public.portal_view(text) to anon, authenticated;
