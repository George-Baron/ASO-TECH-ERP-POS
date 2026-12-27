-- Rollback 018: restores the previous (role + branch) policies and removes the company column.
drop trigger if exists records_company_guard on public.records;
drop function if exists public.records_company_guard();
drop policy if exists records_read on public.records;
create policy records_read on public.records for select to authenticated
  using (public.is_active() and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns']) or public.my_role() in ('admin','manager','hr')));
drop policy if exists records_update on public.records;
create policy records_update on public.records for update to authenticated
  using (public.is_active() and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns']) or public.my_role() in ('admin','manager','hr')))
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches','companies') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));
drop index if exists public.records_company_idx;
alter table public.records drop column if exists company_id;
drop function if exists public.my_company();
delete from public.wms_schema_version where version = 18;
