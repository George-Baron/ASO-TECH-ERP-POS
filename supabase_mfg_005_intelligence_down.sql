-- Rollback of manufacturing migration 005.  Removes the read-only dashboard, report and alert functions and the extra indexes.  No data is touched.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
     and p.proname in ('mfg_workdays','mfg_oee','mfg_dashboard','mfg_alerts','mfg_consolidated','mfg_report_defs','mfg_report_list','mfg_report') loop
    execute 'drop function if exists ' || f.sig || ' cascade'; end loop; end $$;
drop index if exists public.mfg_order_branch_status_idx, public.mfg_order_tx_branch_kind_idx, public.mfg_order_tx_order_kind_idx, public.mfg_order_tx_lot_idx, public.mfg_order_op_order_idx,
  public.mfg_inspection_branch_status_idx, public.mfg_ncr_branch_status_idx, public.mfg_downtime_branch_start_idx;
delete from public.mfg_schema_version where version = 5;
