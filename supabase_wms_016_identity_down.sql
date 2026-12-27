drop table if exists public.erp_user_lock, public.erp_login_event cascade;
delete from public.wms_schema_version where version = 16;
