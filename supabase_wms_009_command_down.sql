-- (wms_quality_hold keeps the corrected definition; it is also in 008.)
-- Rolls back WMS migration 009. Findings and assistant settings are dropped; stock and tasks made by assistants stay.
drop function if exists public.wms_command(text);
drop function if exists public.wms_finding_resolve(text,text,text,text,text,text);
drop function if exists public.wms_agent_run(text,text,text,text);
drop function if exists public.wms_find(text,text,text,text,text,jsonb,jsonb);
drop function if exists public.wms_agent_level_save(text,text,text,text,text,numeric);
drop function if exists public.wms_agent_level(text,text);
drop table if exists public.wms_finding, public.wms_agent_setting;
delete from public.wms_schema_version where version = 9;
