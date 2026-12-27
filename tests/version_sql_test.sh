#!/bin/bash
# W7 schema_status on a throwaway database "asover". Needs local Postgres on port 5444 (user pgt).
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
P="psql -h /tmp -p 5444 -U pgt -q -X -t -A"
$P -v ON_ERROR_STOP=1 postgres -c "drop database if exists asover" -c "create database asover" || exit 1
P="$P -d asover"
$P -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth; create schema extensions; create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key, encrypted_password text, updated_at timestamptz);
create table auth.sessions(id serial, user_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
create schema storage; create table storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects(id uuid default gen_random_uuid() primary key, bucket_id text, name text); alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable as $f$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $f$;
grant usage on schema storage to anon, authenticated; grant select, insert, delete on storage.objects to anon, authenticated; grant select on storage.buckets to authenticated;
SQL
pass=0; fail=0
chk(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); echo "PASS $1"; else fail=$((fail+1)); echo "FAIL $1: expected [$2] got [$3]"; fi; }
ADM=00000000-0000-0000-0000-000000000001; CAS=00000000-0000-0000-0000-000000000002
st(){ $P -c "begin; set local role authenticated; select set_config('request.jwt.claim.sub','$ADM',true); select public.schema_status(); rollback;" 2>&1; }
# only setup + version run first: status shows what is missing
for f in supabase_setup.sql supabase_version.sql; do $P -v ON_ERROR_STOP=1 -f "$ROOT/$f" >/dev/null 2>&1 || { echo "setup $f failed"; exit 1; }; done
$P -c "insert into auth.users(id) values ('$ADM'); insert into public.profiles(id,username,name,role,branch_id,active) values ('$ADM','a','a','admin','ALL',true) on conflict (id) do nothing" >/dev/null
miss(){ $P -c "begin; set local role authenticated; select set_config('request.jwt.claim.sub','$ADM',true); select 'MISS:'||coalesce(string_agg(x->>'file',','),'') from jsonb_array_elements(public.schema_status()) x where not (x->>'ok')::boolean; rollback;" 2>&1 | grep '^MISS:' | sed 's/^MISS://'; }
chk "bare setup: later files reported missing" "supabase_batch3.sql,supabase_phase3.sql,supabase_roles.sql,supabase_grants.sql,supabase_ecommerce.sql,supabase_modules2.sql,supabase_recruit.sql,supabase_approvals.sql" "$(miss)"
for f in supabase_batch3.sql supabase_phase3.sql supabase_roles.sql supabase_grants.sql supabase_ecommerce.sql; do $P -v ON_ERROR_STOP=1 -f "$ROOT/$f" >/dev/null 2>&1; done
chk "after five files: only the newest three missing" "supabase_modules2.sql,supabase_recruit.sql,supabase_approvals.sql" "$(miss)"
for f in supabase_modules2.sql supabase_recruit.sql supabase_approvals.sql; do $P -v ON_ERROR_STOP=1 -f "$ROOT/$f" >/dev/null 2>&1; done
$P -c "insert into auth.users(id) values ('$CAS'); insert into public.profiles(id,username,name,role,branch_id,active) values ('$CAS','c','c','cashier','ALL',true)" >/dev/null
chk "after all files: nothing missing" "" "$(miss)"
out=$($P -c "begin; set local role authenticated; select set_config('request.jwt.claim.sub','$CAS',true); select public.schema_status(); rollback;" 2>&1); echo "$out" | grep -q "Only an administrator" && chk "non-admin refused" ok ok || chk "non-admin refused" ok "$out"
out=$($P -c "begin; set local role anon; select public.schema_status(); rollback;" 2>&1); echo "$out" | grep -qi "permission denied" && chk "anon cannot call it" ok ok || chk "anon cannot call it" ok "$out"
$P -v ON_ERROR_STOP=1 -f "$ROOT/supabase_version.sql" >/dev/null 2>&1 && chk "runs twice" ok ok || chk "runs twice" ok fail
n=$(st | grep -o '"file"' | wc -l); chk "nine files reported" 9 "$n"
echo "pass=$pass fail=$fail"
