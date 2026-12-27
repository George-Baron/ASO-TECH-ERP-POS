-- Table permissions for signed-in users. Newer Supabase projects do not grant these automatically.
-- Safe to run more than once. Row-level security still decides which rows each role can see or change.
grant usage on schema public to anon, authenticated;
grant select, insert, update, delete on public.profiles to authenticated;
grant select, insert, update, delete on public.records to authenticated;
do $$ begin
  if to_regclass('public.api_keys') is not null then
    grant select, insert, update, delete on public.api_keys, public.webhooks, public.webhook_deliveries, public.ai_runs, public.ai_config to authenticated;
  end if;
end $$;
