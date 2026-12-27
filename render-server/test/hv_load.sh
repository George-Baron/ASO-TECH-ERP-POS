#!/bin/bash
# High-volume load test: 1,000,000 sales (10 shops x 100,000, one day) plus 30 days of history through records -> typed tables -> summary -> reports.
# Writes timings to /tmp/hv_results.txt. Not part of the release gate (takes ~15 minutes). Needs Postgres on 5444.
cd "$(dirname "$0")/.."; export DBN=asor_hv; OUT=/tmp/hv_results.txt; : > $OUT
bash test/wms_setup_db.sh >/dev/null 2>&1 || { echo "build failed"; exit 1; }
P="psql -h /tmp -p 5444 -U pgt -q -X -t -A -d $DBN"
T(){ local s=$(date +%s.%N); eval "$2" >/tmp/hv_last.txt 2>&1; local e=$(date +%s.%N); printf '%-58s %8.2f s\n' "$1" "$(echo "$e - $s" | bc)" | tee -a $OUT; }
echo "Rows: 1,000,000 sales, 1,000,000 stock movements, 1,000,000 journals (2 lines each), 10 shops, 30 days (about 33,000 sales per shop per day over 30 days)" | tee -a $OUT
T "generate 1,000,000 sales"       "$P -c \"insert into records(coll,id,branch_id,data,u) select 'sales','S'||g,'B'||(g%10), jsonb_build_object('date',to_char(current_date-(g%30),'YYYY-MM-DD'),'branchId','B'||(g%10),'total',(g%90)+10,'lines',jsonb_build_array(1,2),'t',g),1 from generate_series(1,1000000) g\""
T "generate 1,000,000 stock movements" "$P -c \"insert into records(coll,id,branch_id,data,u) select 'moves','M'||g,'B'||(g%10), jsonb_build_object('date',to_char(current_date-(g%30),'YYYY-MM-DD'),'branchId','B'||(g%10),'p','P'||(g%5000),'loc','L1','q',-((g%3)+1),'type','sale','cost',10,'t',g),1 from generate_series(1,1000000) g\""
T "generate 1,000,000 journals"    "$P -c \"insert into records(coll,id,branch_id,data,u) select 'journals','J'||g,'B'||(g%10), jsonb_build_object('date',to_char(current_date-(g%30),'YYYY-MM-DD'),'branchId','B'||(g%10),'lines',jsonb_build_array(jsonb_build_object('acc','1100','dr',(g%90)+10,'cr',0),jsonb_build_object('acc','4000','dr',0,'cr',(g%90)+10))),1 from generate_series(1,1000000) g\""
$P -c "analyze records" >/dev/null
s=$(date +%s.%N); n=1; while [ "$n" -gt 0 ]; do n=$($P -c "select gr_backfill(50000)"); done; e=$(date +%s.%N); printf '%-58s %8.2f s\n' "backfill 3,000,000 records into typed tables" "$(echo "$e - $s" | bc)" | tee -a $OUT
$P -c "analyze gr_moves; analyze gr_sales; analyze gr_journal_lines" >/dev/null
T "enable feed + catch up"         "$P -c 'select gr_enable()'"
T "build the whole summary (gr_refresh_all)" "$P -c 'select gr_refresh_all()'"
echo "--- reports (each run 3 times, best shown)" | tee -a $OUT
R(){ best=999; for i in 1 2 3; do s=$(date +%s.%N); $P -c "$2" >/tmp/hv_last.txt 2>&1; e=$(date +%s.%N); d=$(echo "$e - $s" | bc); best=$(echo "if ($d < $best) $d else $best" | bc); done; printf '%-58s %8.3f s\n' "$1" "$best" | tee -a $OUT; }
R "sales by day, 30 days, all shops (from summary)"   "select day, sum(cnt), sum(a) from gr_report_daily(current_date-29,current_date,null) where kind='sales' group by 1 order by 1"
R "sales by day, one shop"                              "select day, sum(cnt), sum(a) from gr_report_daily(current_date-29,current_date,'B3') where kind='sales' group by 1 order by 1"
R "trial balance, 30 days"                              "select key, sum(a), sum(b) from gr_report_daily(current_date-29,current_date,null) where kind='gl' group by 1"
R "SAME sales-by-day straight from records (old way)"   "select data->>'date', count(*), sum((data->>'total')::numeric) from records where coll='sales' group by 1 order by 1"
R "top 20 products, 30 days (typed tables, 1M moves)"   "select product, -sum(qty) from gr_moves where day between current_date-29 and current_date and type='sale' group by 1 order by sum(qty) limit 20"
R "one product's history, 30 days"                      "select day,qty,ref from gr_moves where product='P42' and day between current_date-29 and current_date order by day, at_ms limit 1000"
echo "--- correctness" | tee -a $OUT
a=$($P -c "select count(*)||'|'||sum((data->>'total')::numeric) from records where coll='sales'"); b=$($P -c "select sum(cnt)||'|'||sum(a) from gr_report_daily(current_date-40,current_date,null) where kind='sales'")
[ "$a" = "$b" ] && echo "PASS report equals raw records for sales (count|total = $a)" | tee -a $OUT || echo "FAIL sales differ: records $a report $b" | tee -a $OUT
a=$($P -c "select sum((l->>'dr')::numeric) from records, jsonb_array_elements(data->'lines') l where coll='journals'"); b=$($P -c "select sum(a) from gr_report_daily(current_date-40,current_date,null) where kind='gl'")
[ "$a" = "$b" ] && echo "PASS report equals raw records for the ledger (debits = $a)" | tee -a $OUT || echo "FAIL ledger differs $a vs $b" | tee -a $OUT
echo "--- live writes with the feed on" | tee -a $OUT
T "insert 20,000 sales (feed ON)"  "$P -c \"insert into records(coll,id,branch_id,data,u) select 'sales','LV'||g,'B1', jsonb_build_object('date',to_char(current_date,'YYYY-MM-DD'),'branchId','B1','total',50,'lines',jsonb_build_array(1),'t',g),1 from generate_series(1,20000) g\""
$P -c "select gr_disable()" >/dev/null
T "insert 20,000 sales (feed OFF)" "$P -c \"insert into records(coll,id,branch_id,data,u) select 'sales','LW'||g,'B1', jsonb_build_object('date',to_char(current_date,'YYYY-MM-DD'),'branchId','B1','total',50,'lines',jsonb_build_array(1),'t',g),1 from generate_series(1,20000) g\""
$P -c "select gr_enable()" >/dev/null
echo "--- maintenance" | tee -a $OUT
T "nightly job"                    "$P -c 'select gr_nightly()'"
T "archive the oldest month with data" "$P -c \"select gr_archive_month((select date_trunc('month', min(day)) from gr_sales)::date)\""
echo "--- sizes" | tee -a $OUT
$P -c "select 'records '||pg_size_pretty(pg_total_relation_size('records'))||'; typed '||(gr_health()->>'typed_size')||'; summary rows '||(gr_health()->>'summary_rows')" | tee -a $OUT
echo done | tee -a $OUT
