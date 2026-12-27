-- ASO-TECH SERVICES: more user roles (run AFTER supabase_setup.sql, supabase_batch3.sql and supabase_phase3.sql).
-- Supabase dashboard -> SQL Editor -> New query -> paste everything -> Run. Safe to run more than once. Deletes nothing.
-- Adds roles: cashier, supervisor, inventory, purchasing_mgr, sales_mgr, production, hr, driver, projects, auditor.
-- The database refuses writes outside each role's job, so hiding a button in the app is never the only protection.

-- 1. Allow the new role names on user profiles
do $$ declare c record; begin
  for c in select conname from pg_constraint
           where conrelid = 'public.profiles'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%role%' loop
    execute format('alter table public.profiles drop constraint %I', c.conname);
  end loop;
end $$;
alter table public.profiles add constraint profiles_role_check check (role in
  ('admin','manager','purchasing','warehouse','sales','accounts',
   'cashier','supervisor','inventory','purchasing_mgr','sales_mgr','production','hr','driver','projects','auditor'));

-- 2. What each role may write. The first six are unchanged from phase 3; the others are listed by the record types their job needs.
create or replace function public.role_may_write(c text) returns boolean
  language sql stable as
$$
  select case public.my_role()
    when 'admin'      then true
    when 'manager'    then true
    when 'sales'      then c <> all (array['products','po','bills','vprices','accounts','periods','budgets','fxrates','fassets','bstmt','recs','putrules','waves','srules','sfields','counts','xfers',
                             'boms','mos','qcs','ncrs','companies','employees','attend','leaves','payruns','wtasks','projects','pcosts'])
    when 'warehouse'  then c <> all (array['sales','sessions','cashmoves','holds','points','partners','vprices','accounts','periods','budgets','fxrates','fassets','bstmt','recs','srules','sfields','quotes',
                             'leads','comms','companies','employees','attend','leaves','payruns','projects','ptime','pcosts'])
    when 'purchasing' then c <> all (array['sales','sessions','cashmoves','holds','points','dos','invoices','quotes','accounts','periods','budgets','fxrates','fassets','bstmt','recs','srules','sfields',
                             'boms','mos','qcs','ncrs','leads','comms','companies','employees','attend','leaves','payruns','wtasks','projects','pcosts'])
    when 'accounts'   then c <> all (array['products','po','dos','sales','sessions','cashmoves','holds','points','locations','putrules','waves','counts','xfers','quotes','srules','sfields',
                             'boms','mos','qcs','ncrs','leads','comms','companies','employees','attend','leaves','payruns','wtasks','projects','pcosts'])
    -- same limits as the user roles they extend
    when 'supervisor'     then c <> all (array['products','po','bills','vprices','accounts','periods','budgets','fxrates','fassets','bstmt','recs','putrules','waves','srules','sfields','counts','xfers',
                             'boms','mos','qcs','ncrs','companies','employees','attend','leaves','payruns','wtasks','projects','pcosts','partners','quotes','dos'])
    when 'sales_mgr'      then c <> all (array['products','po','bills','vprices','accounts','periods','budgets','fxrates','fassets','bstmt','recs','putrules','waves','srules','sfields','counts','xfers',
                             'boms','mos','qcs','ncrs','companies','employees','attend','leaves','payruns','wtasks','projects','pcosts'])
    when 'inventory'      then c <> all (array['sales','sessions','cashmoves','holds','points','partners','vprices','accounts','periods','budgets','fxrates','fassets','bstmt','recs','srules','sfields','quotes',
                             'leads','comms','companies','employees','attend','leaves','payruns','projects','ptime','pcosts'])
    when 'purchasing_mgr' then c <> all (array['sales','sessions','cashmoves','holds','points','dos','invoices','quotes','accounts','periods','budgets','fxrates','fassets','bstmt','recs','srules','sfields',
                             'boms','mos','qcs','ncrs','leads','comms','companies','employees','attend','leaves','payruns','wtasks','projects','pcosts'])
    -- single-job roles: only these record types
    when 'cashier'    then c = any (array['sales','moves','journals','points','sessions','holds','invoices','cashmoves','devices','audit'])
    when 'driver'     then c = any (array['dos','moves','journals','invoices','tasks','devices','audit'])
    when 'hr'         then c = any (array['employees','attend','leaves','payruns','journals','devices','audit'])
    when 'production' then c = any (array['boms','mos','qcs','ncrs','moves','journals','products','locations','wtasks','tasks','devices','audit'])
    when 'projects'   then c = any (array['projects','ptime','pcosts','tasks','devices','audit'])
    when 'auditor'    then c = any (array['devices','audit'])
    else false
  end
$$;
grant execute on function public.role_may_write(text) to authenticated;

-- 3. HR and payroll records are visible to admin, manager and the HR officer only
drop policy if exists records_read on public.records;
create policy records_read on public.records for select to authenticated
  using (public.is_active()
    and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns']) or public.my_role() in ('admin','manager','hr')));

drop policy if exists records_update on public.records;
create policy records_update on public.records for update to authenticated
  using (public.is_active() and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns']) or public.my_role() in ('admin','manager','hr')))
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches','companies') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));
