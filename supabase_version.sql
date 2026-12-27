-- W7: tells an administrator which setup files have been run. Safe to run more than once; changes no data.
-- The app calls it from Settings > "Check database setup". It only reads the database catalogue.
create or replace function public.schema_status() returns jsonb
  language plpgsql stable security definer set search_path = public as
$$
declare res jsonb := '[]'::jsonb; ok boolean; def text;
begin
  if not public.is_admin() then raise exception 'Only an administrator can check the setup.'; end if;

  ok := to_regclass('public.records') is not null and to_regclass('public.profiles') is not null;
  res := res || jsonb_build_object('file','supabase_setup.sql','ok',ok,'why','records and profiles tables');

  ok := exists (select 1 from pg_trigger where tgname = 'records_no_delete' and not tgisinternal);
  res := res || jsonb_build_object('file','supabase_batch3.sql','ok',ok,'why','delete protection on posted records');

  ok := to_regclass('public.api_keys') is not null and to_regclass('public.webhooks') is not null;
  res := res || jsonb_build_object('file','supabase_phase3.sql','ok',ok,'why','API keys, webhooks and AI tables');

  select pg_get_functiondef(p.oid) into def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('role_may_write','role_may_write_base') and pg_get_functiondef(p.oid) like '%inventory%' limit 1;
  ok := def is not null;   -- the role rules live in role_may_write, or in role_may_write_base once supabase_modules2.sql wraps it
  res := res || jsonb_build_object('file','supabase_roles.sql','ok',ok,'why','write rules for every role');

  ok := has_table_privilege('authenticated', 'public.records', 'insert');
  res := res || jsonb_build_object('file','supabase_grants.sql','ok',ok,'why','table permissions for signed-in users');

  ok := to_regclass('public.web_orders') is not null
        and exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'web_orders' and column_name = 'ip');
  res := res || jsonb_build_object('file','supabase_ecommerce.sql','ok',ok,'why','online store tables, and the per-address limit');

  select pg_get_functiondef(p.oid) into def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'portal_view' limit 1;
  ok := def is not null and def like '%portalExp%'
        and (select pg_get_functiondef(p2.oid) from pg_proc p2 join pg_namespace n2 on n2.oid = p2.pronamespace where n2.nspname = 'public' and p2.proname = 'role_may_write' limit 1) like '%rlinks%';
  res := res || jsonb_build_object('file','supabase_modules2.sql','ok',ok,'why','portal with link expiry, and rules for the newer modules');

  ok := exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'recruit_submit');
  res := res || jsonb_build_object('file','supabase_recruit.sql','ok',ok,'why','recruitment links and private file storage');

  ok := exists (select 1 from pg_trigger where tgname = 'records_approvals' and not tgisinternal);
  res := res || jsonb_build_object('file','supabase_approvals.sql','ok',ok,'why','database approvals (optional: needs the switch in Inventory > Approvals)');

  return res;
end $$;
revoke all on function public.schema_status() from public;
grant execute on function public.schema_status() to authenticated;
