# WMS rollback and runbook

## Switch a module off (fastest, no data loss)
Each module has a flag. Turning a flag off hands that job back to the main app at once, because the old screens were never removed.
- As administrator: `POST /wms/v1/flags/<module>` with `{ "enabled": false }`, the flags that enforce something are `locations`, `picking`, `packing` and `ledger` (`inbound`, `mobile` and `counting` exist but nothing is attached to them yet).
- Or in the SQL editor: `update wms_flag set enabled = false where module = 'picking';`
- Stock, orders and journals made through the server stay exactly as they are. They are ordinary records in the same ledger.
- Switch off `ledger` first if people are blocked from daily work (it is the one that blocks the most); the others can follow.

## Take the server away
Stop or pause the Render service. The main app keeps working on its own (POS, sales, purchasing, deliveries). Phones and `command.html` stop. Turn the flags off first, otherwise the browser is still blocked from the jobs the server owns.

## Remove WMS from the database (last resort)
1. Switch all flags off.
2. Back up (see `docs/BACKUP_AND_RESTORE.md`).
3. Run the down files in reverse: `supabase_wms_009_command_down.sql`, `008`, `007`, `006`, `005`, `004`, `003`, `002`, `001`.
4. This removes only WMS tables, functions and triggers. Products, orders, stock moves and journals are not touched. The test `render-server/test/wms_migrations.sh` proves this on every release: it rolls everything back, checks the main data is identical, and rebuilds.
5. What is lost: counts, count lines, returns log, replenishment rules and tasks, assistant findings, audit of the WMS, shipment and package records, the idempotency memory. Export them first if you need them.

## Problems and what to do
| Sign | Likely cause | Do this |
|---|---|---|
| `ops/status` says request stuck | The server was stopped mid-request | Nothing is half done (every action is one transaction). Delete the stuck row: `delete from wms_idempotency where result is null and created_at < now() - interval '5 minutes';` then retry |
| `ops/status` says ledger difference | Someone edited the ledger directly in SQL, or a bug | Do not adjust blindly. Run a count of the bins named in `stock/reconcile`, post it with a reason |
| Phone says "No connection" | Render asleep or offline | Scans are kept on the phone and sent later. Wake the server. Check `/wms/v1/health` |
| Phone says "Sign in again" | Session expired | Sign in again; queued scans are kept |
| A picker is told stock is short | Real shortage, or stock held by another order or replenishment | Look at `command.html` findings; cancel the replenishment task or release the other order if wrong |
| Findings do not update | The cron call is not scheduled | Press "Check now", then schedule `POST /jobs/wms-agents` |
| Wrong stock count was posted | Human error | Post a new count with a reason. Adjustments are never deleted, they are corrected |

## What is recorded
Every server action writes a row to `wms_audit` (who, role, branch, what, when). Assistants appear as `agent:<name>`. Posted moves, journals and audit rows cannot be edited or deleted from the browser.
