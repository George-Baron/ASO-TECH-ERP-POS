-- Rollback of manufacturing migration 001.  Removes every mfg_ table and function.  The old boms/mos records and all WMS data are untouched.
-- WARNING: drops engineering history (BOM and routing versions, changes, audit).  Export first if you need it.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'mfg\_%' loop
    execute 'drop function if exists ' || f.sig || ' cascade'; end loop; end $$;
drop table if exists public.mfg_op, public.mfg_routing_ver, public.mfg_routing, public.mfg_bom_out, public.mfg_bom_line, public.mfg_bom_ver, public.mfg_bom,
  public.mfg_change, public.mfg_product, public.mfg_machine, public.mfg_workcentre, public.mfg_plant, public.mfg_audit, public.mfg_schema_version cascade;
