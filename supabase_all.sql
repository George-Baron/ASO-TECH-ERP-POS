-- ASO-TECH SERVICES: database setup for Supabase
-- Run this ONCE: Supabase dashboard -> SQL Editor -> New query -> paste everything -> Run.

-- 1. Staff profiles (one row per login; the login itself lives in Supabase Auth)
create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  username    text not null unique,
  name        text not null,
  role        text not null default 'sales'
              check (role in ('admin','manager','purchasing','warehouse','sales','accounts')),
  branch_id   text not null default 'ALL',
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- 2. All business records (products, sales, journals, ...). One row per record.
create table if not exists public.records (
  coll        text not null,
  id          text not null,
  branch_id   text,
  data        jsonb not null,
  u           bigint not null default 0,
  updated_at  timestamptz not null default now(),
  primary key (coll, id)
);
create index if not exists records_updated_idx on public.records (updated_at);

-- 3. Helper functions (SECURITY DEFINER so they can read profiles without recursion)
create or replace function public.is_active() returns boolean
  language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.profiles where id = auth.uid() and active) $$;

create or replace function public.is_admin() returns boolean
  language sql stable security definer set search_path = public as
$$ select exists (select 1 from public.profiles where id = auth.uid() and active and role = 'admin') $$;

create or replace function public.my_branch() returns text
  language sql stable security definer set search_path = public as
$$ select branch_id from public.profiles where id = auth.uid() and active $$;

create or replace function public.setup_needed() returns boolean
  language sql stable security definer set search_path = public as
$$ select not exists (select 1 from public.profiles) $$;

grant execute on function public.setup_needed() to anon, authenticated;
grant execute on function public.is_active(), public.is_admin(), public.my_branch() to authenticated;

-- 4. The very first profile always becomes the administrator
create or replace function public.profiles_first_admin() returns trigger
  language plpgsql security definer set search_path = public as
$$
begin
  if not exists (select 1 from public.profiles) then
    new.role := 'admin'; new.branch_id := 'ALL'; new.active := true;
  end if;
  return new;
end $$;
drop trigger if exists profiles_first_admin on public.profiles;
create trigger profiles_first_admin before insert on public.profiles
  for each row execute function public.profiles_first_admin();

-- 5. Records: stamp the time, copy the branch from the data, and never let an older edit overwrite a newer one
create or replace function public.records_guard() returns trigger
  language plpgsql as
$$
begin
  if tg_op = 'UPDATE' and new.u < old.u then
    return null;                      -- ignore stale write
  end if;
  new.branch_id  := nullif(new.data ->> 'branchId', '');
  new.updated_at := now();
  return new;
end $$;
drop trigger if exists records_guard on public.records;
create trigger records_guard before insert or update on public.records
  for each row execute function public.records_guard();

-- 6. Row Level Security: this is what actually protects the data
alter table public.profiles enable row level security;
alter table public.records  enable row level security;

drop policy if exists profiles_read   on public.profiles;
drop policy if exists profiles_insert on public.profiles;
drop policy if exists profiles_update on public.profiles;
drop policy if exists profiles_delete on public.profiles;
create policy profiles_read   on public.profiles for select to authenticated
  using (id = auth.uid() or public.is_admin());
create policy profiles_insert on public.profiles for insert to authenticated
  with check (public.is_admin() or (id = auth.uid() and public.setup_needed()));
create policy profiles_update on public.profiles for update to authenticated
  using (public.is_admin()) with check (public.is_admin());
create policy profiles_delete on public.profiles for delete to authenticated
  using (public.is_admin());

drop policy if exists records_read   on public.records;
drop policy if exists records_insert on public.records;
drop policy if exists records_update on public.records;
drop policy if exists records_delete on public.records;
-- Branch-limited staff only see their own branch's records plus shared ones (products, contacts, ...)
create policy records_read on public.records for select to authenticated
  using (public.is_active() and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch()));
create policy records_insert on public.records for insert to authenticated
  with check (public.is_active()
    and (coll not in ('_settings','branches') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));
create policy records_update on public.records for update to authenticated
  using (public.is_active() and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch()))
  with check (public.is_active()
    and (coll not in ('_settings','branches') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));
create policy records_delete on public.records for delete to authenticated
  using (public.is_admin());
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
-- ASO-TECH SERVICES: phase 3 database upgrade (run AFTER supabase_setup.sql and supabase_batch3.sql)
-- Supabase dashboard -> SQL Editor -> New query -> paste everything -> Run. Safe to run more than once.
-- Adds: (1) HR/payroll data readable and writable only by admin and manager, plus write limits for the new
-- modules, (2) API keys, (3) webhooks with a delivery queue, (4) an AI agent run log and a facts function.
-- Nothing here deletes or rewrites existing data.

-- 1. Role limits for the new record types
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
    else false
  end
$$;
grant execute on function public.role_may_write(text) to authenticated;

drop policy if exists records_read on public.records;
create policy records_read on public.records for select to authenticated
  using (public.is_active()
    and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns']) or public.my_role() in ('admin','manager')));

drop policy if exists records_insert on public.records;
drop policy if exists records_update on public.records;
create policy records_insert on public.records for insert to authenticated
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches','companies') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));
create policy records_update on public.records for update to authenticated
  using (public.is_active() and (branch_id is null or public.my_branch() = 'ALL' or branch_id = public.my_branch())
    and (coll <> all (array['employees','attend','leaves','payruns']) or public.my_role() in ('admin','manager')))
  with check (public.is_active() and public.role_may_write(coll)
    and (coll not in ('_settings','branches','companies') or public.is_admin())
    and (nullif(data ->> 'branchId','') is null or public.my_branch() = 'ALL' or data ->> 'branchId' = public.my_branch()));

-- 2. API keys. The raw key is shown once, only its SHA-256 hash is stored. The API never exposes these collections.
create table if not exists public.api_keys (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  key_hash text not null unique,
  collections text[] not null,
  can_write boolean not null default false,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  last_used timestamptz
);
alter table public.api_keys enable row level security;
drop policy if exists api_keys_admin on public.api_keys;
create policy api_keys_admin on public.api_keys for all to authenticated using (public.is_admin()) with check (public.is_admin());

create or replace function public.create_api_key(p_name text, p_collections text[], p_write boolean default false) returns text
  language plpgsql security definer set search_path = public, extensions as
$$
declare raw text;
begin
  if not public.is_admin() then raise exception 'Only an administrator can create API keys'; end if;
  if coalesce(trim(p_name),'') = '' then raise exception 'Give the key a name'; end if;
  if p_collections is null or cardinality(p_collections) = 0 then raise exception 'Choose at least one collection'; end if;
  if p_collections && array['employees','attend','leaves','payruns','users','_settings','sessions','audit'] then
    raise exception 'HR, payroll, users, settings, sessions and audit data cannot be opened through the API';
  end if;
  if p_write and p_collections && array['journals','moves'] then
    raise exception 'The API can read journals and stock moves but never write them';
  end if;
  raw := 'asot_' || encode(gen_random_bytes(24), 'hex');
  insert into public.api_keys(name, key_hash, collections, can_write) values (trim(p_name), encode(digest(raw, 'sha256'), 'hex'), p_collections, coalesce(p_write,false));
  return raw;
end $$;
revoke all on function public.create_api_key(text, text[], boolean) from public, anon;
grant execute on function public.create_api_key(text, text[], boolean) to authenticated;

-- 3. Webhooks: a queue filled by a trigger and drained by the webhook-dispatch function
create table if not exists public.webhooks (
  id uuid primary key default gen_random_uuid(),
  url text not null check (url ~ '^https://'),
  secret text not null,
  events text[] not null,
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create table if not exists public.webhook_deliveries (
  id bigserial primary key,
  webhook_id uuid not null references public.webhooks(id) on delete cascade,
  event text not null,
  payload jsonb not null,
  status text not null default 'pending' check (status in ('pending','sent','failed')),
  attempts int not null default 0,
  next_try timestamptz not null default now(),
  response_code int,
  last_error text,
  created_at timestamptz not null default now()
);
create index if not exists webhook_deliveries_due on public.webhook_deliveries(status, next_try);
alter table public.webhooks enable row level security;
alter table public.webhook_deliveries enable row level security;
drop policy if exists webhooks_admin on public.webhooks;
drop policy if exists webhook_deliveries_admin on public.webhook_deliveries;
create policy webhooks_admin on public.webhooks for all to authenticated using (public.is_admin()) with check (public.is_admin());
create policy webhook_deliveries_admin on public.webhook_deliveries for select to authenticated using (public.is_admin());

create or replace function public.create_webhook(p_url text, p_events text[]) returns text
  language plpgsql security definer set search_path = public, extensions as
$$
declare sec text;
begin
  if not public.is_admin() then raise exception 'Only an administrator can create webhooks'; end if;
  if p_url !~ '^https://' then raise exception 'The webhook address must start with https://'; end if;
  if p_events is null or cardinality(p_events) = 0 then raise exception 'Choose at least one event, for example sales.created or *'; end if;
  sec := 'whsec_' || encode(gen_random_bytes(24), 'hex');
  insert into public.webhooks(url, secret, events) values (p_url, sec, p_events);
  return sec;
end $$;
revoke all on function public.create_webhook(text, text[]) from public, anon;
grant execute on function public.create_webhook(text, text[]) to authenticated;

create or replace function public.enqueue_webhooks() returns trigger
  language plpgsql security definer set search_path = public as
$$
declare ev text;
begin
  if new.coll in ('employees','attend','leaves','payruns','users','_settings','sessions','audit') then return new; end if;
  if tg_op = 'UPDATE' and new.data is not distinct from old.data then return new; end if;   -- nothing changed: no event
  ev := new.coll || case tg_op when 'INSERT' then '.created' else '.updated' end;
  insert into public.webhook_deliveries(webhook_id, event, payload)
    select w.id, ev, jsonb_build_object('event', ev, 'collection', new.coll, 'id', new.id, 'data', new.data, 'at', now())
    from public.webhooks w
    where w.active and (ev = any(w.events) or (new.coll || '.*') = any(w.events) or '*' = any(w.events));
  return new;
end $$;
drop trigger if exists records_webhooks on public.records;
create trigger records_webhooks after insert or update on public.records
  for each row execute function public.enqueue_webhooks();

-- Dispatcher helpers: callable only with the service role (the dispatcher function), not by signed-in users
create or replace function public.claim_webhook_deliveries(n int default 20)
  returns table(id bigint, url text, secret text, event text, payload jsonb, attempts int)
  language plpgsql security definer set search_path = public as
$$
begin
  return query
  with c as (
    select d.id from public.webhook_deliveries d join public.webhooks w on w.id = d.webhook_id
    where d.status = 'pending' and d.next_try <= now() and w.active
    order by d.next_try limit n for update of d skip locked
  ), u as (
    update public.webhook_deliveries d set attempts = d.attempts + 1, next_try = now() + interval '5 minutes'
    from c where d.id = c.id returning d.id, d.webhook_id, d.event, d.payload, d.attempts
  )
  select u.id, w.url, w.secret, u.event, u.payload, u.attempts from u join public.webhooks w on w.id = u.webhook_id;
end $$;
create or replace function public.finish_webhook_delivery(p_id bigint, p_ok boolean, p_code int, p_err text) returns void
  language plpgsql security definer set search_path = public as
$$
begin
  update public.webhook_deliveries set
    status = case when p_ok then 'sent' when attempts >= 6 then 'failed' else 'pending' end,
    response_code = p_code, last_error = left(p_err, 300),
    next_try = case when p_ok or attempts >= 6 then next_try else now() + (power(2, attempts) || ' minutes')::interval end
  where id = p_id;
end $$;
revoke all on function public.claim_webhook_deliveries(int), public.finish_webhook_delivery(bigint, boolean, int, text) from public, anon, authenticated;

-- 4. AI agent: run log and a compact facts function (the agent never sees raw tables, only these facts)
create table if not exists public.ai_runs (
  id bigserial primary key,
  agent text not null,
  created_at timestamptz not null default now(),
  facts jsonb,
  proposals jsonb,
  created_tasks int not null default 0,
  model text,
  status text not null default 'ok',
  error text
);
alter table public.ai_runs enable row level security;
drop policy if exists ai_runs_admin on public.ai_runs;
create policy ai_runs_admin on public.ai_runs for select to authenticated using (public.is_admin());

create or replace function public.ai_facts_inventory() returns jsonb
  language sql stable security definer set search_path = public as
$$
  with stock as (select data ->> 'p' as p, sum((data ->> 'q')::numeric) as q from public.records where coll = 'moves' group by 1),
       prod as (select id, data ->> 'name' as name, data ->> 'sku' as sku, coalesce(nullif(data ->> 'reorder','')::numeric, 0) as reorder from public.records where coll = 'products'),
       low as (select prod.id, prod.sku, prod.name, coalesce(stock.q, 0) as on_hand, prod.reorder as reorder_level
               from prod left join stock on stock.p = prod.id where prod.reorder > 0 and coalesce(stock.q, 0) <= prod.reorder
               order by coalesce(stock.q, 0) - prod.reorder limit 40)
  select jsonb_build_object('low_stock', coalesce((select jsonb_agg(to_jsonb(low)) from low), '[]'::jsonb))
$$;
revoke all on function public.ai_facts_inventory() from public, anon, authenticated;

-- 5. AI agents: per-agent switch, autonomy level (0 observe, 1 suggest, 2 draft, 3 escalate, 4 self-maintain) and daily cap.
-- No level can post journals, pay, confirm or receive orders, or change stock. All agents start switched OFF.
create table if not exists public.ai_config (
  agent text primary key check (agent in ('inventory','demand','finance','sales','hr')),
  enabled boolean not null default false,
  level int not null default 1 check (level between 0 and 4),
  daily_cap int not null default 10 check (daily_cap between 1 and 50)
);
insert into public.ai_config(agent) values ('inventory'),('demand'),('finance'),('sales'),('hr') on conflict do nothing;
alter table public.ai_config enable row level security;
drop policy if exists ai_config_admin on public.ai_config;
create policy ai_config_admin on public.ai_config for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Demand planner facts: a plain moving-average forecast computed here, not by the model.
create or replace function public.ai_facts_demand() returns jsonb
  language sql stable security definer set search_path = public as
$$
  with mv as (select data ->> 'p' as p, (data ->> 'date')::date as d, -(data ->> 'q')::numeric as out_q
              from public.records where coll = 'moves' and data ->> 'type' in ('sale','delivery','return') and nullif(data ->> 'date','') is not null),
       sold as (select p, sum(out_q) filter (where d > current_date - 28) as s28,
                       sum(out_q) filter (where d > current_date - 14) as s14,
                       sum(out_q) filter (where d <= current_date - 14 and d > current_date - 28) as sprev
                from mv group by p),
       stock as (select data ->> 'p' as p, sum((data ->> 'q')::numeric) as q from public.records where coll = 'moves' group by 1),
       prod as (select id, data ->> 'name' as name, data ->> 'sku' as sku from public.records where coll = 'products'),
       calc as (select prod.id, prod.sku, prod.name, coalesce(stock.q, 0) as on_hand, round(coalesce(sold.s28, 0) / 28.0, 2) as per_day,
                       round(coalesce(sold.s14, 0) - coalesce(sold.sprev, 0), 2) as trend_units,
                       ceil(coalesce(sold.s28, 0) / 28.0 * (7 + 14 + 7) - coalesce(stock.q, 0)) as suggested_qty
                from prod join sold on sold.p = prod.id left join stock on stock.p = prod.id where coalesce(sold.s28, 0) > 0),
       pick as (select * from calc where suggested_qty > 0 order by (on_hand / nullif(per_day, 0)) nulls last limit 30)
  select jsonb_build_object('assumptions', 'moving average of the last 28 days, 7 days lead time, 14 days review, 7 days safety',
                            'reorder_candidates', coalesce((select jsonb_agg(to_jsonb(pick)) from pick), '[]'::jsonb))
$$;

-- Finance facts: overdue customer balances (customer name and amounts only, no contact details).
create or replace function public.ai_facts_finance() returns jsonb
  language sql stable security definer set search_path = public as
$$
  with inv as (select id, data ->> 'custId' as cust, (data ->> 'date')::date as d, (data ->> 'total')::numeric as total from public.records where coll = 'invoices' and nullif(data ->> 'date','') is not null),
       pay as (select data ->> 'doc' as doc, sum((data ->> 'amt')::numeric) as amt from public.records where coll = 'payments' and data ->> 'kind' = 'inv' group by 1),
       ret as (select data ->> 'docId' as doc, sum(coalesce(nullif(data ->> 'credit','')::numeric, 0)) as cr from public.records where coll = 'returns' and data ->> 'docKind' = 'inv' group by 1),
       due as (select inv.cust, inv.d, inv.total - coalesce(pay.amt, 0) - coalesce(ret.cr, 0) as owed,
                      coalesce((select nullif(p.data ->> 'terms','')::int from public.records p where p.coll = 'partners' and p.id = inv.cust), 30) as terms
               from inv left join pay on pay.doc = inv.id left join ret on ret.doc = inv.id),
       late as (select cust, count(*) as invoices, round(sum(owed), 2) as owed, max(current_date - (d + terms)) as days_overdue from due where owed > 0.005 and current_date > d + terms group by cust),
       top as (select late.cust as id, coalesce((select p.data ->> 'name' from public.records p where p.coll = 'partners' and p.id = late.cust), '(unknown)') as customer, invoices, owed, days_overdue from late order by owed desc limit 15)
  select jsonb_build_object('overdue_customers', coalesce((select jsonb_agg(to_jsonb(top)) from top), '[]'::jsonb), 'total_overdue', coalesce((select sum(owed) from late), 0))
$$;

-- Sales facts: product movement against the previous 30 days, and customers who stopped buying.
create or replace function public.ai_facts_sales() returns jsonb
  language sql stable security definer set search_path = public as
$$
  with l as (select data ->> 'p' as p, (data ->> 'date')::date as d, -(data ->> 'q')::numeric as q from public.records where coll = 'moves' and data ->> 'type' = 'sale' and nullif(data ->> 'date','') is not null),
       cur as (select p, sum(q) as q from l where d > current_date - 30 group by p),
       prev as (select p, sum(q) as q from l where d <= current_date - 30 and d > current_date - 60 group by p),
       mover as (select pr.id, pr.data ->> 'name' as name, coalesce(cur.q, 0) as last_30, coalesce(prev.q, 0) as prev_30
                 from public.records pr left join cur on cur.p = pr.id left join prev on prev.p = pr.id where pr.coll = 'products' and (coalesce(cur.q, 0) + coalesce(prev.q, 0)) > 0),
       drops as (select * from mover where prev_30 >= 5 and last_30 <= prev_30 * 0.5 order by prev_30 - last_30 desc limit 10),
       buy as (select data ->> 'custId' as cust, (data ->> 'date')::date as d from public.records where coll = 'sales' and coalesce(data ->> 'custId','') not in ('','P_walkin') and nullif(data ->> 'date','') is not null
               union all select data ->> 'custId', (data ->> 'date')::date from public.records where coll = 'invoices' and nullif(data ->> 'date','') is not null),
       lapsed as (select cust, count(*) filter (where d > current_date - 180) as orders_180d, max(d) as last_order from buy group by cust
                  having count(*) filter (where d > current_date - 180) >= 3 and max(d) < current_date - 45),
       lap as (select lapsed.cust as id, coalesce((select p.data ->> 'name' from public.records p where p.coll = 'partners' and p.id = lapsed.cust), '(unknown)') as customer, orders_180d, last_order from lapsed order by orders_180d desc limit 10)
  select jsonb_build_object('products_slowing', coalesce((select jsonb_agg(to_jsonb(drops)) from drops), '[]'::jsonb), 'customers_gone_quiet', coalesce((select jsonb_agg(to_jsonb(lap)) from lap), '[]'::jsonb))
$$;

-- HR facts: counts only. No names, no salaries, no personal data ever leave the database through this function.
create or replace function public.ai_facts_hr() returns jsonb
  language sql stable security definer set search_path = public as
$$
  select jsonb_build_object(
    'leave_requests_waiting', (select count(*) from public.records where coll = 'leaves' and data ->> 'status' = 'pending'),
    'oldest_leave_request_days', (select coalesce(max(current_date - (data ->> 'from')::date), 0) from public.records where coll = 'leaves' and data ->> 'status' = 'pending' and nullif(data ->> 'from','') is not null),
    'payroll_runs_not_posted', (select count(*) from public.records where coll = 'payruns' and data ->> 'status' in ('draft','verified')),
    'payroll_runs_waiting_verification', (select count(*) from public.records where coll = 'payruns' and data ->> 'status' = 'draft'),
    'absences_last_30_days', (select count(*) from public.records where coll = 'attend' and data ->> 'status' = 'absent' and (data ->> 'date')::date > current_date - 30),
    'active_employees', (select count(*) from public.records where coll = 'employees' and coalesce(data ->> 'end','') = ''))
$$;
revoke all on function public.ai_facts_demand(), public.ai_facts_finance(), public.ai_facts_sales(), public.ai_facts_hr() from public, anon, authenticated;
