-- Migration 013: database growth for very busy shops (100,000 sales a day per shop, 10+ shops).
-- The generic `records` table stays the source of truth and the browser keeps working unchanged. This adds DERIVED typed tables that can
-- always be rebuilt from `records`:
--   gr_moves, gr_sales, gr_journal_lines   typed columns, one partition per month, fast range scans and cheap archiving
--   gr_daily                               one small row per day, branch, kind and key (the nightly summary reports read this)
-- Nothing is deleted from `records`. The feed is OFF until you run  select gr_enable();  after the first backfill.
-- Run after 001 to 012. Additive and safe to run twice. Rollback: supabase_wms_013_growth_down.sql (drops only gr_ objects).
create schema if not exists gr_archive;
revoke all on schema gr_archive from public, anon, authenticated;

create table if not exists public.gr_settings(id int primary key default 1 check (id = 1), enabled boolean not null default false, partitions_ahead int not null default 3);
alter table public.gr_settings add column if not exists summary_upto date;   -- every day up to here is in gr_daily (except days listed in gr_dirty)
insert into public.gr_settings(id) values (1) on conflict do nothing;
create table if not exists public.gr_dirty(day date primary key);               -- old days that changed after they were summarised (late-syncing shops); the nightly job rebuilds them
create table if not exists public.gr_state(coll text primary key, last_at timestamptz not null default '1970-01-01', last_id text not null default '', done bigint not null default 0);
create table if not exists public.gr_log(id bigserial primary key, at timestamptz not null default now(), what text not null, detail text);

create table if not exists public.gr_moves(day date not null, id text not null, branch_id text, product text, loc text, type text, qty numeric, cost numeric, lot text, ref text, at_ms bigint,
  primary key (day, id)) partition by range (day);
create table if not exists public.gr_sales(day date not null, id text not null, branch_id text, total numeric, lines int, at_ms bigint,
  primary key (day, id)) partition by range (day);
create table if not exists public.gr_journal_lines(day date not null, jid text not null, n int not null, branch_id text, acc text, dr numeric, cr numeric, ref text,
  primary key (day, jid, n)) partition by range (day);
create index if not exists gr_moves_id_idx on public.gr_moves (id);
create index if not exists gr_moves_prod_idx on public.gr_moves (branch_id, product, day);
create index if not exists gr_sales_id_idx on public.gr_sales (id);
create index if not exists gr_sales_br_idx on public.gr_sales (branch_id, day);
create index if not exists gr_jl_id_idx on public.gr_journal_lines (jid);
create index if not exists gr_jl_acc_idx on public.gr_journal_lines (acc, day);
create table if not exists public.gr_moves_default partition of public.gr_moves default;
create table if not exists public.gr_sales_default partition of public.gr_sales default;
create table if not exists public.gr_journal_lines_default partition of public.gr_journal_lines default;

create table if not exists public.gr_daily(day date not null, branch_id text not null, kind text not null, key text not null default '', cnt bigint not null default 0, a numeric not null default 0, b numeric not null default 0,
  primary key (day, branch_id, kind, key));
-- kind 'sales' : cnt = sales, a = total sold
-- kind 'moves' : key = move type, cnt = movements, a = quantity, b = value (quantity x cost)
-- kind 'gl'    : key = account, cnt = lines, a = debit, b = credit

alter table public.gr_dirty enable row level security; revoke all on public.gr_dirty from anon, authenticated;
alter table public.gr_settings enable row level security; alter table public.gr_state enable row level security; alter table public.gr_log enable row level security;
alter table public.gr_moves enable row level security; alter table public.gr_sales enable row level security; alter table public.gr_journal_lines enable row level security; alter table public.gr_daily enable row level security;
revoke all on public.gr_settings, public.gr_state, public.gr_log, public.gr_moves, public.gr_sales, public.gr_journal_lines, public.gr_daily from anon, authenticated;
revoke all on public.gr_moves_default, public.gr_sales_default, public.gr_journal_lines_default from anon, authenticated;

create or replace function public.gr_num(t text) returns numeric language sql immutable set search_path = public, pg_temp as $$
  select case when t ~ '^-?[0-9]+(\.[0-9]+)?$' then t::numeric else 0 end $$;
create or replace function public.gr_day(t text, fb timestamptz) returns date language plpgsql immutable set search_path = public, pg_temp as $$
begin
  if t ~ '^\d{4}-\d{2}-\d{2}' then return substr(t,1,10)::date; end if;
  return (fb at time zone 'UTC')::date;
exception when others then return (fb at time zone 'UTC')::date; end $$;

-- one monthly partition per table (name gr_moves_2026_12 etc.)
create or replace function public.gr_make_partition(p_month date) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare m date := date_trunc('month', p_month)::date; t text;
begin
  foreach t in array array['gr_moves','gr_sales','gr_journal_lines'] loop
    if to_regclass('gr_archive.' || t || '_' || to_char(m,'YYYY_MM')) is not null then continue; end if;   -- archived month stays archived
    if to_regclass('public.' || t || '_' || to_char(m,'YYYY_MM')) is not null then continue; end if;
    -- rows for this month may already sit in the default partition (an old-dated record arrived before its month existed): lift them out, create, put them back
    execute format('create temp table gr_lift_p on commit drop as select * from public.%I where day >= %L and day < %L', t || '_default', m, (m + interval '1 month')::date);
    execute format('delete from public.%I where day >= %L and day < %L', t || '_default', m, (m + interval '1 month')::date);
    execute format('create table public.%I partition of public.%I for values from (%L) to (%L)', t || '_' || to_char(m,'YYYY_MM'), t, m, (m + interval '1 month')::date);
    execute format('insert into public.%I select * from gr_lift_p', t);
    drop table gr_lift_p;
    execute format('alter table public.%I enable row level security', t || '_' || to_char(m,'YYYY_MM'));
    execute format('revoke all on public.%I from anon, authenticated', t || '_' || to_char(m,'YYYY_MM'));
  end loop;
end $$;
-- makes partitions from the earliest month in records up to N months ahead (run monthly, also called by the backfill)
create or replace function public.gr_ensure_partitions() returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare lo date; hi date; m date; n int := 0; a int;
begin
  select partitions_ahead into a from gr_settings where id = 1;
  select coalesce(min(gr_day(data->>'date', updated_at)), current_date) into lo from records where coll in ('moves','sales','journals') and coalesce(data->>'arc','') <> 'true';
  lo := date_trunc('month', lo)::date; hi := date_trunc('month', current_date + (a || ' month')::interval)::date; m := lo;
  while m <= hi loop perform gr_make_partition(m); m := (m + interval '1 month')::date; n := n + 1; end loop;
  return n;
end $$;

-- put one record into the typed tables (idempotent: replaces whatever was there for that id)
create or replace function public.gr_apply(p_coll text, p_id text, p_data jsonb, p_branch text, p_at timestamptz) returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare d date := gr_day(p_data->>'date', p_at); l jsonb; i int := 0;
begin
  if coalesce(p_data->>'arc','') = 'true' then return; end if;      -- device-made monthly summaries are not real documents
  if d < current_date then insert into gr_dirty(day) values (d) on conflict do nothing; end if;   -- a past day that may already be summarised
  if p_coll = 'moves' then
    delete from gr_moves where id = p_id and day <> d;
    insert into gr_moves(day,id,branch_id,product,loc,type,qty,cost,lot,ref,at_ms) values (d,p_id,coalesce(p_data->>'branchId',p_branch),p_data->>'p',p_data->>'loc',p_data->>'type',gr_num(p_data->>'q'),gr_num(p_data->>'cost'),nullif(p_data->>'lot',''),p_data->>'ref',gr_num(p_data->>'t')::bigint)
    on conflict (day,id) do update set branch_id=excluded.branch_id, product=excluded.product, loc=excluded.loc, type=excluded.type, qty=excluded.qty, cost=excluded.cost, lot=excluded.lot, ref=excluded.ref, at_ms=excluded.at_ms;
  elsif p_coll = 'sales' then
    delete from gr_sales where id = p_id and day <> d;
    insert into gr_sales(day,id,branch_id,total,lines,at_ms) values (d,p_id,coalesce(p_data->>'branchId',p_branch),gr_num(p_data->>'total'),case when jsonb_typeof(p_data->'lines')='array' then jsonb_array_length(p_data->'lines') else 0 end,gr_num(p_data->>'t')::bigint)
    on conflict (day,id) do update set branch_id=excluded.branch_id, total=excluded.total, lines=excluded.lines, at_ms=excluded.at_ms;
  elsif p_coll = 'journals' then
    delete from gr_journal_lines where jid = p_id;
    if jsonb_typeof(p_data->'lines') = 'array' then
      for l in select * from jsonb_array_elements(p_data->'lines') loop
        i := i + 1;
        insert into gr_journal_lines(day,jid,n,branch_id,acc,dr,cr,ref) values (d,p_id,i,coalesce(p_data->>'branchId',p_branch),l->>'acc',gr_num(l->>'dr'),gr_num(l->>'cr'),p_data->>'ref');
      end loop;
    end if;
  end if;
end $$;

create or replace function public.gr_feed() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not (select enabled from gr_settings where id = 1) then return null; end if;
  begin
    if tg_op = 'DELETE' then
      if old.coll = 'moves' then delete from gr_moves where id = old.id; elsif old.coll = 'sales' then delete from gr_sales where id = old.id; else delete from gr_journal_lines where jid = old.id; end if;
    else perform gr_apply(new.coll, new.id, new.data, new.branch_id, new.updated_at); end if;
  exception when others then
    insert into gr_log(what, detail) values ('feed failed', tg_op || ' ' || coalesce(new.coll, old.coll) || '/' || coalesce(new.id, old.id) || ': ' || sqlerrm);   -- never block a sale because the typed copy failed
  end;
  return null;
end $$;
drop trigger if exists gr_feed_trg on public.records;
create trigger gr_feed_trg after insert or update on public.records for each row when (new.coll in ('moves','sales','journals')) execute function public.gr_feed();
drop trigger if exists gr_feed_del on public.records;
create trigger gr_feed_del after delete on public.records for each row when (old.coll in ('moves','sales','journals')) execute function public.gr_feed();

-- copy existing records in batches; call repeatedly until it returns 0. Safe to stop and continue.
create or replace function public.gr_backfill(p_limit int default 5000) returns int language plpgsql security definer set search_path = public, pg_temp as $$
declare c text; n int := 0; k int; r record; st gr_state;
begin
  perform gr_ensure_partitions();
  foreach c in array array['moves','sales','journals'] loop
    insert into gr_state(coll) values (c) on conflict do nothing;
    select * into st from gr_state where coll = c;
    k := 0;
    for r in select id, data, branch_id, updated_at from records where coll = c and (updated_at, id) > (st.last_at, st.last_id) order by updated_at, id limit p_limit loop
      perform gr_apply(c, r.id, r.data, r.branch_id, r.updated_at); k := k + 1; st.last_at := r.updated_at; st.last_id := r.id;
    end loop;
    update gr_state set last_at = st.last_at, last_id = st.last_id, done = done + k where coll = c;
    n := n + k;
  end loop;
  return n;
end $$;

create or replace function public.gr_enable() returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare s int;
begin
  perform gr_ensure_partitions();
  update gr_settings set enabled = true where id = 1;
  -- catch up anything written between the last backfill and now
  loop s := gr_backfill(5000); exit when s = 0; end loop;
  insert into gr_log(what) values ('enabled');
  return 'enabled';
end $$;
create or replace function public.gr_disable() returns void language sql security definer set search_path = public, pg_temp as $$ update gr_settings set enabled = false where id = 1 $$;

-- nightly summary: rebuilds the days in the range from the typed tables (idempotent)
create or replace function public.gr_refresh_summary(p_from date default current_date - 2, p_to date default current_date) returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare n bigint := 0; k bigint;
begin
  delete from gr_daily where day between p_from and p_to;
  insert into gr_daily(day,branch_id,kind,key,cnt,a,b) select day, coalesce(branch_id,''), 'sales', '', count(*), sum(total), 0 from gr_sales where day between p_from and p_to group by 1,2; get diagnostics k = row_count; n := n + k;
  insert into gr_daily(day,branch_id,kind,key,cnt,a,b) select day, coalesce(branch_id,''), 'moves', coalesce(type,''), count(*), sum(qty), sum(qty*cost) from gr_moves where day between p_from and p_to group by 1,2,4; get diagnostics k = row_count; n := n + k;
  insert into gr_daily(day,branch_id,kind,key,cnt,a,b) select day, coalesce(branch_id,''), 'gl', coalesce(acc,''), count(*), sum(dr), sum(cr) from gr_journal_lines where day between p_from and p_to group by 1,2,4; get diagnostics k = row_count; n := n + k;
  return n;
end $$;
-- rebuild every day (first time, or after an archive restore). Afterwards reports can trust the summary up to yesterday.
create or replace function public.gr_refresh_all() returns bigint language plpgsql security definer set search_path = public, pg_temp as $$
declare lo date; hi date; n bigint := 0;
begin
  select min(d), max(d) into lo, hi from (select min(day) d from gr_moves union all select min(day) from gr_sales union all select min(day) from gr_journal_lines union all select max(day) from gr_moves union all select max(day) from gr_sales union all select max(day) from gr_journal_lines) x;
  delete from gr_dirty;
  if lo is not null then n := gr_refresh_summary(lo, greatest(hi, current_date)); end if;
  update gr_settings set summary_upto = current_date - 1 where id = 1;
  return n;
end $$;
-- the nightly job: rebuild days that changed late, then the days since the last run. Needs gr_refresh_all() to have been run once.
create or replace function public.gr_nightly() returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare up date; d date; nd int := 0; n bigint := 0; parts int;
begin
  select summary_upto into up from gr_settings where id = 1;
  if up is null then return jsonb_build_object('skipped', 'run gr_refresh_all() once first'); end if;
  parts := gr_ensure_partitions();
  for d in delete from gr_dirty where day in (select day from gr_dirty order by day limit 400) returning day loop n := n + gr_refresh_summary(d, d); nd := nd + 1; end loop;
  if up < current_date - 1 then n := n + gr_refresh_summary(up + 1, current_date); end if;
  update gr_settings set summary_upto = greatest(up, current_date - 1) where id = 1;
  return jsonb_build_object('dirty_days_rebuilt', nd, 'rows', n, 'summary_upto', current_date - 1, 'dirty_left', (select count(*) from gr_dirty));
end $$;
-- one source for every report: the summary where it is complete, the typed tables for today, for days after the last summary and for days that changed late
create or replace function public.gr_report_daily(p_from date, p_to date, p_branch text default null)
returns table(day date, branch_id text, kind text, key text, cnt bigint, a numeric, b numeric) language plpgsql stable security definer set search_path = public, pg_temp as $$
declare up date;
begin
  select summary_upto into up from gr_settings where id = 1;
  return query
  select s.day, s.branch_id, s.kind, s.key, s.cnt, s.a, s.b from gr_daily s
   where up is not null and s.day between p_from and least(p_to, up) and s.day not in (select x.day from gr_dirty x) and (p_branch is null or s.branch_id = p_branch)
  union all
  select g.day, coalesce(g.branch_id,''), 'sales', '', count(*), sum(g.total), 0::numeric from gr_sales g
   where g.day between p_from and p_to and (up is null or g.day > up or g.day in (select x.day from gr_dirty x)) and (p_branch is null or g.branch_id = p_branch) group by 1,2
  union all
  select g.day, coalesce(g.branch_id,''), 'moves', coalesce(g.type,''), count(*), sum(g.qty), sum(g.qty*g.cost) from gr_moves g
   where g.day between p_from and p_to and (up is null or g.day > up or g.day in (select x.day from gr_dirty x)) and (p_branch is null or g.branch_id = p_branch) group by 1,2,4
  union all
  select g.day, coalesce(g.branch_id,''), 'gl', coalesce(g.acc,''), count(*), sum(g.dr), sum(g.cr) from gr_journal_lines g
   where g.day between p_from and p_to and (up is null or g.day > up or g.day in (select x.day from gr_dirty x)) and (p_branch is null or g.branch_id = p_branch) group by 1,2,4;
end $$;

-- archive: moves an old month's partitions out of the live tables into schema gr_archive (still queryable by the owner, not read by normal reports).
-- Summaries in gr_daily are kept. Refuses the current month and the last two full months. `records` is NOT touched.
create or replace function public.gr_archive_month(p_month date) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare m date := date_trunc('month', p_month)::date; t text; nm text; rows bigint; tot bigint := 0;
begin
  if m >= date_trunc('month', current_date - interval '2 months')::date then raise exception 'GR_TOO_RECENT: only months older than two full months can be archived'; end if;
  perform gr_make_partition(m);   -- lifts any rows that landed in the default partition into the month first
  perform gr_refresh_summary(m, (m + interval '1 month - 1 day')::date);   -- make sure the summary is complete before detaching
  foreach t in array array['gr_moves','gr_sales','gr_journal_lines'] loop
    nm := t || '_' || to_char(m,'YYYY_MM');
    if to_regclass('public.' || nm) is null then continue; end if;
    execute format('select count(*) from public.%I', nm) into rows; tot := tot + rows;
    execute format('alter table public.%I detach partition public.%I', t, nm);
    execute format('alter table public.%I set schema gr_archive', nm);
  end loop;
  insert into gr_log(what, detail) values ('archived', to_char(m,'YYYY-MM') || ' ' || tot || ' rows');
  return to_char(m,'YYYY-MM') || ': ' || tot || ' rows moved to gr_archive';
end $$;
create or replace function public.gr_restore_month(p_month date) returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare m date := date_trunc('month', p_month)::date; t text; nm text; cnt int := 0;
begin
  foreach t in array array['gr_moves','gr_sales','gr_journal_lines'] loop
    nm := t || '_' || to_char(m,'YYYY_MM');
    if to_regclass('gr_archive.' || nm) is null then continue; end if;
    execute format('alter table gr_archive.%I set schema public', nm);
    -- rows written for this month while it was archived sit in the default partition: lift them out, attach, put them back
    execute format('create temp table gr_lift on commit drop as select * from public.%I where day >= %L and day < %L', t || '_default', m, (m + interval '1 month')::date);
    execute format('delete from public.%I where day >= %L and day < %L', t || '_default', m, (m + interval '1 month')::date);
    execute format('alter table public.%I attach partition public.%I for values from (%L) to (%L)', t, nm, m, (m + interval '1 month')::date);
    if t = 'gr_moves' then insert into gr_moves select * from gr_lift on conflict (day,id) do update set branch_id=excluded.branch_id, product=excluded.product, loc=excluded.loc, type=excluded.type, qty=excluded.qty, cost=excluded.cost, lot=excluded.lot, ref=excluded.ref, at_ms=excluded.at_ms;
    elsif t = 'gr_sales' then insert into gr_sales select * from gr_lift on conflict (day,id) do update set branch_id=excluded.branch_id, total=excluded.total, lines=excluded.lines, at_ms=excluded.at_ms;
    else insert into gr_journal_lines select * from gr_lift on conflict (day,jid,n) do update set branch_id=excluded.branch_id, acc=excluded.acc, dr=excluded.dr, cr=excluded.cr, ref=excluded.ref; end if;
    drop table gr_lift;
    cnt := cnt + 1;
  end loop;
  insert into gr_log(what, detail) values ('restored', to_char(m,'YYYY-MM'));
  return to_char(m,'YYYY-MM') || ': ' || cnt || ' tables restored';
end $$;

-- health: sizes and counts so you can watch growth (read by the owner or the server)
create or replace function public.gr_health() returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  select jsonb_build_object(
    'enabled', (select enabled from gr_settings where id=1),
    'records_rows', (select reltuples::bigint from pg_class where oid='public.records'::regclass),
    'records_size', pg_size_pretty(pg_total_relation_size('public.records')),
    'moves_rows', (select count(*) from gr_moves), 'sales_rows', (select count(*) from gr_sales), 'journal_line_rows', (select count(*) from gr_journal_lines),
    'typed_size', pg_size_pretty((select coalesce(sum(pg_total_relation_size(inhrelid)),0) from pg_inherits where inhparent in ('public.gr_moves'::regclass,'public.gr_sales'::regclass,'public.gr_journal_lines'::regclass))::bigint),
    'summary_rows', (select count(*) from gr_daily),
    'partitions', (select count(*) from pg_inherits where inhparent in ('public.gr_moves'::regclass,'public.gr_sales'::regclass,'public.gr_journal_lines'::regclass)),
    'archived_tables', (select count(*) from pg_tables where schemaname='gr_archive'),
    'feed_failures', (select count(*) from gr_log where what='feed failed'),
    'backfill', (select coalesce(jsonb_object_agg(coll, done),'{}') from gr_state)) into r;
  return r;
end $$;

revoke execute on function public.gr_num(text), public.gr_day(text,timestamptz), public.gr_make_partition(date), public.gr_ensure_partitions(), public.gr_apply(text,text,jsonb,text,timestamptz), public.gr_feed(),
  public.gr_backfill(int), public.gr_enable(), public.gr_disable(), public.gr_refresh_summary(date,date), public.gr_refresh_all(), public.gr_nightly(), public.gr_report_daily(date,date,text), public.gr_archive_month(date), public.gr_restore_month(date), public.gr_health() from public, anon, authenticated;
insert into public.wms_schema_version(version, name) values (13, 'growth') on conflict (version) do nothing;
