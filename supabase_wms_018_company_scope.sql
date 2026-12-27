-- Migration 018: company scope on the generic records table (foundation slice 4). Additive and safe for a single-company database.
-- Adds records.company_id (default 'MAIN'), forces it from the signed-in user's profile on insert, forbids changing it, and makes the
-- read and update policies require the same company. With one company nothing changes for users. Rollback: supabase_wms_018_company_scope_down.sql
-- Run AFTER the older role/branch policy files (supabase_roles.sql etc.): it re-creates records_read and records_update with the same rules plus company.
alter table public.records add column if not exists company_id text not null default 'MAIN';
create index if not exists records_company_idx on public.records(company_id, coll);

create or replace function public.my_company() returns text
  language sql stable security definer set search_path = public as
$$ select company_id from public.profiles where id = auth.uid() and active $$;
grant execute on function public.my_company() to authenticated;

-- signed-in browser users cannot choose or change the company; the server (no auth.uid()) can
create or replace function public.records_company_guard() returns trigger
  language plpgsql security definer set search_path = public as
$$
begin
  if auth.uid() is not null then
    if tg_op = 'INSERT' then new.company_id := coalesce(public.my_company(), 'MAIN');
    else new.company_id := old.company_id; end if;
  end if;
  return new;
end $$;
drop trigger if exists records_company_guard on public.records;
create trigger records_company_guard before insert or update on public.records for each row execute function public.records_company_guard();

drop policy if exists records_read on public.records;
create policy records_read on public.records for select to authenticated
  using (public.is_active() and company_id = public.my_company()
    and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns']) or public.my_role() in ('admin','manager','hr')));

drop policy if exists records_update on public.records;
create policy records_update on public.records for update to authenticated
  using (public.is_active() and company_id = public.my_company()
    and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns']) or public.my_role() in ('admin','manager','hr')))
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches','companies') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));
insert into public.wms_schema_version(version, name) values (18, 'company_scope') on conflict (version) do nothing;
