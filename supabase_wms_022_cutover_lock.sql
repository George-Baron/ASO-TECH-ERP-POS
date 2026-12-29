-- Migration 022: cut-over lock. When an administrator cuts a module over (Administration → Cut-over), the browser can no longer write that module's own records directly.
-- Only collections that belong to ONE module are locked. Shared ones (invoices, payments, journals, moves, sales, partners, accounts, returns) stay open until the tills use the upload gateway and the older screens are retired.
-- The server connects with its own database role and is not affected. Reading is never blocked. Additive and reversible: supabase_wms_022_cutover_lock_down.sql
create or replace function public.erp_coll_module(c text) returns text language sql immutable as $$
  select case c
    when 'po' then 'po' when 'vprices' then 'po' when 'bills' then 'po'
    when 'dos' then 'sales' when 'quotes' then 'sales' when 'prules' then 'sales' when 'recurring' then 'sales' when 'vouchers' then 'sales'
    when 'leads' then 'crm' when 'comms' then 'crm'
    when 'employees' then 'hr' when 'attend' then 'hr' when 'leaves' then 'hr' when 'payruns' then 'hr'
    when 'projects' then 'proj' when 'tasks' then 'proj' when 'ptime' then 'proj' when 'pcosts' then 'proj'
    when 'tickets' then 'desk'
    when 'periods' then 'acct' when 'bstmt' then 'acct' when 'budgets' then 'acct' when 'fassets' then 'acct' when 'recs' then 'acct'
    when 'lots' then 'stock'
    when 'vehicles' then 'log' when 'trips' then 'log' when 'fuel' then 'log'
    else null end $$;
create or replace function public.erp_coll_locked(c text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(public.erp_coll_module(c) is not null and exists (
    select 1 from public.erp_cutover cv join public.profiles p on p.company_id = cv.company_id
    where p.id = auth.uid() and cv.active and cv.module = public.erp_coll_module(c)), false) $$;
grant execute on function public.erp_coll_locked(text), public.erp_coll_module(text) to authenticated;
drop policy if exists erp_cutover_lock_ins on public.records; drop policy if exists erp_cutover_lock_upd on public.records; drop policy if exists erp_cutover_lock_del on public.records;
create policy erp_cutover_lock_ins on public.records as restrictive for insert to authenticated with check (not public.erp_coll_locked(coll));
create policy erp_cutover_lock_upd on public.records as restrictive for update to authenticated using (not public.erp_coll_locked(coll)) with check (not public.erp_coll_locked(coll));
create policy erp_cutover_lock_del on public.records as restrictive for delete to authenticated using (not public.erp_coll_locked(coll));
insert into public.wms_schema_version(version, name) values (22, 'cutover_lock') on conflict (version) do nothing;
