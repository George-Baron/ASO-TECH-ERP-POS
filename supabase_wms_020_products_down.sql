drop index if exists public.records_products_sku;
drop trigger if exists erp_phist_nochange on public.erp_price_history;
drop function if exists public.erp_phist_lock();
drop table if exists public.erp_price_history cascade;
delete from public.wms_schema_version where version = 20;
