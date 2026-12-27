#!/bin/bash
# W1 database approvals. Needs local Postgres on port 5444 (user pgt). Builds a throwaway database "asoappr".
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
P="psql -h /tmp -p 5444 -U pgt -q -X -t -A"
$P -v ON_ERROR_STOP=1 postgres -c "drop database if exists asoappr" -c "create database asoappr" || exit 1
P="$P -d asoappr"
$P -v ON_ERROR_STOP=1 <<'SQL'
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth; create schema extensions; create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key, encrypted_password text, updated_at timestamptz);
create table auth.sessions(id serial, user_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
for f in supabase_setup.sql supabase_batch3.sql supabase_phase3.sql supabase_roles.sql supabase_grants.sql supabase_modules2.sql; do $P -v ON_ERROR_STOP=1 -f "$ROOT/$f" >/dev/null || { echo "setup $f failed"; exit 1; }; done
$P -v ON_ERROR_STOP=1 -f "$ROOT/supabase_approvals.sql" >/dev/null && $P -v ON_ERROR_STOP=1 -f "$ROOT/supabase_approvals.sql" >/dev/null && echo "PASS runs twice" || echo "FAIL runs twice"
ROLES="admin manager inventory warehouse sales cashier"
i=0; for r in $ROLES; do i=$((i+1)); id=$(printf '00000000-0000-0000-0000-%012d' $i)
  $P -c "insert into auth.users(id) values ('$id'); insert into public.profiles(id,username,name,role,branch_id,active) values ('$id','$r','$r','admin','ALL',true) on conflict (id) do nothing" >/dev/null; done
i=0; for r in $ROLES; do i=$((i+1)); id=$(printf '00000000-0000-0000-0000-%012d' $i); $P -c "update public.profiles set role='$r', active=true, branch_id='ALL' where id='$id'" >/dev/null; done
uid(){ printf '00000000-0000-0000-0000-%012d' $(echo $ROLES | tr ' ' '\n' | grep -n "^$1$" | cut -d: -f1); }
pass=0; fail=0
run(){ # role sql  -> prints output
  $P -c "begin; set local role authenticated; select set_config('request.jwt.claim.sub','$(uid $1)',true); $2; rollback;" 2>&1; }
exp(){ # name role sql ok|deny (a refusal must come from this file: its message names approval or approver or decide)
  local out; out=$(run "$2" "$3"); local got=ok; echo "$out" | grep -qi "error" && got=deny; [ "$4" = deny ] && ! echo "$out" | grep -qi "approv\|decide" && got="deny-from-elsewhere"
  if [ "$got" = "$4" ]; then pass=$((pass+1)); echo "PASS $1"; else fail=$((fail+1)); echo "FAIL $1: expected $4 got $got ($out)"; fi; }
mvins(){ echo "insert into public.records(coll,id,data,u) values ('moves','$1','{\"id\":\"$1\",\"type\":\"adjust\",\"ref\":\"$2\",\"q\":$3,\"cost\":$4}',1)"; }
rqins(){ echo "insert into public.records(coll,id,data,u) values ('adjreqs','$1','{\"id\":\"$1\",\"status\":\"$2\",\"by\":\"$(uid ${3:-warehouse})\"}',1)"; }
# settings row: limit 1000, enforcement OFF
$P -c "insert into public.records(coll,id,data,u) values ('_settings','main','{\"adjLimit\":1000}',1)" >/dev/null
exp "off: warehouse large adjustment allowed" warehouse "$(mvins M1 ADJ-1 -50 100)" ok
$P -c "update public.records set data='{\"adjLimit\":1000,\"adjEnforce\":true}' where id='main'" >/dev/null
exp "on: warehouse small adjustment (value 900) allowed" warehouse "$(mvins M2 ADJ-2 -9 100)" ok
exp "on: warehouse large adjustment (value 5000) refused" warehouse "$(mvins M3 ADJ-3 -50 100)" deny
exp "on: large positive adjustment refused too" warehouse "$(mvins M4 ADJ-4 50 100)" deny
exp "on: sales large adjustment refused" sales "$(mvins M5 ADJ-5 -50 100)" deny
exp "on: manager large adjustment allowed" manager "$(mvins M6 ADJ-6 -50 100)" ok
exp "on: inventory large adjustment allowed" inventory "$(mvins M7 ADJ-7 -50 100)" ok
exp "on: admin large adjustment allowed" admin "$(mvins M8 ADJ-8 -50 100)" ok
exp "on: a stock count (CNT) is not limited" warehouse "$(mvins M9 CNT-1 -50 100)" ok
exp "on: a sale move is not limited" warehouse "insert into public.records(coll,id,data,u) values ('moves','M10','{\"id\":\"M10\",\"type\":\"sale\",\"ref\":\"S1\",\"q\":-500,\"cost\":100}',1)" ok
exp "on: adjustment at exactly the limit allowed" warehouse "$(mvins M11 ADJ-11 -10 100)" ok
$P -c "insert into public.records(coll,id,data,u) values ('adjreqs','Q1','{\"id\":\"Q1\",\"status\":\"pending\",\"by\":\"$(uid warehouse)\"}',1)" >/dev/null
exp "on: warehouse can create a pending request" warehouse "$(rqins Q2 pending)" ok
exp "on: warehouse cannot create an already approved request" warehouse "$(rqins Q3 approved)" deny
exp "on: requester cannot approve own request" warehouse "update public.records set data=jsonb_set(data,'{status}','\"approved\"'),u=2 where id='Q1'" deny
exp "on: sales cannot approve" sales "update public.records set data=jsonb_set(data,'{status}','\"approved\"'),u=2 where id='Q1'" deny
exp "on: manager can approve" manager "update public.records set data=jsonb_set(data,'{status}','\"approved\"'),u=2 where id='Q1'" ok
exp "on: inventory can reject" inventory "update public.records set data=jsonb_set(data,'{status}','\"rejected\"'),u=2 where id='Q1'" ok
exp "on: manager who made the request cannot approve it" manager "insert into public.records(coll,id,data,u) values ('adjreqs','Q4','{\"id\":\"Q4\",\"status\":\"pending\",\"by\":\"$(uid manager)\"}',1); update public.records set data=jsonb_set(data,'{status}','\"approved\"'),u=2 where id='Q4'" deny
exp "on: requester can withdraw" warehouse "update public.records set data=jsonb_set(data,'{status}','\"withdrawn\"'),u=2 where id='Q1'" ok
# limit 0 means no limit
$P -c "update public.records set data='{\"adjLimit\":0,\"adjEnforce\":true}' where id='main'" >/dev/null
exp "on with limit 0: nothing refused" warehouse "$(mvins M12 ADJ-12 -500 100)" ok
# flag as text '1' also counts as on; bad numbers do not crash
$P -c "update public.records set data='{\"adjLimit\":\"abc\",\"adjEnforce\":true}' where id='main'" >/dev/null
exp "on with a broken limit: no crash, nothing refused" warehouse "$(mvins M13 ADJ-13 -500 100)" ok
# service writes (no signed-in user) are not checked
$P -c "update public.records set data='{\"adjLimit\":1000,\"adjEnforce\":true}' where id='main'" >/dev/null
out=$($P -c "begin; $(mvins M14 ADJ-14 -500 100); rollback;" 2>&1); echo "$out" | grep -qi error && { fail=$((fail+1)); echo "FAIL server write refused ($out)"; } || { pass=$((pass+1)); echo "PASS server write not checked"; }
# unrelated collections unaffected
exp "on: other collections unaffected" warehouse "insert into public.records(coll,id,data,u) values ('tickets','T1','{\"id\":\"T1\"}',1)" ok
echo "pass=$pass fail=$fail"
