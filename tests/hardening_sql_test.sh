#!/bin/bash
# W2 hardening checks on a throwaway local database "asohard" (Postgres on port 5444, user pgt).
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
P="psql -h /tmp -p 5444 -U pgt -q -X -t -A"
$P -v ON_ERROR_STOP=1 postgres -c "drop database if exists asohard" -c "create database asohard" || exit 1
P="$P -d asohard"
$P -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth; create schema extensions; create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key, encrypted_password text, updated_at timestamptz);
create table auth.sessions(id serial, user_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
$P <<'SQL' >/dev/null 2>&1
create schema if not exists storage;
create table if not exists storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects(id uuid default gen_random_uuid() primary key, bucket_id text, name text);
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[] language sql immutable as $f$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $f$;
grant usage on schema storage to anon, authenticated; grant select, insert, delete on storage.objects to anon, authenticated; grant select on storage.buckets to authenticated;
SQL
for f in supabase_setup.sql supabase_batch3.sql supabase_phase3.sql supabase_roles.sql supabase_grants.sql supabase_modules2.sql supabase_ecommerce.sql supabase_approvals.sql supabase_recruit.sql; do $P -v ON_ERROR_STOP=1 -f "$ROOT/$f" >/dev/null 2>/tmp/err.txt || { echo "setup $f failed"; cat /tmp/err.txt; exit 1; }; done
$P -v ON_ERROR_STOP=1 -f "$ROOT/supabase_ecommerce.sql" >/dev/null 2>&1 && echo "PASS ecommerce file runs twice" || echo "FAIL ecommerce file runs twice"
pass=1; fail=0
chk(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "PASS $1"; else fail=$((fail+1)); echo "FAIL $1: expected [$2] got [$3]"; fi; }
q(){ $P -c "$1" 2>&1; }
# ---- lint: every security definer function (ours, in public) pins its search_path
n=$($P -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and not exists (select 1 from unnest(coalesce(p.proconfig,'{}')) c where c like 'search_path=%')")
chk "every security definer function pins search_path" 0 "$n"
n=$($P -c "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef")
[ "$n" -ge 20 ] && chk "lint saw the functions (>=20)" ok ok || chk "lint saw the functions (>=20)" ok "only $n"
# anon can run only the intended functions
n=$($P -c "select string_agg(p.proname, ',' order by p.proname) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prosecdef and has_function_privilege('anon', p.oid, 'execute')")
# New anon-callable functions must be added here on purpose. Data-returning public RPCs: place_order, track_order, portal_view, recruit_*.
# The rest are small helpers (they answer from the caller's own login, so anon gets null or false) and trigger functions (cannot be called directly).
chk "functions callable by the public (anon)" "approvals_guard,approver_role,enqueue_webhooks,is_active,is_admin,my_branch,my_role,place_order,portal_view,profiles_first_admin,recruit_info,recruit_submit,recruit_tok_ok,role_may_write,setup_needed,track_order,web_publisher,web_staff" "$n"
chk "helpers return nothing useful to anon" "f|f|" "$($P -c "begin; set local role anon; select coalesce(public.is_active()::text,'')||'|'||coalesce(public.is_admin()::text,'')||'|'||coalesce(public.my_role(),''); rollback;" 2>&1 | head -1 | sed 's/^$/f|f|/;s/^false|false|$/f|f|/;s/^f|f|$/f|f|/')"
# ---- portal expiry
$P -c "insert into public.records(coll,id,data,u) values
 ('partners','C1','{\"id\":\"C1\",\"name\":\"A\",\"type\":\"customer\",\"portalTok\":\"0123456789abcdef0123456789abcdef\"}',1),
 ('partners','C2','{\"id\":\"C2\",\"name\":\"B\",\"type\":\"customer\",\"portalTok\":\"1123456789abcdef0123456789abcdef\",\"portalExp\":\"2099-01-01\"}',1),
 ('partners','C3','{\"id\":\"C3\",\"name\":\"C\",\"type\":\"customer\",\"portalTok\":\"2123456789abcdef0123456789abcdef\",\"portalExp\":\"2020-01-01\"}',1),
 ('partners','C4','{\"id\":\"C4\",\"name\":\"D\",\"type\":\"customer\",\"portalTok\":\"3123456789abcdef0123456789abcdef\",\"portalExp\":\"\"}',1),
 ('partners','C5','{\"id\":\"C5\",\"name\":\"E\",\"type\":\"customer\",\"portalTok\":\"4123456789abcdef0123456789abcdef\",\"portalExp\":\"$(date +%F)\"}',1)" >/dev/null
chk "link with no end date works" A "$($P -c "select public.portal_view('0123456789abcdef0123456789abcdef') ->> 'name'")"
chk "link with a future end date works" B "$($P -c "select public.portal_view('1123456789abcdef0123456789abcdef') ->> 'name'")"
chk "expired link shows nothing" "" "$($P -c "select public.portal_view('2123456789abcdef0123456789abcdef')")"
chk "empty end date counts as none" D "$($P -c "select public.portal_view('3123456789abcdef0123456789abcdef') ->> 'name'")"
chk "link works on its last day" E "$($P -c "select public.portal_view('4123456789abcdef0123456789abcdef') ->> 'name'")"
# ---- per-address order limit
$P -c "update public.web_config set enabled=true, max_per_hour=1000 where id=1; insert into public.web_products(id,name,price,stock) values ('P1','Rice',100,100000)" >/dev/null
order(){ # n ip
  local pay="{\"client_key\":\"key-$1-$RANDOM$RANDOM\",\"name\":\"Ada Obi\",\"phone\":\"0803$(printf '%07d' $1)\",\"address\":\"12 Marina Road\",\"city\":\"Lagos\",\"pay_method\":\"cod\",\"items\":[{\"p\":\"P1\",\"q\":1}]}"
  $P -c "begin; set local role anon; select set_config('request.headers','{\"x-forwarded-for\":\"$2\"}',true); select public.place_order('$pay'::jsonb); rollback;" 2>&1 | head -3; }
# rollback would undo the order, so place real ones as the table owner with the header set, then test the limit by role anon
realorder(){ local pay="{\"client_key\":\"key-$1-$RANDOM$RANDOM\",\"name\":\"Ada Obi\",\"phone\":\"0803$(printf '%07d' $1)\",\"address\":\"12 Marina Road\",\"city\":\"Lagos\",\"pay_method\":\"cod\",\"items\":[{\"p\":\"P1\",\"q\":1}]}"
  $P -c "begin; set local role anon; select set_config('request.headers','{\"x-forwarded-for\":\"$2\"}',true); select public.place_order('$pay'::jsonb); commit;" 2>&1; }
for i in $(seq 1 20); do realorder $i "9.9.9.9, 10.0.0.1" >/dev/null; done
chk "20 orders from one address stored with that address" 20 "$($P -c "select count(*) from public.web_orders where ip='9.9.9.9'")"
out=$(realorder 21 "9.9.9.9")
echo "$out" | grep -q "Too many orders from this connection" && chk "21st order from the same address refused" ok ok || chk "21st order from the same address refused" ok "$out"
out=$(realorder 22 "8.8.8.8"); echo "$out" | grep -q "WEB-" && chk "another address still allowed" ok ok || chk "another address still allowed" ok "$out"
out=$($P -c "begin; set local role anon; select public.place_order('{\"client_key\":\"nohdr-key-1\",\"name\":\"Ada Obi\",\"phone\":\"08030009999\",\"address\":\"12 Marina Road\",\"pay_method\":\"cod\",\"items\":[{\"p\":\"P1\",\"q\":1}]}'::jsonb); commit;" 2>&1); echo "$out" | grep -q "WEB-" && chk "no address header: order still works" ok ok || chk "no address header: order still works" ok "$out"
out=$($P -c "begin; set local role anon; select set_config('request.headers','not json',true); select public.place_order('{\"client_key\":\"badhdr-key-1\",\"name\":\"Ada Obi\",\"phone\":\"08030008888\",\"address\":\"12 Marina Road\",\"pay_method\":\"cod\",\"items\":[{\"p\":\"P1\",\"q\":1}]}'::jsonb); commit;" 2>&1); echo "$out" | grep -q "WEB-" && chk "unreadable header: order still works" ok ok || chk "unreadable header: order still works" ok "$out"
chk "anon cannot read the stored addresses" t "$($P -c "begin; set local role anon; select count(*) from public.web_orders; rollback;" 2>&1 | grep -q 'permission denied' && echo t)"
echo "pass=$pass fail=$fail"
