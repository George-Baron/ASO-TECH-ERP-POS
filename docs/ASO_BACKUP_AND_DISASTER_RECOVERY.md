# ASO-TECH backup and disaster recovery

Detailed steps: `BACKUP_AND_RESTORE.md`. This file sets the policy and the targets.

## Layers
1. **Supabase backups** (paid plans: daily, point in time). The only layer that also restores user logins and server-only tables (`erp_*`, `wms_*`, `mfg_*`).
2. **App backup file** (Settings → Download full backup): every record type held in `records` as one `.json`. Check it right away with Settings → Check a backup file. Does **not** include the typed server tables or logins.
3. **Device copies:** each till keeps unsynced data on the device until the server confirms it (`ASO_POS_OFFLINE_ARCHITECTURE.md`).
4. **Source and files:** the Git repositories hold all code and SQL; `aso-complete.zip` is a snapshot.

## Targets (set with the buyer; suggested)
| Item | Suggested | Needs |
|---|---|---|
| Recovery point (data you can lose) | 24 hours with daily backups; minutes with point-in-time recovery | Supabase paid plan |
| Recovery time (back in service) | 4 hours | the drill below, practised |
| Backup file | weekly and before every upgrade, stored off the computer | owner |

## Scenarios
- **A mistaken upload or bad migration:** stop; do not run `_down` files; restore the Supabase point-in-time backup to a scratch project; compare; decide.
- **Render down:** POS keeps selling offline and uploads later; other modules wait. Redeploy; check `/erp/v1/health`.
- **Vercel down:** redeploy or use the GitHub Pages copy; data is unaffected.
- **Supabase down:** tills keep selling offline; nothing else works until it returns.
- **Lost login for the only administrator:** create a new Supabase user and profile with role `admin` from the SQL editor (needs the Supabase owner account).
- **Wrong data entered:** use reversals and credit notes (the ledgers are append-only in practice); the audit log shows who and when.

## Restore drill (do once before go-live, then every quarter)
Follow `BACKUP_AND_RESTORE.md` on a scratch project, then also run `ASO_TESTING_AND_ACCEPTANCE.md` checks 6 and 7 against the restored copy and write down the time taken here.

| Date | Backup used | Time to restore | Checks passed | Run by |
|---|---|---|---|---|
| (not yet run) | | | | |

## Not done
I cannot create or open your Supabase projects, so no restore has been performed on live data. The migration and database tests run on a throwaway local Postgres.
