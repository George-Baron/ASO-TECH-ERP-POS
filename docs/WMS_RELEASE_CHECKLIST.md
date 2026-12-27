# WMS release checklist

Do these in order. Nothing is switched on until every step above it is done. "You" means the business owner or the person they trust with Supabase and Render. Steps marked (local) can be run by a developer on a laptop; steps marked (live) can only be done against the real project.

## A. Before touching the live project
1. (local) Run `bash scripts/wms_release_gate.sh`. Every line must say PASS. The result is saved in `docs/WMS_LAST_GATE_RUN.txt`.
2. (live) Make a backup: Supabase dashboard, Database, Backups. Download one, and also export the `records` table to CSV. See `docs/BACKUP_AND_RESTORE.md`.
3. (live) Do the restore drill once on a scratch Supabase project (restore the backup there and sign in). Never skip this before the first real go-live.
4. (live) Create the administrator account first, then share the app link.

## B. Install (all additive, nothing is switched on)
5. (live) Supabase SQL editor: run the existing files 01 to 10 in order if they are not already in, then `supabase_wms_001_foundation.sql` to `supabase_wms_009_command.sql` in order. Each file must end with no red error. Running a file twice is harmless.
6. (live) Render: set `SUPABASE_URL`, `SUPABASE_ANON_KEY` (the public anon key only), `DATABASE_URL`, `CRON_SECRET`, and `WMS_ALLOWED_ORIGIN` (your app address). Never put the service_role key or the Paystack secret anywhere except Supabase/Render secrets. Use a paid always-on plan for live use.
7. (live) Put the Render address in `config.js` as `wms: 'https://your-server.onrender.com'`, upload `scan.html`, `command.html`, `config.js`.
8. (live) Open `<server>/wms/v1/health`: it must answer with the schema version 9.
9. (live) Sign in as administrator on `command.html`. The numbers load and all seven assistants say "Observe only".

## C. Prove it on the real data, flags still OFF
10. (live) On a phone, sign in on `scan.html`. Look up a product and a bin you know. The quantities must match the main app.
11. (live) As administrator call `GET /wms/v1/stock/reconcile`. It must say `ok: true`.
12. (live) Run `docs/REAL_SYSTEM_TEST_CHECKLIST.md` A to M on the real project.

## D. Switch modules on, one at a time, in this order
For each module: switch it on for one branch, do real work for at least a day, check `GET /wms/v1/ops/status` (healthy, no stuck requests, ledger ok), compare stock to the main app, and only then continue. If anything is wrong, switch the module off again (below).

| Order | Switch | What changes | Check before the next one |
|---|---|---|---|
| 1 | `locations` flag | Bins can only be created, edited and retired through the server | Locations list matches; capacity and blocked rules work |
| 2 | (no switch) inbound, mobile, counting | The server's receiving, put-away, scanning, counting, returns and quality are additions that sit beside the main app's own screens. They have flags in the table, but nothing is attached to them yet, so they are not enforced. Use them on the phones first, in parallel | A real delivery received on the phone; GRN and journal appear in the app; a small cycle count posted with a reason |
| 3 | `picking` flag | The browser can no longer mark orders picked | One order picked end to end; shortages are reported |
| 4 | `packing` flag | The browser can no longer mark orders loaded | Package labelled; dispatch moves stock to the dispatch bay |
| 5 | `ledger` flag | The browser can no longer post receipt, transfer, adjust, pick, load, return or vendor-return moves. This is what makes receiving, put-away, counting and returns server-only. Till sales and final delivery stay in the main app | Till sales still work; nobody is blocked from daily work; reconcile ok |

The assistants stay on "Observe only" for the first week. Then move individual ones to "Suggest". Only replenishment and cross-dock may be set to "Automatic", and only after a week of correct suggestions.

## E. Go / no-go
- GO only if: gate PASS, backup and restore drill done, reconcile ok, ops status healthy, the person running the warehouse has done one full day on the phones.
- NO-GO if: reconcile shows differences you cannot explain, any request stays "stuck", or stock on the phone and in the main app disagree.

## F. After go-live
- Daily: look at `command.html`, the urgent findings and `ops/status`.
- Weekly: run a cycle count on the bins the counting assistant suggests.
- Schedule `POST /jobs/wms-agents` (header `x-cron-secret`) every 30 minutes from any cron service.
- After any change: run the gate again before uploading.
