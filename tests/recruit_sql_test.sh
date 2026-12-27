#!/bin/bash
# Checks the database limits of every role. Needs local Postgres on port 5444 (user pgt). Builds a throwaway database "asorecruit".
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
P="psql -h /tmp -p 5444 -U pgt -v ON_ERROR_STOP=1 -q -X -t -A"
$P postgres -c "drop database if exists asorecruit" -c "create database asorecruit"
P="$P -d asorecruit"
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
# --- Supabase storage stand-in (the real one exists on Supabase)
$P <<'SQL' >/dev/null 2>&1
create schema if not exists storage;
create table if not exists storage.buckets(id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects(id uuid default gen_random_uuid() primary key, bucket_id text, name text);
alter table storage.objects enable row level security;
create or replace function storage.foldername(name text) returns text[] language sql immutable as $f$ select (string_to_array(name,'/'))[1:array_length(string_to_array(name,'/'),1)-1] $f$;
grant usage on schema storage to anon, authenticated; grant select, insert, delete on storage.objects to anon, authenticated; grant select on storage.buckets to authenticated;
SQL
$P -f "$ROOT/supabase_recruit.sql" >/dev/null && $P -f "$ROOT/supabase_recruit.sql" >/dev/null && pass=$((pass+1)) || { fail=$((fail+1)); echo "FAIL recruit sql did not run twice"; }
chk(){ if [ "$2" = "$3" ]; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL $1: expected [$2] got [$3]"; fi; }
has(){ if echo "$3" | grep -q "$2"; then pass=$((pass+1)); else fail=$((fail+1)); echo "FAIL $1: expected to contain [$2] got [$3]"; fi; }
A=aaaaaaaaaaaaaaaa1111111111111111; O=bbbbbbbbbbbbbbbb2222222222222222; OFF=cccccccccccccccc3333333333333333; EXP=dddddddddddddddd4444444444444444; CL=eeeeeeeeeeeeeeee5555555555555555; RL=ffffffffffffffff6666666666666666
$P <<SQL >/dev/null
insert into public.records(coll,id,data,u) values
 ('jobs','J1','{"id":"J1","title":"Store keeper","dept":"Warehouse","status":"open","descr":"Count stock"}',1),
 ('jobs','J2','{"id":"J2","title":"Closed job","status":"closed"}',1),
 ('applicants','AP1','{"id":"AP1","job":"J1","name":"Hannah Offer","status":"offer","hist":[],"u":5}',5),
 ('rlinks','L1','{"id":"L1","tok":"$A","kind":"apply","job":"J1","max":2}',1),
 ('rlinks','L2','{"id":"L2","tok":"$O","kind":"onboard","applicant":"AP1","docs":["ID card","Passport photo"]}',1),
 ('rlinks','L3','{"id":"L3","tok":"$OFF","kind":"apply","job":"J1","off":true}',1),
 ('rlinks','L4','{"id":"L4","tok":"$EXP","kind":"apply","job":"J1","exp":"2000-01-01"}',1),
 ('rlinks','L5','{"id":"L5","tok":"$CL","kind":"apply","job":"J2"}',1),
 ('rlinks','L6','{"id":"L6","tok":"$RL","kind":"apply","job":"J1"}',1);
SQL
an(){ $P -c "set role anon; $1" 2>&1 || true; }
# link status
has "info: live apply link" "Store keeper" "$(an "select public.recruit_info('$A')")"
for t in $OFF $EXP $CL 00000000000000000000000000000000; do chk "info: dead link $t is null" "" "$(an "select public.recruit_info('$t')")"; done
chk "info: junk token is null" "" "$(an "select public.recruit_info('x'' or 1=1 --')")"
has "info: onboarding shows the document list" "Passport photo" "$(an "select public.recruit_info('$O')")"
# uploads: anon may write only into a live link's folder
up(){ an "insert into storage.objects(bucket_id,name) values ('$1','$2')"; }
r=$(up recruit "$A/x1/cv.pdf"); chk "upload to a live link folder" "" "$r"
r=$(up recruit "$OFF/x1/cv.pdf"); has "upload to a switched-off link is refused" "row-level security" "$r"
r=$(up recruit "$EXP/x1/cv.pdf"); has "upload to an expired link is refused" "row-level security" "$r"
r=$(up recruit "nothing/x1/cv.pdf"); has "upload to an unknown folder is refused" "row-level security" "$r"
r=$(up other "$A/x1/cv.pdf"); has "upload to another bucket is refused" "row-level security" "$r"
chk "anon cannot list files" 0 "$(an "select count(*) from storage.objects" | tr -d ' ')"
uid(){ printf '00000000-0000-0000-0000-%012d' $(echo $ROLES | tr ' ' '\n' | grep -n "^$1$" | cut -d: -f1); }
sel(){ $P -c "begin; set local role authenticated; select set_config('request.jwt.claim.sub','$(uid $1)',true); select count(*) from storage.objects where bucket_id='recruit'; rollback;" 2>&1 | grep -E '^[0-9]+$' | head -1; }
for r in admin manager hr; do chk "$r can read recruit files" 1 "$(sel $r)"; done
for r in cashier sales warehouse supervisor auditor; do chk "$r cannot read recruit files" 0 "$(sel $r)"; done
# submissions
sub(){ an "select public.recruit_submit('$1', '$2'::jsonb)"; }
has "no CV is refused" "upload your CV" "$(sub $A '{"name":"Ada Obi","phone":"0803"}')"
has "file that never uploaded is refused" "did not upload" "$(sub $A "{\"name\":\"Ada Obi\",\"phone\":\"0803\",\"files\":[{\"path\":\"$A/x2/ghost.pdf\",\"name\":\"ghost.pdf\"}]}")"
has "file from another link's folder is refused" "did not upload" "$(sub $A "{\"name\":\"Ada Obi\",\"phone\":\"0803\",\"files\":[{\"path\":\"$OFF/x1/cv.pdf\",\"name\":\"cv.pdf\"}]}")"
has "path trickery is refused" "did not upload" "$(sub $A "{\"name\":\"Ada Obi\",\"phone\":\"0803\",\"files\":[{\"path\":\"$A/../x/cv.pdf\",\"name\":\"cv.pdf\"}]}")"
has "short name is refused" "full name" "$(sub $A "{\"name\":\"A\",\"phone\":\"0803\",\"files\":[{\"path\":\"$A/x1/cv.pdf\",\"name\":\"cv.pdf\"}]}")"
has "bad email is refused" "email address" "$(sub $A "{\"name\":\"Ada Obi\",\"email\":\"nope\",\"files\":[{\"path\":\"$A/x1/cv.pdf\",\"name\":\"cv.pdf\"}]}")"
has "no phone or email is refused" "phone number or an email" "$(sub $A "{\"name\":\"Ada Obi\",\"files\":[{\"path\":\"$A/x1/cv.pdf\",\"name\":\"cv.pdf\"}]}")"
has "dead link refuses a submission" "no longer active" "$(sub $OFF "{\"name\":\"Ada Obi\",\"phone\":\"0803\",\"files\":[]}")"
has "valid application accepted" "ok\": true" "$(sub $A "{\"name\":\"Ada Obi\",\"phone\":\"0803\",\"email\":\"ada@x.com\",\"note\":\"Hello\",\"files\":[{\"path\":\"$A/x1/cv.pdf\",\"name\":\"cv.pdf\",\"label\":\"CV\",\"size\":1234}]}")"
chk "applicant record created as New, web, linked to the job" "new|t|J1|1" "$($P -t -A -c "select (data->>'status')||'|'||((data->>'web')::boolean)::text||'|'||(data->>'job')||'|'||jsonb_array_length(data->'docs') from public.records where coll='applicants' and data->>'linkTok'='$A' limit 1" | sed 's/true/t/')"
chk "record has a timestamp so devices pull it" t "$($P -t -A -c "select (u > 1000000000000)::text from public.records where coll='applicants' and data->>'linkTok'='$A' limit 1" | sed 's/true/t/')"
has "same phone, same job is refused" "already applied" "$(sub $A "{\"name\":\"Ada Again\",\"phone\":\"0803\",\"files\":[{\"path\":\"$A/x1/cv.pdf\",\"name\":\"cv.pdf\"}]}")"
up recruit "$A/x3/cv.pdf" >/dev/null
has "second person accepted" "ok\": true" "$(sub $A "{\"name\":\"Bola Ade\",\"phone\":\"0805\",\"files\":[{\"path\":\"$A/x3/cv.pdf\",\"name\":\"cv.pdf\"}]}")"
chk "link with max 2 is closed after two" "" "$(an "select public.recruit_info('$A')")"
# rate limit on an unlimited link
$P -c "insert into public.records(coll,id,data,u) select 'applicants','RL'||g, jsonb_build_object('id','RL'||g,'job','J1','status','new','linkTok','$RL','t',(extract(epoch from clock_timestamp())*1000)::bigint),1 from generate_series(1,40) g" >/dev/null
up recruit "$RL/x1/cv.pdf" >/dev/null
has "40 applications in an hour from one link: slow down" "Too many" "$(sub $RL "{\"name\":\"Late Comer\",\"phone\":\"0999\",\"files\":[{\"path\":\"$RL/x1/cv.pdf\",\"name\":\"cv.pdf\"}]}")"
# onboarding
for f in 1 2; do up recruit "$O/d$f/doc$f.pdf" >/dev/null; done
has "missing a listed document is refused" "every document" "$(sub $O "{\"name\":\"Hannah Offer\",\"phone\":\"0801\",\"address\":\"1 Road\",\"nokName\":\"Kin\",\"nokPhone\":\"0802\",\"files\":[{\"path\":\"$O/d1/doc1.pdf\",\"label\":\"ID card\"}]}")"
has "missing address or kin is refused" "address and next of kin" "$(sub $O "{\"name\":\"Hannah Offer\",\"phone\":\"0801\",\"files\":[{\"path\":\"$O/d1/doc1.pdf\",\"label\":\"ID card\"},{\"path\":\"$O/d2/doc2.pdf\",\"label\":\"Passport photo\"}]}")"
has "complete final documents accepted" "ok\": true" "$(sub $O "{\"name\":\"Hannah Offer\",\"phone\":\"0801\",\"address\":\"1 Road\",\"nokName\":\"Kin\",\"nokPhone\":\"0802\",\"bank\":\"GTB\",\"acct\":\"0123\",\"dob\":\"1995-02-03\",\"files\":[{\"path\":\"$O/d1/doc1.pdf\",\"label\":\"ID card\",\"name\":\"id.pdf\"},{\"path\":\"$O/d2/doc2.pdf\",\"label\":\"Passport photo\",\"name\":\"me.pdf\"}]}")"
chk "applicant moved to onboarding, flagged done, data kept" "onboarding|true|Hannah Offer|1 Road|2|1" "$($P -t -A -c "select (data->>'status')||'|'||(data->>'onboardDone')||'|'||(data->>'name')||'|'||(data->'onboard'->>'address')||'|'||jsonb_array_length(data->'onboard'->'files')||'|'||jsonb_array_length(data->'hist') from public.records where id='AP1'")"
chk "record timestamp moved forward so devices re-pull it" t "$($P -t -A -c "select (u > 5 and (data->>'u')::bigint > 5)::text from public.records where id='AP1'" | sed 's/true/t/')"
chk "final-documents link is one use" "" "$(an "select public.recruit_info('$O')")"
# anon cannot reach the data directly
r=$(an "select count(*) from public.records"); has "anon cannot read records" "permission denied" "$r"
r=$(an "select public.recruit_tok_ok('$A')"); has "tok check callable" "t" "$r"
echo "recruit checks: $pass passed, $fail failed"
[ $fail -eq 0 ]
