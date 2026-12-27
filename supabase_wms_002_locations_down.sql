-- Rolls back WMS migration 002. Locations already saved stay as they are. Restores the 001 posting function without blocked/capacity checks.
drop trigger if exists records_wms_locations on public.records;
drop function if exists public.wms_locations_guard();
drop function if exists public.wms_location_save(text,text,text,text,jsonb);
drop function if exists public.wms_location_retire(text,text,text,text);
delete from public.wms_schema_version where version = 2;
-- To restore the exact 001 wms_post_move, re-run supabase_wms_001_foundation.sql (it is safe to re-run).
