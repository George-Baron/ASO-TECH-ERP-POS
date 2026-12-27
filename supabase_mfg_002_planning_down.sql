-- Rollback of manufacturing migration 002 (planning).  Leaves migration 001 (engineering), the WMS and all app data alone.
-- WARNING: drops plans, MRP runs, reservations and schedules.  Purchase requisitions already created in the 'preqs' list are app records and stay.
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'
     and p.proname in ('mfg_lock_mps','mfg_lock_mps_line','mfg_is_workday','mfg_workday_before','mfg_calendar_save','mfg_param_save','mfg_usable','mfg_demand_create','mfg_demand_cancel','mfg_mps_json','mfg_mps_create','mfg_mps_save','mfg_mps_step','mfg_mps_line_cancel',
       'mfg_mrp_need','mfg_mrp_run','mfg_mrp_load','mfg_mrp_line_dismiss','mfg_mrp_to_requisition','mfg_mrp_get','mfg_reserve','mfg_reserve_release','mfg_wc_ready','mfg_schedule','mfg_sched_json','mfg_sched_cancel','mfg_workdays_between','mfg_capacity','mfg_rough_cut') loop
    execute 'drop function if exists ' || f.sig || ' cascade'; end loop; end $$;
drop table if exists public.mfg_sched_day, public.mfg_sched_op, public.mfg_sched, public.mfg_reservation, public.mfg_mrp_line, public.mfg_mrp_run,
  public.mfg_mps_line, public.mfg_mps, public.mfg_demand, public.mfg_calendar_off, public.mfg_plan_param cascade;
delete from public.mfg_schema_version where version = 2;
