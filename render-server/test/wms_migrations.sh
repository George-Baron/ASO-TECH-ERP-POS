#!/bin/bash
# Migration safety: (1) build from scratch, (2) run every WMS file a second time (must be harmless), (3) roll back 009 down to 001 and check only WMS objects vanish and app data stays, (4) build forward again.
set -e
cd "$(dirname "$0")/.."; ROOT="$(cd .. && pwd)"; export DBN=${DBN:-asor_migr}
P="psql -h /tmp -p 5444 -U pgt -v ON_ERROR_STOP=1 -q -X -d $DBN"; fail=0
bash test/wms_setup_db.sh; echo "PASS build from scratch"
for f in $(ls $ROOT/supabase_wms_0??_*.sql | grep -v _down); do $P -f $f >/dev/null || { echo "FAIL second run of $f"; fail=1; }; done; [ $fail = 0 ] && echo "PASS every file can be run twice"
$P -c "insert into records(coll,id,data,u,branch_id) values ('products','KEEP1','{\"name\":\"Keep me\"}',1,'B1')" -c "insert into records(coll,id,data,u,branch_id) values ('moves','KEEPM','{\"type\":\"opening\",\"p\":\"KEEP1\",\"loc\":\"X\",\"q\":5,\"cost\":1}',1,'B1')" >/dev/null 2>&1 || true
# --- manufacturing 001: apply, run twice, seed, roll back (nothing else may change), re-apply ---
M=$ROOT/supabase_mfg_001_engineering.sql; MD=$ROOT/supabase_mfg_001_engineering_down.sql; M2=$ROOT/supabase_mfg_002_planning.sql; MD2=$ROOT/supabase_mfg_002_planning_down.sql; M3=$ROOT/supabase_mfg_003_execution.sql; MD3=$ROOT/supabase_mfg_003_execution_down.sql; M4=$ROOT/supabase_mfg_004_quality.sql; MD4=$ROOT/supabase_mfg_004_quality_down.sql; M5=$ROOT/supabase_mfg_005_intelligence.sql; MD5=$ROOT/supabase_mfg_005_intelligence_down.sql
$P -f $M >/dev/null && $P -f $M >/dev/null && $P -f $M2 >/dev/null && $P -f $M2 >/dev/null && $P -f $M3 >/dev/null && $P -f $M3 >/dev/null && $P -f $M4 >/dev/null && $P -f $M4 >/dev/null && $P -f $M5 >/dev/null && $P -f $M5 >/dev/null && echo "PASS manufacturing 001 to 005 apply and can be run twice" || { echo "FAIL manufacturing 001 apply"; fail=1; }
$P -c "insert into records(coll,id,data,u,branch_id) values ('boms','KB1','{\"no\":\"BOM-1\",\"p\":\"KEEP1\",\"qty\":1,\"comps\":[]}',1,'B1')" >/dev/null 2>&1 || true
tx5=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'mfg\_%'"); fn5=$($P -tAc "select count(*) from pg_proc where proname in ('mfg_dashboard','mfg_alerts','mfg_report','mfg_oee','mfg_consolidated')"); $P -f $MD5 >/dev/null || { echo "FAIL manufacturing 005 rollback"; fail=1; }
t5=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'mfg\_%'"); f5=$($P -tAc "select count(*) from pg_proc where proname in ('mfg_dashboard','mfg_alerts','mfg_report','mfg_oee','mfg_consolidated')"); [ "$t5" = "$tx5" ] && [ "$fn5" = 5 ] && [ "$f5" = 0 ] && echo "PASS rolling back 005 touches no tables and removes its functions" || { echo "FAIL 005 rollback tables $t5/$tx5 functions $f5"; fail=1; }
$P -f $M5 >/dev/null && echo "PASS 005 re-applied" || { echo "FAIL 005 re-apply"; fail=1; }
tx4=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'mfg\_%'"); $P -f $MD4 >/dev/null || { echo "FAIL manufacturing 004 rollback"; fail=1; }
t4=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'mfg\_%'"); [ "$t4" = $((tx4-7)) ] && echo "PASS rolling back 004 removes exactly its 7 quality tables" || { echo "FAIL after 004 rollback $t4 tables (expected $((tx4-7)))"; fail=1; }
$P -tAc "select pg_get_functiondef('public.mfg_receive(text,text,text,text,numeric,text,text,text)'::regprocedure)" | grep -q mfg_qc_required && { echo "FAIL 004 rollback left the quality rule in mfg_receive"; fail=1; } || echo "PASS 004 rollback restores the earlier mfg_receive"
$P -f $M4 >/dev/null && echo "PASS 004 re-applied" || { echo "FAIL 004 re-apply"; fail=1; }
$P -f $MD4 >/dev/null
tx3=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'mfg\_%'"); mb=$($P -tAc "select count(*) from records"); $P -f $MD3 >/dev/null || { echo "FAIL manufacturing 003 rollback"; fail=1; }
t3=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'mfg\_%'"); [ "$t3" = $((tx3-6)) ] && echo "PASS rolling back 003 removes exactly its 6 execution tables" || { echo "FAIL after 003 rollback $t3 mfg tables (expected $((tx3-6)))"; fail=1; }
$P -tAc "select pg_get_functiondef('public.wms_post_move(text,text,text,text,text,text,numeric,text,text,numeric,text,boolean)'::regprocedure)" | grep -q "'mfg-use'" && { echo "FAIL 003 rollback left the widened stock-type list"; fail=1; } || echo "PASS 003 rollback restores the original wms_post_move"
$P -f $M3 >/dev/null && $P -f $MD3 >/dev/null && echo "PASS 003 can be re-applied and rolled back again" || { echo "FAIL 003 re-roll"; fail=1; }
$P -f $MD2 >/dev/null || { echo "FAIL manufacturing 002 rollback"; fail=1; }
t1=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'mfg\_%'"); [ "$t1" = 14 ] && echo "PASS rolling back 002 leaves exactly the 14 engineering tables" || { echo "FAIL after 002 rollback $t1 mfg tables (expected 14)"; fail=1; }
$P -f $MD >/dev/null || { echo "FAIL manufacturing rollback"; fail=1; }
mt=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'mfg\_%'"); mf=$($P -tAc "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'mfg\_%'")
[ "$mt" = 0 ] && [ "$mf" = 0 ] && echo "PASS manufacturing rollback removes every mfg table and function" || { echo "FAIL mfg left: $mt tables $mf functions"; fail=1; }
ma=$($P -tAc "select count(*) from records"); [ "$mb" = "$ma" ] && echo "PASS manufacturing rollback leaves app data and WMS alone ($ma rows)" || { echo "FAIL data changed by mfg rollback"; fail=1; }
$P -f $M >/dev/null && $P -f $M2 >/dev/null && $P -f $M3 >/dev/null && $P -f $M4 >/dev/null && $P -f $M5 >/dev/null && echo "PASS manufacturing re-applied after rollback" || { echo "FAIL mfg re-apply"; fail=1; }
$P -f $MD5 >/dev/null; $P -f $MD4 >/dev/null; $P -f $MD3 >/dev/null; $P -f $MD2 >/dev/null; $P -f $MD >/dev/null
before=$($P -tAc "select count(*) from records where coll in ('products','moves')")
for n in 23 22 21 20 19 18 17 16 15 14 13 12 11 10 9 8 7 6 5 4 3 2 1; do f=$(ls $ROOT/supabase_wms_0$(printf %02d $n)_*_down.sql); $P -f $f >/dev/null || { echo "FAIL rollback $f"; fail=1; }; done; [ $fail = 0 ] && echo "PASS rolled back 020 to 001"
left=$($P -tAc "select count(*) from pg_tables where schemaname='public' and tablename like 'wms\_%'"); fn=$($P -tAc "select count(*) from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'wms\_%'")
[ "$left" = 0 ] && echo "PASS no WMS tables left" || { echo "FAIL $left WMS tables left"; fail=1; }
[ "$fn" = 0 ] && echo "PASS no WMS functions left" || { echo "FAIL $fn WMS functions left: $($P -tAc "select string_agg(proname,',') from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname like 'wms\_%'")"; fail=1; }
after=$($P -tAc "select count(*) from records where coll in ('products','moves')"); [ "$before" = "$after" ] && echo "PASS app data untouched by rollback ($after rows)" || { echo "FAIL data changed $before -> $after"; fail=1; }
trg=$($P -tAc "select count(*) from pg_trigger where tgname like '%wms%' and not tgisinternal"); [ "$trg" = 0 ] && echo "PASS no WMS triggers left" || { echo "FAIL $trg WMS triggers left"; fail=1; }
for f in $(ls $ROOT/supabase_wms_0??_*.sql | grep -v _down); do $P -f $f >/dev/null || { echo "FAIL re-apply $f"; fail=1; }; done; [ $fail = 0 ] && echo "PASS built forward again after rollback"
$P -f $M >/dev/null && $P -f $M2 >/dev/null && $P -f $M3 >/dev/null && $P -f $M4 >/dev/null && $P -f $M5 >/dev/null && echo "PASS manufacturing built on top of the rebuilt WMS" || { echo "FAIL mfg on rebuilt WMS"; fail=1; }
echo "migrations: fail=$fail"; exit $fail
