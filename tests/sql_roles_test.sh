#!/bin/bash
# Checks the database limits of every role. Needs local Postgres on port 5444 (user pgt). Builds a throwaway database "asoroles".
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
P="psql -h /tmp -p 5444 -U pgt -v ON_ERROR_STOP=1 -q -X -t -A"
$P postgres -c "drop database if exists asoroles" -c "create database asoroles"
P="$P -d asoroles"
$P <<'SQL'
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth; create schema extensions; create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key, encrypted_password text, updated_at timestamptz);
create table auth.sessions(id serial, user_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
for f in supabase_setup.sql supabase_batch3.sql supabase_phase3.sql supabase_roles.sql supabase_grants.sql; do $P -f "$ROOT/$f" >/dev/null; done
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
# cashier: sell only
for c in sales moves journals points sessions holds invoices cashmoves audit; do try cashier $c ok; done
for c in products po bills partners quotes dos employees payruns boms accounts periods _settings branches users; do try cashier $c deny; done
# supervisor, sales manager
try supervisor sales ok; try supervisor points ok; try supervisor products deny; try supervisor payruns deny; try supervisor po deny; try supervisor partners deny
try sales_mgr partners ok; try sales_mgr quotes ok; try sales_mgr po deny; try sales_mgr payruns deny
# inventory, purchasing manager
try inventory products ok; try inventory moves ok; try inventory counts ok; try inventory xfers ok; try inventory sales deny; try inventory payruns deny; try inventory accounts deny
try purchasing_mgr po ok; try purchasing_mgr bills ok; try purchasing_mgr sales deny; try purchasing_mgr payruns deny
# production, hr, driver, projects, auditor
try production mos ok; try production boms ok; try production products ok; try production sales deny; try production po deny; try production payruns deny
try hr payruns ok; try hr employees ok; try hr leaves ok; try hr journals ok; try hr sales deny; try hr products deny; try hr po deny
try driver dos ok; try driver moves ok; try driver sales deny; try driver products deny; try driver payruns deny
try projects projects ok; try projects ptime ok; try projects tasks ok; try projects sales deny; try projects products deny
try auditor audit ok; try auditor devices ok; try driver devices ok; for c in sales moves journals products po partners dos employees; do try auditor $c deny; done
# unchanged roles still behave as before
try sales sales ok; try sales products deny; try warehouse moves ok; try warehouse sales deny; try purchasing po ok; try purchasing sales deny; try accounts journals ok; try accounts products deny
try manager payruns ok; try admin payruns ok; try manager _settings deny; try admin _settings ok
# HR records are visible only to admin, manager and hr
for r in admin manager hr; do canread $r 1; done
for r in cashier supervisor inventory purchasing_mgr sales_mgr production driver projects auditor sales warehouse purchasing accounts; do canread $r 0; done
echo "roles checks: $pass passed, $fail failed"
