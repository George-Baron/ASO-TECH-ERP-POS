# Manufacturing Phase 5: dashboard, alerts, reports, multi-factory view, API index

Migration: `supabase_mfg_005_intelligence.sql` (rollback: `supabase_mfg_005_intelligence_down.sql`). Run it after 001 to 004.
It creates **no tables**. It adds eight indexes and read-only functions, so rolling it back never touches data.
Server: `/mfg/v1/dashboard`, `/alerts`, `/reports`, `/reports/:name?from=&to=`, `/consolidated`, `/api`.
Screen: the **Dashboard & reports** tab in `mfg.html` (now the first tab).

## Dashboard
Open and late orders, work in process value, orders finished in 30 days, on-time %, yield, first-pass quality, OEE estimate (overall and per work centre), scrap value, downtime minutes, cost variance, open non-conformances, pending inspections, overdue actions and maintenance, open incidents. All figures are computed in the database from posted records for the user's branch.

## Alerts (rule-based)
Late order, waiting for release, material shortage, cost overrun, stalled order, inspection waiting, open non-conformance, overdue corrective action, overdue maintenance, long stoppage, major incident. Each alert names the record, says why and suggests a next step. **Alerts only read. They never approve, change a bill of materials, post money, release quarantined stock or override quality.**

## Reports
35 fixed reports, grouped. The SQL for each is chosen from a fixed list on the server, never built from user text. Dates are validated and a range is limited to 3,660 days. The screen shows the first 500 rows and the CSV download has all rows. CSV cells starting with `= + - @` are prefixed with `'` so spreadsheets cannot run them as formulas.

## All factories
`/consolidated` (administrators and auditors only) shows one row per branch. Other roles get 403 and the screen quietly hides the table. Every other call is limited to the user's own branch (tested with a second branch).

## API index
`/mfg/v1/api` lists every route in plain language.

## Tests
`test/mfg_intelligence.test.mjs` (7 tests): exact dashboard figures on a real 1,000-unit order, alerts without side effects, all 35 reports with exact figures, injection and bad dates refused, branch isolation, 401/403, oversized body refused, no function open to browsers, and speed with 400 extra orders and over 30,000 movements (dashboard 18 ms, alerts 5 ms, heaviest report under 0.5 s). Browser test covers the dashboard, escaping of server text, CSV neutralising and role differences.

## Honest limits
- Alerts are rules, not machine learning, and are labelled that way.
- OEE is an estimate from reported times and counts, not machine-sensed data. No machine data is simulated.
- Factories are branches. Plants exist as master data but are not separate tenants.
- Not built: standalone/offline mode, webhooks and API keys, supplier quality, statistical process control, calibration, other costing methods (standard cost only).
