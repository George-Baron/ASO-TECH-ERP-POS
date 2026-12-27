-- Rollback of migration 014 (foundation slice 1). Drops only erp_ objects and profiles.company_id.
drop trigger if exists erp_audit_no_change on public.erp_audit;
drop trigger if exists erp_audit_no_truncate on public.erp_audit;
drop function if exists public.erp_next_number(text,text,text,text,text,int), public.erp_audit_lock();
drop table if exists public.erp_sequence, public.erp_idempotency, public.erp_audit, public.erp_company cascade;
alter table public.profiles drop column if exists company_id;
delete from public.wms_schema_version where version = 14;
