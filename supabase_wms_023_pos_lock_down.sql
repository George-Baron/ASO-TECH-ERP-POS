-- Rolls migration 023 back: the 022 collection mapping again.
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
delete from public.wms_schema_version where version = 23;
