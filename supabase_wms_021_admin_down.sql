drop table if exists public.erp_outbox, public.erp_contact, public.erp_cutover, public.erp_access_deny cascade;
delete from public.wms_schema_version where version = 21;
