-- Rolls back WMS migration 003. Goods received notes, journals, stock moves and purchase-order updates already written stay (they are real records).
drop function if exists public.wms_putaway(text,text,text,text,text,text,numeric,text,text);
drop function if exists public.wms_putaway_suggest(text,text,numeric);
drop function if exists public.wms_has_room(text,numeric);
drop function if exists public.wms_receive(text,text,text,text,text,text,text,jsonb,jsonb);
drop function if exists public.wms_asn_status(text,text,text,text,text);
drop function if exists public.wms_asn_schedule(text,text,text,text,text,timestamptz,timestamptz);
drop function if exists public.wms_asn_json(text);
drop function if exists public.wms_asn_create(text,text,text,text,text,date,text,text,jsonb);
drop function if exists public.wms_dock_save(text,text,text,text,text,boolean);
drop function if exists public.wms_branch_code(text);
drop function if exists public.wms_next(text);
drop table if exists public.wms_asn_line, public.wms_asn, public.wms_dock, public.wms_seq;
delete from public.wms_schema_version where version = 3;
