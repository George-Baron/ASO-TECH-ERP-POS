-- ASO-TECH SERVICES: security upgrade (run AFTER supabase_setup.sql)
-- Supabase dashboard -> SQL Editor -> New query -> paste everything -> Run. Safe to run more than once.
-- It adds: (1) administrator password reset, (2) roles enforced by the database, (3) locked books.

-- 1. Administrator can set another user's password (the app's "Reset password" button calls this)
create or replace function public.admin_set_password(uid uuid, pw text) returns void
  language plpgsql security definer set search_path = public, auth, extensions as
$$
begin
  if not public.is_admin() then raise exception 'Only an administrator can reset passwords'; end if;
  if pw is null or length(pw) < 6 then raise exception 'Password must be at least 6 characters'; end if;
  update auth.users set encrypted_password = crypt(pw, gen_salt('bf')), updated_at = now() where id = uid;
  if not found then raise exception 'User not found'; end if;
  begin delete from auth.sessions where user_id = uid; exception when others then null; end;
end $$;
revoke all on function public.admin_set_password(uuid, text) from public, anon;
grant execute on function public.admin_set_password(uuid, text) to authenticated;

-- 2. Roles enforced by the database (the app already hides these screens; now the database refuses too).
--    Each role is blocked from writing the record types that are clearly outside its department.
create or replace function public.my_role() returns text
  language sql stable security definer set search_path = public as
$$ select role from public.profiles where id = auth.uid() and active $$;
grant execute on function public.my_role() to authenticated;

create or replace function public.role_may_write(c text) returns boolean
  language sql stable as
$$
  select case public.my_role()
    when 'admin'      then true
    when 'manager'    then true
    when 'sales'      then c <> all (array['products','po','bills','vprices','accounts','periods','budgets','fxrates','fassets','bstmt','recs','putrules','waves','srules','sfields','counts','xfers'])
    when 'warehouse'  then c <> all (array['sales','sessions','cashmoves','holds','points','partners','vprices','accounts','periods','budgets','fxrates','fassets','bstmt','recs','srules','sfields','quotes'])
    when 'purchasing' then c <> all (array['sales','sessions','cashmoves','holds','points','dos','invoices','quotes','accounts','periods','budgets','fxrates','fassets','bstmt','recs','srules','sfields'])
    when 'accounts'   then c <> all (array['products','po','dos','sales','sessions','cashmoves','holds','points','locations','putrules','waves','counts','xfers','quotes','srules','sfields'])
    else false
  end
$$;
grant execute on function public.role_may_write(text) to authenticated;

drop policy if exists records_insert on public.records;
drop policy if exists records_update on public.records;
create policy records_insert on public.records for insert to authenticated
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));
create policy records_update on public.records for update to authenticated
  using (public.is_active() and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch()))
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));

-- 3. Locked books: posted journals, stock movements and the audit log can never be edited or deleted
create or replace function public.records_guard() returns trigger
  language plpgsql as
$$
begin
  if tg_op = 'UPDATE' then
    if old.coll in ('journals','moves','audit') then
      if new.data is distinct from old.data then
        raise exception 'Posted % records are locked. Post a reversing entry instead.', old.coll;
      end if;
      return null;                    -- identical re-send: nothing to do
    end if;
    if new.u < old.u then return null; end if;   -- ignore stale write
  end if;
  new.branch_id  := nullif(new.data ->> 'branchId', '');
  new.updated_at := now();
  return new;
end $$;

create or replace function public.records_no_delete() returns trigger
  language plpgsql as
$$
begin
  if old.coll in ('journals','moves','audit') then
    raise exception 'Posted % records cannot be deleted.', old.coll;
  end if;
  return old;
end $$;
drop trigger if exists records_no_delete on public.records;
create trigger records_no_delete before delete on public.records
  for each row execute function public.records_no_delete();
