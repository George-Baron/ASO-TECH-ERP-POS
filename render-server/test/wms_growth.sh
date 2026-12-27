#!/bin/bash
# Migration 013 (database growth): typed monthly tables, backfill, live feed, summaries, archive, restore, security. Needs Postgres on 5444.
cd "$(dirname "$0")/.."; export DBN=${DBN:-asor_growth}
bash test/wms_setup_db.sh >/dev/null 2>&1 || { echo "FAIL build database"; exit 1; }
P="psql -h /tmp -p 5444 -U pgt -q -X -t -A -d $DBN"; fail=0
chk(){ if [ "$2" = "$3" ]; then echo "PASS $1"; else fail=$((fail+1)); echo "FAIL $1: expected [$2] got [$3]"; fi; }
$P <<'SQL' >/dev/null
insert into records(coll,id,branch_id,data,u) select 'moves','M'||g,'B1', jsonb_build_object('date',to_char(date '2026-06-01'+(g%200),'YYYY-MM-DD'),'branchId','B1','p','P'||(g%10),'loc','L1','q',(g%5)+1,'type',case when g%3=0 then 'receipt' else 'sale' end,'cost',10,'t',g),1 from generate_series(1,3000) g;
insert into records(coll,id,branch_id,data,u) select 'sales','S'||g,'B'||(1+g%2), jsonb_build_object('date',to_char(date '2026-06-01'+(g%200),'YYYY-MM-DD'),'branchId','B'||(1+g%2),'total',g%50+1,'lines',jsonb_build_array(1,2),'t',g),1 from generate_series(1,2000) g;
insert into records(coll,id,branch_id,data,u) select 'journals','J'||g,'B1', jsonb_build_object('date',to_char(date '2026-06-01'+(g%200),'YYYY-MM-DD'),'ref','R'||g,'lines',jsonb_build_array(jsonb_build_object('acc','1100','dr',g%7+1,'cr',0),jsonb_build_object('acc','4000','dr',0,'cr',g%7+1))),1 from generate_series(1,1000) g;
insert into records(coll,id,branch_id,data,u) values ('moves','BAD1','B1','{"date":"garbage","q":"abc","p":"P1","type":"sale"}',1),('moves','BAD2','B1','{"date":"2026-13-45","q":"2","p":"P1","type":"sale"}',1),('moves','ARC1','B1','{"date":"2026-05-31","arc":true,"q":99,"p":"P1","type":"sale"}',1),('products','PR1','B1','{"name":"x"}',1);
SQL
chk "feed is off by default (no typed rows before enable)" 0 "$($P -c 'select count(*) from gr_moves')"
n=1; total=0; while [ $n -gt 0 ]; do n=$($P -c "select gr_backfill(1500)"); total=$((total+n)); done
chk "backfill copies every move, sale and journal (3002 + 2000 + 1000, arc skipped)" 6002 "$($P -c 'select (select count(*) from gr_moves)+(select count(*) from gr_sales)+(select count(*) from gr_journal_lines)/2')"
chk "bad dates and numbers do not stop the backfill" 2 "$($P -c "select count(*) from gr_moves where id in ('BAD1','BAD2')")"
chk "device summary rows (arc) are not copied" 0 "$($P -c "select count(*) from gr_moves where id='ARC1'")"
chk "typed quantity equals the records total" "$($P -c "select sum((data->>'q')::numeric) from records where coll='moves' and id like 'M%' and id not like 'MX%'")" "$($P -c "select sum(qty) from gr_moves where id like 'M%'")"
chk "typed sales total equals the records total" "$($P -c "select sum((data->>'total')::numeric) from records where coll='sales'")" "$($P -c "select sum(total) from gr_sales")"
chk "journals stay balanced in the typed table" "$($P -c "select 0")" "$($P -c "select sum(dr)-sum(cr) from gr_journal_lines")"
chk "monthly partitions exist, default partitions empty" "0" "$($P -c "select count(*) from gr_moves_default")"
chk "at least 8 monthly partitions per table" t "$($P -c "select count(*) >= 24 from pg_inherits where inhparent in ('gr_moves'::regclass,'gr_sales'::regclass,'gr_journal_lines'::regclass)")"
chk "enable turns the feed on" enabled "$($P -c 'select gr_enable()')"
$P -c "insert into records(coll,id,branch_id,data,u) values ('sales','LIVE1','B1','{\"date\":\"2026-12-20\",\"total\":100,\"lines\":[1],\"t\":5}',1)" >/dev/null
chk "a new sale appears in the typed table at once" 100 "$($P -c "select total from gr_sales where id='LIVE1'")"
$P -c "update records set data = data || '{\"total\":150,\"date\":\"2026-12-21\"}' where coll='sales' and id='LIVE1'" >/dev/null
chk "editing a sale (new total, new day) leaves one row" "1|150|2026-12-21" "$($P -c "select count(*)||'|'||max(total)||'|'||max(day) from gr_sales where id='LIVE1'")"
$P -c "delete from records where coll='sales' and id='LIVE1'" >/dev/null
chk "deleting a sale removes the typed row" 0 "$($P -c "select count(*) from gr_sales where id='LIVE1'")"
$P -c "insert into records(coll,id,branch_id,data,u) values ('journals','JNEW','B1','{\"date\":\"2026-12-20\",\"lines\":[{\"acc\":\"1100\",\"dr\":5,\"cr\":0},{\"acc\":\"4000\",\"dr\":2,\"cr\":0},{\"acc\":\"2200\",\"dr\":0,\"cr\":7}]}',1)" >/dev/null
chk "a new journal is split into typed lines" 3 "$($P -c "select count(*) from gr_journal_lines where jid='JNEW'")"
chk "feed ignores other collections" 0 "$($P -c "insert into records(coll,id,branch_id,data,u) values ('products','PR2','B1','{}',1); select count(*) from gr_log where what='feed failed'")"
# summaries
chk "summary builds rows" t "$($P -c "select gr_refresh_all() > 0")"
chk "summary sales count equals typed" "$($P -c "select count(*) from gr_sales")" "$($P -c "select sum(cnt) from gr_daily where kind='sales'")"
chk "summary sales amount equals typed" "$($P -c "select sum(total) from gr_sales")" "$($P -c "select sum(a) from gr_daily where kind='sales'")"
chk "summary move value equals typed" "$($P -c "select sum(qty*cost) from gr_moves")" "$($P -c "select sum(b) from gr_daily where kind='moves'")"
chk "summary is idempotent" "$($P -c "select count(*) from gr_daily")" "$($P -c "select gr_refresh_all() >= 0; select count(*) from gr_daily" | tail -1)"
# archive
chk "recent month cannot be archived" t "$($P -c "select 1" >/dev/null; $P -c "select gr_archive_month(current_date)" 2>&1 | grep -q GR_TOO_RECENT && echo t)"
rb=$($P -c "select count(*) from records"); sb=$($P -c "select sum(a) from gr_daily where kind='sales'"); mj=$($P -c "select count(*) from gr_moves where day >= '2026-06-01' and day < '2026-07-01'")
out=$($P -c "select gr_archive_month('2026-06-15')")
chk "June archived" "2026-06: $((mj + $($P -c "select count(*) from gr_archive.gr_sales_2026_06") + $($P -c "select count(*) from gr_archive.gr_journal_lines_2026_06"))) rows moved to gr_archive" "$out"
chk "archived rows left the live tables" 0 "$($P -c "select count(*) from gr_moves where day >= '2026-06-01' and day < '2026-07-01'")"
chk "records untouched by archive" "$rb" "$($P -c "select count(*) from records")"
chk "daily summary keeps archived months" "$sb" "$($P -c "select sum(a) from gr_daily where kind='sales'")"
chk "a late edit of an archived day does not fail" 0 "$($P -c "update records set data = data || '{\"total\":7}' where coll='sales' and id='S10'; select count(*) from gr_log where what='feed failed'")"
chk "the late edit sits in the default partition" 1 "$($P -c "select count(*) from gr_sales_default where id='S10'")"
out=$($P -c "select gr_restore_month('2026-06-01')"); chk "restore brings the month back" "2026-06: 3 tables restored" "$out"
chk "late edit moved into the restored month" 0 "$($P -c "select count(*) from gr_sales_default where id='S10'")"
chk "restored rows visible again" "$mj" "$($P -c "select count(*) from gr_moves where day >= '2026-06-01' and day < '2026-07-01'")"
chk "health report" t "$($P -c "select (gr_health()->>'enabled')::boolean and (gr_health()->>'partitions')::int > 20")"
# security
chk "anon cannot run growth functions" f "$($P -c "select has_function_privilege('anon','public.gr_backfill(int)','execute') or has_function_privilege('authenticated','public.gr_archive_month(date)','execute')")"
chk "anon cannot read typed tables" t "$($P -c "begin; set local role anon; select count(*) from gr_moves; rollback;" 2>&1 | grep -q 'permission denied' && echo t)"
# scale: 100,000 moves backfilled and summarised
$P -c "insert into records(coll,id,branch_id,data,u) select 'moves','BIG'||g,'B2', jsonb_build_object('date',to_char(date '2026-11-01'+(g%30),'YYYY-MM-DD'),'branchId','B2','p','P'||(g%50),'loc','L1','q',1,'type','sale','cost',5,'t',g),1 from generate_series(1,100000) g" >/dev/null
$P -c "select gr_disable()" >/dev/null
s=$(date +%s.%N); n=1; while [ $n -gt 0 ]; do n=$($P -c "select gr_backfill(20000)"); done; e=$(date +%s.%N); echo "INFO backfill of 100,000 moves took $(printf '%.1f' $(echo "$e - $s" | bc)) s"
chk "100,000 moves all copied" 100000 "$($P -c "select count(*) from gr_moves where id like 'BIG%'")"
s=$(date +%s.%N); $P -c "select gr_refresh_summary('2026-11-01','2026-11-30')" >/dev/null; e=$(date +%s.%N); echo "INFO summary for the month took $(printf '%.2f' $(echo "$e - $s" | bc)) s"
s=$(date +%s.%N); $P -c "select sum(a) from gr_daily where kind='moves' and day between '2026-11-01' and '2026-11-30'" >/dev/null; e=$(date +%s.%N); echo "INFO report from summary took $(printf '%.3f' $(echo "$e - $s" | bc)) s"
echo "fail=$fail"; exit $fail
