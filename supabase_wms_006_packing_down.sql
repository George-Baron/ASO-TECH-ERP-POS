-- Rolls back WMS migration 006. Orders already loaded and stock already moved to DISPATCH stay as they are.
drop function if exists public.wms_pod_record(text,text,text,text,text,text);
drop function if exists public.wms_shipment_dispatch(text,text,text,text,text);
drop function if exists public.wms_shipment_remove(text,text,text,text,text);
drop function if exists public.wms_shipment_add(text,text,text,text,text);
drop function if exists public.wms_shipment_create(text,text,text,text,text,text);
drop function if exists public.wms_shipment_json(text);
drop function if exists public.wms_pack_cancel(text,text,text,text);
drop function if exists public.wms_pack_close(text,text,text,text,numeric,text);
drop function if exists public.wms_pack_remove(text,text,text,text,text,text,numeric);
drop function if exists public.wms_pack_add(text,text,text,text,text,text,text,text,numeric);
drop function if exists public.wms_pkg_json(text);
drop table if exists public.wms_pod, public.wms_shipment, public.wms_package_line, public.wms_package;
-- restore the picking-only guard by re-running supabase_wms_005_picking.sql (safe to re-run)
delete from public.wms_schema_version where version = 6;
