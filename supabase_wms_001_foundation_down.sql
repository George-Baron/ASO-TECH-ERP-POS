-- Rolls back WMS migration 001. Stock moves already written stay in the ledger (they are locked books and are correct).
drop trigger if exists records_wms_ledger on public.records;
drop function if exists public.wms_ledger_guard();
drop function if exists public.wms_post_move(text,text,text,text,text,text,numeric,text,text,numeric,text,boolean);
drop view if exists public.wms_stock_on_hand;
drop table if exists public.wms_audit, public.wms_idempotency, public.wms_flag, public.wms_schema_version;
