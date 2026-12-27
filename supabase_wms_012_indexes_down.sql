-- Rollback of WMS migration 012.
drop index if exists public.records_moves_prod_idx;
delete from public.wms_schema_version where version = 12;
