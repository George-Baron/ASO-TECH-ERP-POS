-- Rolls back WMS migration 008. Adjustments, returns and transfers already posted stay in the ledger; counts, count lines and return records are dropped.
drop function if exists public.wms_quality_decide(text,text,text,text,text,text,numeric,text,text,text);
drop function if exists public.wms_quality_hold(text,text,text,text,text,text,text,numeric,text);
drop function if exists public.wms_return_receive(text,text,text,text,text,text,text,numeric,text,text);
drop function if exists public.wms_count_cancel(text,text,text,text);
drop function if exists public.wms_count_post(text,text,text,text,text,text);
drop function if exists public.wms_count_recount(text,text,text,text,text[]);
drop function if exists public.wms_count_close(text,text,text,text);
drop function if exists public.wms_count_submit(text,text,text,text,text,text,text,text,numeric);
drop function if exists public.wms_count_create(text,text,text,text,text[],boolean);
drop function if exists public.wms_count_json(text,boolean);
drop function if exists public.wms_sys_loc(text,text);
drop table if exists public.wms_return, public.wms_count_line, public.wms_count;
delete from public.wms_schema_version where version = 8;
