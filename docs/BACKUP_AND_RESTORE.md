# Backup and restore

Three layers. Use all three before a live launch.

1. **Supabase backups.** Project, Database, Backups. Paid plans keep daily copies and can restore a point in time. This restores the whole database and is the only layer that also covers user logins and uploaded recruitment files. Confirm your plan includes it.
2. **App backup file.** Settings, Download full backup. It holds every record the app has loaded as one `.json` file. Download one before every upgrade, and weekly. Keep copies away from the computer that made them.
3. **File check.** Settings, Check a backup file compares a backup with the live data by record type and changes nothing. Do this right after downloading, to prove the file is usable. Counts ignore deleted records.

## Restore drill (do once, on a scratch project)
Never practise on the live project.
1. In Supabase create a second, empty project called for example `aso-scratch`.
2. In its SQL Editor run the setup files in this order: `supabase_setup.sql`, `supabase_batch3.sql`, `supabase_phase3.sql`, `supabase_roles.sql`, `supabase_grants.sql`, `supabase_ecommerce.sql`, `supabase_modules2.sql`, `supabase_recruit.sql`, `supabase_version.sql` (and `supabase_approvals.sql` if you use it).
3. Copy `config.js` to a temporary folder, put the scratch project's address and public (anon) key in it, and open that copy of the app. Never use the service key.
4. Create the administrator, then Settings, Check database setup: everything must show Done.
5. Settings, Restore backup, choose the file from the live system, type RESTORE.
6. Settings, Check a backup file with the same file: it must say it matches.
7. Spot-check three things by hand against the live system: today's sales total, stock of one product, the trial balance. They must agree.
8. Write down the time it took. Delete the scratch project when finished.

What a restore does not bring back: user logins (recreate them or use the Supabase backup), uploaded recruitment files, and Paystack or webhook secrets.

I cannot create or open your Supabase projects, so this drill is yours to run. The database-side checks in `tests/` are run locally on a throwaway Postgres.
