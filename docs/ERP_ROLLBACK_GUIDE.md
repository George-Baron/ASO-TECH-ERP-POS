# Rollback guide

## App files

Keep the previous `index.html` and `sw.js`. To roll back, upload the old files over the new ones in GitHub and close and reopen the site while online. The service worker is network-first, so users receive the old version on next load.

New collections (`tasks`, `opsruns`, `preqs`, `quotes`, `xfers`) are ignored by older versions of the app. Rolling back the files loses no data.

## Database

`supabase_batch3.sql` is additive and can be run again. To undo it, in the SQL Editor:

    drop trigger if exists records_no_delete on public.records;
    drop function if exists public.admin_set_password(uuid, text);

Review the policy names in the file before dropping any policy, and keep a Supabase backup first (Project, Database, Backups). Restoring the original `supabase_setup.sql` policies returns the original rules.

## Data

Before any upgrade: Settings, Backup, download. A restore needs the word RESTORE typed and downloads the current data first.
