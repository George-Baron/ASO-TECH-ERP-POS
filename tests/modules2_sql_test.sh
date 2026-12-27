#!/bin/bash
# Checks the database limits of every role. Needs local Postgres on port 5444 (user pgt). Builds a throwaway database "asomod2".
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
P="psql -h /tmp -p 5444 -U pgt -v ON_ERROR_STOP=1 -q -X -t -A"
$P postgres -c "drop database if exists asomod2" -c "create database asomod2"
P="$P -d asomod2"
$P <<'SQL'
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth; create schema extensions; create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key, encrypted_password text, updated_at timestamptz);
create table auth.sessions(id serial, user_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
for f in supabase_setup.sql supabase_batch3.sql supabase_phase3.sql supabase_roles.sql supabase_grants.sql supabase_modules2.sql; do $P -f "$ROOT/$f" >/dev/null; done
ROLES="admin manager purchasing warehouse sales accounts cashier supervisor inventory purchasing_mgr sales_mgr production hr driver projects auditor"
i=0
for r in $ROLES; do i=$((i+1)); id=$(printf '00000000-0000-0000-0000-%012d' $i)
  $P -c "insert into auth.users(id) values ('$id'); insert into public.profiles(id,username,name,role,branch_id,active) values ('$id','$r','$r','$r','ALL',true) on conflict (id) do update set role='$r', active=true;" >/dev/null 2>&1 || $P -c "update public.profiles set role='$r' where id='$id'" >/dev/null
done
# make sure the admin row exists first (first profile becomes admin by trigger), then set the others
for r in $ROLES; do id=$(printf '00000000-0000-0000-0000-%012d' $(echo $ROLES | tr ' ' '\n' | grep -n "^$r$" | cut -d: -f1)); $P -c "update public.profiles set role='$r', active=true, branch_id='ALL' where id='$id'" >/dev/null; done
pass=0; fail=0
try(){ # role collection expect(ok|deny)
  local id=$(printf '00000000-0000-0000-0000-%012d' $(echo $ROLES | tr ' ' '\n' | grep -n "^$1$" | cut -d: -f1)) rid="t$RANDOM$RANDOM"
  local out; out=$($P -c "begin; set local role authenticated; select set_config('request.jwt.claim.sub','$id',true); insert into public.records(coll,id,data,u) values ('$2','$rid','{\"id\":\"$rid\",\"branchId\":\"B1\"}',1); rollback;" 2>&1 | tr '\n' ' ') || true
  local got=ok; echo "$out" | grep -qi "row-level security\|permission denied\|violates" && got=deny
  if [ "$got" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL $1 writing $2: expected $3 got $got ($out)"; fi; }
canread(){ local id=$(printf '00000000-0000-0000-0000-%012d' $(echo $ROLES | tr ' ' '\n' | grep -n "^$1$" | cut -d: -f1))
  local n; n=$($P -c "begin; set local role authenticated; select set_config('request.jwt.claim.sub','$id',true); select count(*) from public.records where coll='employees'; rollback;" 2>&1 | grep -E '^[0-9]+$' | tail -1)
  [ "$n" = "$2" ] && pass=$((pass+1)) || { fail=$((fail+1)); echo "FAIL $1 reading employees: expected $2 got $n"; }; }
# seed one HR record as the database owner
$P -c "insert into public.records(coll,id,data,u) values ('employees','E1','{\"id\":\"E1\",\"branchId\":\"B1\"}',1)" >/dev/null
# --- new record types
for c in jobs applicants; do for r in admin manager hr; do try $r $c ok; done; for r in cashier sales warehouse supervisor sales_mgr inventory purchasing accounts production driver projects auditor; do try $r $c deny; done; done
for c in torders ktickets; do for r in cashier admin manager supervisor; do try $r $c ok; done; for r in driver hr projects auditor production; do try $r $c deny; done; done
try cashier tickets deny; try sales tickets ok; try supervisor tickets ok; try sales_mgr rtables ok; try cashier rtables deny
# old rules still hold after the wrapper
try cashier sales ok; try cashier products deny; try cashier payruns deny; try hr payruns ok; try warehouse sales deny; try manager _settings deny; try admin _settings ok
# applicants are readable only by admin, manager, hr (personal data)
$P -c "insert into public.records(coll,id,data,u) values ('applicants','AP1','{\"id\":\"AP1\",\"name\":\"X\"}',1)" >/dev/null
rd(){ local id=$(printf '00000000-0000-0000-0000-%012d' $(echo $ROLES | tr ' ' '\n' | grep -n "^$1$" | cut -d: -f1)); local n; n=$($P -c "begin; set local role authenticated; select set_config('request.jwt.claim.sub','$id',true); select count(*) from public.records where coll='applicants'; rollback;" 2>&1 | grep -E '^[0-9]+$' | head -1); [ "$n" = "$2" ] && pass=$((pass+1)) || { fail=$((fail+1)); echo "FAIL $1 reading applicants: expected $2 got $n"; }; }
for r in admin manager hr; do rd $r 1; done; for r in cashier sales warehouse supervisor sales_mgr auditor; do rd $r 0; done
# running the file twice changes nothing
$P -f "$ROOT/supabase_modules2.sql" >/dev/null && try hr applicants ok && try cashier torders ok && try sales applicants deny
# --- portal
$P <<'SQL' >/dev/null
insert into public.records(coll,id,data,u) values
 ('partners','C1','{"id":"C1","name":"Ada Stores","type":"customer","portalTok":"0123456789abcdef0123456789abcdef"}',1),
 ('partners','C2','{"id":"C2","name":"Other Customer","type":"customer"}',1),
 ('partners','V1p','{"id":"V1p","name":"Sup Ltd","type":"vendor","portalTok":"fedcba9876543210fedcba9876543210"}',1),
 ('partners','C3','{"id":"C3","name":"Gone","type":"customer","del":true,"portalTok":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}',1),
 ('invoices','I1','{"id":"I1","no":"INV-1","custId":"C1","date":"2026-12-01","total":1000}',1),
 ('invoices','I2','{"id":"I2","no":"INV-2","custId":"C1","date":"2026-12-05","total":500}',1),
 ('invoices','I3','{"id":"I3","no":"INV-3","custId":"C2","date":"2026-12-05","total":9999}',1),
 ('payments','Y1','{"id":"Y1","kind":"inv","doc":"I1","amt":400}',1),
 ('payments','Y2','{"id":"Y2","kind":"inv","doc":"I1","amt":100,"del":true}',1),
 ('dos','D1','{"id":"D1","no":"DO-1","custId":"C1","date":"2026-12-01","status":"delivered"}',1),
 ('po','P1','{"id":"P1","no":"PO-1","vendorId":"V1p","date":"2026-12-02","status":"received"}',1),
 ('bills','B1','{"id":"B1","no":"BILL-1","vendorId":"V1p","date":"2026-12-03","total":700}',1),
 ('payments','Y3','{"id":"Y3","kind":"bill","doc":"B1","amt":200}',1);
SQL
q(){ $P -c "begin; set local role anon; select $1; rollback;" 2>&1 | grep -v '^BEGIN$\|^ROLLBACK$\|^SET$'; }
chk(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL $1: expected [$2] got [$3]"; fi; }
chk "customer total invoices" 2 "$(q "jsonb_array_length(public.portal_view('0123456789abcdef0123456789abcdef') -> 'invoices')")"
chk "customer paid on INV-1 (deleted payment ignored)" 400 "$(q "(public.portal_view('0123456789abcdef0123456789abcdef') -> 'invoices' -> 1 ->> 'paid')::numeric")"
chk "customer due on INV-1" 600 "$(q "(public.portal_view('0123456789abcdef0123456789abcdef') -> 'invoices' -> 1 ->> 'due')::numeric")"
chk "customer sees no other customer's invoice" 0 "$(q "(select count(*) from jsonb_array_elements(public.portal_view('0123456789abcdef0123456789abcdef') -> 'invoices') x where x ->> 'no' = 'INV-3')")"
chk "customer has deliveries" 1 "$(q "jsonb_array_length(public.portal_view('0123456789abcdef0123456789abcdef') -> 'orders')")"
chk "customer view has no vendor data" t "$(q "(public.portal_view('0123456789abcdef0123456789abcdef') ? 'bills') = false")"
chk "vendor bill due" 500 "$(q "(public.portal_view('fedcba9876543210fedcba9876543210') -> 'bills' -> 0 ->> 'due')::numeric")"
chk "vendor sees PO" 1 "$(q "jsonb_array_length(public.portal_view('fedcba9876543210fedcba9876543210') -> 'purchase_orders')")"
chk "vendor view has no invoices" t "$(q "(public.portal_view('fedcba9876543210fedcba9876543210') ? 'invoices') = false")"
chk "unknown token gives nothing" t "$(q "public.portal_view('00000000000000000000000000000000') is null")"
chk "deleted contact gives nothing" t "$(q "public.portal_view('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa') is null")"
chk "malformed token gives nothing" t "$(q "public.portal_view('x'' or 1=1 --') is null")"
chk "null token gives nothing" t "$(q "public.portal_view(null) is null")"
chk "no cost, phone or email leaks: only expected keys" "bills,name,purchase_orders,type" "$(q "(select string_agg(k, ',' order by k) from jsonb_object_keys(public.portal_view('fedcba9876543210fedcba9876543210')) k)")"
# anon cannot read records directly
out=$($P -c "begin; set local role anon; select count(*) from public.records; rollback;" 2>&1 || true); echo "$out" | grep -qi "permission denied" && pass=$((pass+1)) || { fail=$((fail+1)); echo "FAIL anon can read records: $out"; }
echo "modules2 checks: $pass passed, $fail failed"
[ $fail -eq 0 ]
