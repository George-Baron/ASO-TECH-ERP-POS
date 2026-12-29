#!/bin/bash
# Builds a fresh local Postgres database "${DBN:-asor_wms}" with the project's SQL files (needs Postgres on port 5444, user pgt).
set -e
P="psql -h /tmp -p 5444 -U pgt -v ON_ERROR_STOP=1 -q -X"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
$P postgres -c "drop database if exists ${DBN:-asor_wms}" -c "create database ${DBN:-asor_wms}" -c "alter database ${DBN:-asor_wms} set timezone = 'UTC'"
P="$P -d ${DBN:-asor_wms}"
$P <<'SQL'
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth; create schema extensions; create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key, encrypted_password text, updated_at timestamptz);
create table auth.sessions(id serial, user_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
$P -f "$ROOT/supabase_setup.sql"; $P -f "$ROOT/supabase_batch3.sql"; $P -f "$ROOT/supabase_phase3.sql"; $P -f "$ROOT/supabase_roles.sql"
$P -f "$ROOT/supabase_wms_001_foundation.sql"
$P -f "$ROOT/supabase_wms_002_locations.sql"; $P -f "$ROOT/supabase_wms_003_inbound.sql"
$P -f "$ROOT/supabase_wms_004_mobile.sql"
$P -f "$ROOT/supabase_wms_005_picking.sql"
$P -f "$ROOT/supabase_wms_006_packing.sql"
$P -f "$ROOT/supabase_wms_007_replenish.sql"
$P -f "$ROOT/supabase_wms_008_counting.sql"
$P -f "$ROOT/supabase_wms_009_command.sql"
$P -f "$ROOT/supabase_wms_010_gaps.sql"; $P -f "$ROOT/supabase_wms_011_branch_types.sql"; $P -f "$ROOT/supabase_wms_012_indexes.sql"; $P -f "$ROOT/supabase_wms_013_growth.sql"; $P -f "$ROOT/supabase_wms_014_foundation.sql"; $P -f "$ROOT/supabase_wms_015_approvals.sql"; $P -f "$ROOT/supabase_wms_016_identity.sql"; $P -f "$ROOT/supabase_wms_017_documents.sql"; $P -f "$ROOT/supabase_wms_018_company_scope.sql"; $P -f "$ROOT/supabase_wms_019_inventory.sql"; $P -f "$ROOT/supabase_wms_020_products.sql"; $P -f "$ROOT/supabase_wms_021_admin.sql"; $P -f "$ROOT/supabase_wms_022_cutover_lock.sql"; $P -f "$ROOT/supabase_wms_023_pos_lock.sql"
