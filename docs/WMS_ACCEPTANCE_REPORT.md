# WMS acceptance report (Phases 1 to 10)

Date: 21 December 2026. Status: **passed on the local test environment. Not yet proven on the live Supabase project, a live Render server or a real phone.** Do not describe it as live-proven to a buyer until section 4 is done.

## 1. What was built
| Phase | Delivered |
|---|---|
| 1 Foundation | Feature flags, audit log, idempotency, one server-only function to post stock moves (no negative stock, bins only, branch rules), API skeleton with sign-in and roles |
| 2 Locations | Bin management on the server, capacity and blocked bins, retire rules |
| 3 Inbound | Delivery notices, docks, full purchase-order receiving (goods received note, average cost, lots, journal), put-away suggestions and put-away |
| 4 Mobile | Phone page `scan.html`: barcode and GS1 scanning, offline queue, batch replay |
| 5 Picking | Waves, reservations (first expiry first out), pick confirm, shortages, release |
| 6 Packing and dispatch | Packages, shipments, dispatch, proof of delivery |
| 7 Cross-dock and replenishment | Hold received goods for waiting orders; min/max rules and move tasks |
| 8 Counting, returns, quality | Blind counts with manager approval, returns by disposition, quarantine hold and decisions |
| 9 Command centre | `command.html`, live numbers, seven rule-based assistants with off / observe / suggest / auto levels |
| 10 Readiness | Concurrency, rollback and volume tests, migration round trip, ops status, release gate, checklist, runbook |

Stock stays in one ledger (the `moves` records). There is no second stock engine. `index.html` is byte-for-byte unchanged by all ten phases (checked by hash).

## 2. Evidence (run by `scripts/wms_release_gate.sh`, saved in `docs/WMS_LAST_GATE_RUN.txt`)
- 117 server tests, 0 failed (13 core API, 104 WMS). They run against a real Postgres with the project's own SQL files.
- Migration round trip: build from scratch, run every file twice, roll back 009 to 001 (all WMS tables, functions and triggers gone, main data identical), build forward again.
- Browser tests of the phone page (25 screens) and the command centre: 0 failed. Output-escaping scan: 0 issues. SQL hardening: 16 of 16. Secret scan: nothing found.
- Concurrency: 30 simultaneous removals from a bin of 10 gave exactly 10 successes and no negative stock; 10 orders racing for 25 units reserved exactly 6 (24 units); the same request sent 15 times at once was applied once; replenishment generated 6 times at once made one set of tasks.
- Atomicity: a count that fails half way posts nothing and can be retried with the same key; a replenishment into a full bin moves nothing.
- Recovery: every database connection killed mid-run, the server kept answering. (This test found a real fault, an idle connection dropping could have crashed the server. It is fixed.)
- Security: all 39 sampled routes refuse a caller without sign-in; admin-only routes refuse a sales user; a deactivated user is refused; broken JSON, huge bodies, wrong types and an injection string are refused without harm.
- Speed with 40,000 ledger rows (local machine): availability 26 ms, command centre 226 ms, reconcile 93 ms, reserve an order of 20 lines 248 ms, all seven assistants 749 ms, status 107 ms, 20 parallel lookups 279 ms.

## 3. Known limits (all also in `docs/CHANGELOG.md`)
- The flags `inbound`, `mobile` and `counting` exist but enforce nothing; enforcement of receiving, put-away, counting and returns comes from the `ledger` flag.
- Serial-number and QC-inspection receiving are refused by the server. No pallet (SSCC) handling, no carrier integration, no label printing, no signature capture.
- Scans, packing, dispatch and proof of delivery need a connection (receive, put-away, move, pick and proof of delivery can queue on the phone).
- Final delivery, invoice and its journal stay in the main app on purpose.
- Replenishment tasks and assistant findings refresh when someone presses a button or the cron call runs; the cron must be scheduled by the owner.
- Returns do not raise credit notes. The anomaly threshold is a single number per branch.
- Speed numbers are from a laptop-class local database, not Supabase's hosted tiers.
- Payroll rules, the report builder and deeper manufacturing are outside this programme.

## 4. Still to be done by the owner before this can be called production-proven
1. Run SQL 001 to 009 on the real Supabase project; check each file ends cleanly.
2. Deploy the server on Render (paid, always-on), set its secrets, put its address in `config.js`.
3. Run `docs/WMS_RELEASE_CHECKLIST.md` sections A to D with real data, including the restore drill on a scratch project.
4. Test on at least two real phones in the real warehouse, including a deliberate loss of signal.
5. Run the main app's real-system checklist A to M (`docs/REAL_SYSTEM_TEST_CHECKLIST.md`).
6. Tell us what breaks. The first week should run with the assistants on "Observe only".

## 5. Rollback
Documented in `docs/WMS_ROLLBACK_AND_RUNBOOK.md`: switch a flag off (instant, no data loss), stop the server (main app keeps working), or run the down files 009 to 001 (tested).
