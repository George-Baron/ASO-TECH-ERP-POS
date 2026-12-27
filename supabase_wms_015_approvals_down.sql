-- Rollback of migration 015. Drops only the approval and notification objects.
drop trigger if exists erp_approval_action_nochange on public.erp_approval_action;
drop function if exists public.erp_approval_action_lock();
drop table if exists public.erp_notification, public.erp_delegation, public.erp_approval_action, public.erp_approval_request, public.erp_approval_step, public.erp_approval_policy cascade;
delete from public.wms_schema_version where version = 15;
