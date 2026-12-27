-- WMS migration 012: speed. One index so a stock check or a stock posting does not read every movement ever made.
-- Measured on 1,000,000 movements: stock check 110 ms -> 3 ms, posting a movement 180 ms -> 4 to 10 ms.
-- Additive and safe to run twice. Building it locks writes to the records table for a moment (about a second per million rows),
-- so run it when the shop is quiet. Rollback: supabase_wms_012_indexes_down.sql.
create index if not exists records_moves_prod_idx on public.records (branch_id, (data->>'p')) where coll = 'moves';
analyze public.records;
insert into public.wms_schema_version(version, name) values (12, 'indexes') on conflict (version) do nothing;
