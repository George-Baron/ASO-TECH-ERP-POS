-- Rolls back WMS migration 005. Stock already picked stays in the ledger and orders already marked picked stay picked.
drop trigger if exists records_wms_dos on public.records;
drop function if exists public.wms_dos_guard();
drop function if exists public.wms_pick_confirm(text,text,text,text,text,text,numeric);
drop function if exists public.wms_release(text,text,text,text);
drop function if exists public.wms_wave_create(text,text,text,text,text[]);
drop function if exists public.wms_reserve(text,text,text,text,text);
drop function if exists public.wms_reserve_inner(text,text,text);
drop function if exists public.wms_free(text,text,text);
drop table if exists public.wms_reservation, public.wms_wave_do, public.wms_wave;
delete from public.wms_schema_version where version = 5;
