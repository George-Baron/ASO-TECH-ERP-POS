-- Rollback of migration 013. Drops only gr_ objects (the derived typed tables, summaries and archive). `records` and all app data are untouched.
drop trigger if exists gr_feed_trg on public.records;
drop trigger if exists gr_feed_del on public.records;
drop function if exists public.gr_health(), public.gr_restore_month(date), public.gr_archive_month(date), public.gr_refresh_all(), public.gr_nightly(), public.gr_report_daily(date,date,text), public.gr_refresh_summary(date,date), public.gr_disable(), public.gr_enable(),
  public.gr_backfill(int), public.gr_feed(), public.gr_apply(text,text,jsonb,text,timestamptz), public.gr_ensure_partitions(), public.gr_make_partition(date), public.gr_day(text,timestamptz), public.gr_num(text);
drop table if exists public.gr_daily, public.gr_dirty, public.gr_moves, public.gr_sales, public.gr_journal_lines, public.gr_state, public.gr_log, public.gr_settings cascade;
drop schema if exists gr_archive cascade;
delete from public.wms_schema_version where version = 13;
