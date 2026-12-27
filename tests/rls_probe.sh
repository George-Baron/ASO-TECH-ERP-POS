#!/bin/bash
# Row-level-security probe: signs in as different users (role + request.jwt.claim.sub, like Supabase) and tries to read, write and escalate.
# Local: bash tests/rls_probe.sh   (builds database asor_rls).  Live: LIVE="psql connection string" bash tests/rls_probe.sh live  (read the safety notes in docs/SECURITY_MATRIX.md first).
cd "$(dirname "$0")/.."; fail=0; mode=${1:-local}
if [ "$mode" = local ]; then DBN=asor_rls bash render-server/test/wms_setup_db.sh >/dev/null 2>&1 || { echo "FAIL build"; exit 1; }
  P="psql -h /tmp -p 5444 -U pgt -q -X -t -A -d asor_rls"; $P -f supabase_grants.sql >/dev/null 2>&1; [ -f supabase_wms_014_foundation.sql ] && true
else P="psql $LIVE -q -X -t -A"; fi
chk(){ if [ "$2" = "$3" ]; then echo "PASS $1"; else fail=$((fail+1)); echo "FAIL $1: expected [$2] got [$3]"; fi; }
U_ADMIN=00000000-0000-0000-0000-0000000000a1; U_M1=00000000-0000-0000-0000-0000000000a2; U_C1=00000000-0000-0000-0000-0000000000b1; U_C2=00000000-0000-0000-0000-0000000000b2; U_HR=00000000-0000-0000-0000-0000000000b3; U_OFF=00000000-0000-0000-0000-0000000000b4; U_CO2=00000000-0000-0000-0000-0000000000b5
if [ "$mode" = local ]; then $P <<SQL >/dev/null
insert into auth.users(id) values ('$U_CO2'),('$U_ADMIN'),('$U_M1'),('$U_C1'),('$U_C2'),('$U_HR'),('$U_OFF');
insert into profiles(id,username,name,role,branch_id,active) values ('$U_ADMIN','ad','Admin','admin','ALL',true),('$U_M1','m1','Mgr1','manager','B1',true),('$U_C1','c1','Cash1','cashier','B1',true),('$U_C2','c2','Cash2','cashier','B2',true),('$U_HR','hr','Hr','hr','B1',true),('$U_OFF','off','Off','cashier','B1',false);
insert into erp_company(id,name) values ('CO2','Second company') on conflict do nothing;
insert into profiles(id,username,name,role,branch_id,active,company_id) values ('$U_CO2','co2','Co2 admin','admin','ALL',true,'CO2');
insert into records(coll,id,data,u) values ('sales','S-B1','{"branchId":"B1","total":10}',1),('sales','S-B2','{"branchId":"B2","total":99}',1),('products','P1','{"name":"Shared product"}',1),('employees','E1','{"name":"Staff","salary":500000}',1),('journals','J-B2','{"branchId":"B2","lines":[]}',1),('_settings','cfg','{"x":1}',1);
SQL
fi
as(){ echo "begin; set local role ${2:-authenticated}; set local \"request.jwt.claim.sub\" = '$1'; $3; rollback;"; }
q(){ $P -c "$(as "$1" "$2" "$3")" 2>&1 | grep -v "^BEGIN\|^ROLLBACK\|^SET\|^$" | tail -1; }
cnt(){ q "$1" authenticated "select count(*) from records where $2"; }
echo "--- who can read"
chk "anonymous cannot read records" "t" "$(q '' anon 'select count(*) from records' | grep -q 'permission denied' && echo t)"
chk "anonymous cannot read profiles" "t" "$(q '' anon 'select count(*) from profiles' | grep -q 'permission denied' && echo t)"
chk "branch 1 cashier sees own branch sales" 1 "$(cnt $U_C1 "coll='sales' and id='S-B1'")"
chk "branch 1 cashier cannot see branch 2 sales (by exact id)" 0 "$(cnt $U_C1 "coll='sales' and id='S-B2'")"
chk "branch 1 cashier cannot see branch 2 journals" 0 "$(cnt $U_C1 "coll='journals'")"
chk "head office admin sees both branches" 2 "$(cnt $U_ADMIN "coll='sales'")"
chk "cashier cannot read employee and payroll records" 0 "$(cnt $U_C1 "coll='employees'")"
chk "hr officer can read employee records" 1 "$(cnt $U_HR "coll='employees'")"
chk "deactivated user reads nothing" 0 "$(cnt $U_OFF "true")"
chk "cashier sees only own profile" 1 "$(q $U_C1 authenticated 'select count(*) from profiles')"
echo "--- company separation (migration 018)"
chk "other company admin cannot read this company's sales" 0 "$(cnt $U_CO2 "coll='sales'")"
chk "other company admin cannot read this company's products" 0 "$(cnt $U_CO2 "coll='products'")"
chk "other company admin cannot read by exact id" 0 "$(cnt $U_CO2 "id='S-B1'")"
chk "head office admin of this company still reads everything" 2 "$(cnt $U_ADMIN "coll='sales'")"
chk "other company admin cannot edit this company's record" 0 "$(q $U_CO2 authenticated "with x as (update records set data='{\"x\":1}' where coll='products' and id='P1' returning 1) select count(*) from x")"
chk "a record written by a signed-in user gets that user's company, whatever they send" CO2 "$(q $U_CO2 authenticated "insert into records(coll,id,data,u,company_id) values ('products','PC2','{\"name\":\"c2\"}',1,'MAIN') returning company_id" | head -1)"
chk "company cannot be changed by editing" MAIN "$(q $U_ADMIN authenticated "update records set company_id='CO2' where coll='products' and id='P1' returning company_id" | head -1)"
echo "--- who can write"
chk "cashier cannot write a product record" "t" "$(q $U_C1 authenticated "insert into records(coll,id,data,u) values ('products','PX','{\"name\":\"x\"}',1)" | grep -qi 'row-level security\|violates' && echo t)"
chk "cashier cannot write a journal for branch 2" "t" "$(q $U_C1 authenticated "insert into records(coll,id,data,u) values ('sales','HACK','{\"branchId\":\"B2\",\"total\":1}',1)" | grep -qi 'row-level security\|violates' && echo t)"
chk "cashier can write a sale for own branch" 1 "$(q $U_C1 authenticated "with x as (insert into records(coll,id,data,u) values ('sales','OK1','{\"branchId\":\"B1\",\"total\":5}',1) returning 1) select count(*) from x")"
chk "cashier cannot move a sale to branch 2 by editing it" 0 "$(q $U_C1 authenticated "with x as (update records set data='{\"branchId\":\"B2\",\"total\":10}' where coll='sales' and id='S-B1' returning 1) select count(*) from x" | grep -q 'row-level security' && echo 0 || echo moved)"
chk "cashier cannot edit a branch 2 sale" 0 "$(q $U_C1 authenticated "with x as (update records set data='{\"branchId\":\"B2\",\"total\":0}' where coll='sales' and id='S-B2' returning 1) select count(*) from x")"
chk "cashier cannot delete anything" 0 "$(q $U_C1 authenticated "with x as (delete from records where coll='sales' and id='S-B1' returning 1) select count(*) from x")"
chk "manager cannot change settings" "t" "$(q $U_M1 authenticated "update records set data='{\"x\":2}' where coll='_settings'" | grep -qi 'row-level security' && echo t || echo no)"
chk "admin can change settings" 1 "$(q $U_ADMIN authenticated "with x as (update records set data='{\"x\":2}' where coll='_settings' returning 1) select count(*) from x")"
echo "--- escalation"
chk "cashier cannot make themselves admin" 0 "$(q $U_C1 authenticated "with x as (update profiles set role='admin' where id='$U_C1' returning 1) select count(*) from x")"
chk "cashier cannot give themselves all branches" 0 "$(q $U_C1 authenticated "with x as (update profiles set branch_id='ALL' where id='$U_C1' returning 1) select count(*) from x")"
chk "cashier cannot create a new admin profile" "t" "$(q $U_C1 authenticated "insert into profiles(id,username,name,role,branch_id,active) values (gen_random_uuid(),'evil','Evil','admin','ALL',true)" | grep -qi 'row-level security\|violates\|foreign key' && echo t)"
echo "--- KNOWN GAPS (documented in docs/SECURITY_MATRIX.md, not failures yet)"
gap(){ echo "GAP  $1: $2"; }
n=$(cnt $U_C1 "coll='journals' and branch_id='B1'"); [ "$n" = 0 ] || true
$P -c "insert into records(coll,id,data,u) values ('journals','J-B1','{\"branchId\":\"B1\",\"lines\":[]}',1) on conflict do nothing" >/dev/null 2>&1
[ "$(cnt $U_C1 "coll='journals' and id='J-B1'")" = 1 ] && gap "READ" "a branch cashier can read the branch's journals through a direct database query (reads are limited by branch, not by role, except HR records)"
[ "$(cnt $U_C1 "coll='products'")" = 1 ] && gap "READ" "any signed-in user reads shared records such as products and their costs"
echo "fail=$fail"; exit $fail
