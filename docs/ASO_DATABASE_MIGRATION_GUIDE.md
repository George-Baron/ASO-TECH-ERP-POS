# ASO-TECH database migration guide (for the owner)

You upload SQL files yourself in the Supabase SQL Editor. Never use the service-role key anywhere except as a Render environment variable.

## Before you start
1. Take a backup (`ASO_BACKUP_AND_DISASTER_RECOVERY.md`). 2. Try the files on a scratch project first. 3. Never run a file whose name ends in `_down.sql` unless you mean to undo that step (it deletes what the step created).

## Order (new project)
Base: `supabase_setup.sql`, `supabase_batch3.sql`, `supabase_phase3.sql`, `supabase_roles.sql`, `supabase_grants.sql`, `supabase_ecommerce.sql`, `supabase_modules2.sql`, `supabase_recruit.sql`, `supabase_approvals.sql`, `supabase_version.sql`.
Warehouse: `supabase_wms_001_foundation.sql` … `supabase_wms_013_growth.sql`, in number order.
Manufacturing: `supabase_mfg_001_engineering.sql` … `supabase_mfg_005_intelligence.sql`.
Enterprise: `supabase_wms_014_foundation.sql` … `supabase_wms_022_cutover_lock.sql`, in number order.
Each file can be run twice safely (they use "if not exists"). After the last file the version table shows the highest number (22 for the warehouse/enterprise series, 5 for manufacturing).

## Existing project
Run only the files you have not run yet. Check the version table first (`select * from wms_schema_version order by version;` and `mfg_schema_version`).

## Migration 022 (cut-over lock) is optional
It only matters after you cut a module over in Administration. It does nothing until then. It never blocks reads or the server.

## If something fails
Stop. Copy the exact error message. Do not run `_down` files to "clean up". Every file is written so a failed run leaves the database usable; send me the message.

## What is tested
Build, run twice, roll back from 022 to 001 and rebuild all pass on a local Postgres (`render-server/test/wms_migrations.sh`, part of the release gate). They have not been run on your live project by me.
