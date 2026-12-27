drop table if exists public.erp_stock_adjustment, public.erp_stock_reservation cascade;
delete from public.wms_schema_version where version = 19;
