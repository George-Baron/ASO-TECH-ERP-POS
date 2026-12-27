#!/bin/bash
# Builds a fresh local Postgres database "asor" with the project's SQL files (needs Postgres on port 5444, user pgt).
set -e
P="psql -h /tmp -p 5444 -U pgt -v ON_ERROR_STOP=1 -q -X"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
$P postgres -c "drop database if exists asor" -c "create database asor"
P="$P -d asor"
$P <<'SQL'
do $$ begin create role anon nologin; exception when duplicate_object then null; end $$;
do $$ begin create role authenticated nologin; exception when duplicate_object then null; end $$;
create schema auth; create schema extensions; create extension pgcrypto with schema extensions;
create table auth.users(id uuid primary key, encrypted_password text, updated_at timestamptz);
create table auth.sessions(id serial, user_id uuid);
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
grant usage on schema auth, public to anon, authenticated; grant execute on function auth.uid() to anon, authenticated;
SQL
$P -f "$ROOT/supabase_setup.sql"; $P -f "$ROOT/supabase_batch3.sql"; $P -f "$ROOT/supabase_phase3.sql"
