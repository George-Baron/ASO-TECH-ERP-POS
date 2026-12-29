-- Migration 023: optional POS lock. OFF until an administrator cuts over "posgw" (Administration -> Cut-over, "Till records lock").
-- Only turn it on after every till uses the upload gateway and it has been tested live: from then on the browser can no longer write
-- till sales, loyalty points or till exceptions directly. The server connects with its own role and is not affected. Reading is never blocked.
-- Additive and reversible: supabase_wms_023_pos_lock_down.sql restores the 022 mapping.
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
    when 'sales' then 'posgw' when 'points' then 'posgw' when 'pos_exceptions' then 'posgw'
    else null end $$;
insert into public.wms_schema_version(version, name) values (23, 'pos_lock') on conflict (version) do nothing;
