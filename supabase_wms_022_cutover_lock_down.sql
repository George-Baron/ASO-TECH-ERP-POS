drop policy if exists erp_cutover_lock_ins on public.records; drop policy if exists erp_cutover_lock_upd on public.records; drop policy if exists erp_cutover_lock_del on public.records;
drop function if exists public.erp_coll_locked(text); drop function if exists public.erp_coll_module(text);
delete from public.wms_schema_version where version = 22;
