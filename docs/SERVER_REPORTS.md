# Large reports (server-side report engine)

Page: `bigreports.html` (needs the Render server address in `config.js` as `wms`, same as the warehouse pages).
API: `POST /report/v1/run`, `GET /report/v1/catalog`, `GET /report/v1/status` on the Render server. Same sign-in as the warehouse pages.

## What it does
Reports are computed by the database, not by the browser. They read the daily summary (`gr_daily`) for finished days and the typed monthly tables for today, for days that changed late, and for detail reports. The result is exact and fast at any volume: 7 ms on the test data.

| Report | Who | Notes |
|---|---|---|
| Sales | admin, manager, accounts, sales | by day, month or branch |
| Stock movements | admin, manager, accounts, warehouse, purchasing | by day, month, branch or type |
| Trial balance | admin, manager, accounts | debits, credits, balance per account |
| Top products sold | admin, manager, accounts, sales | up to 93 days |
| Product history | admin, manager, accounts, warehouse, purchasing | one product, up to 366 days, 1,000 rows |

Rules the server enforces: a branch user only ever sees their own branch; only head office can pick a branch; no SQL comes from the browser; each report stops after 20 seconds; CSV cells that look like formulas are neutralised.

## Late-syncing shops
A shop that was offline and syncs old sales marks those days "dirty". Reports read dirty days live, so they are right straight away, and the nightly job rebuilds the summary for them.

## Nightly job
`gr_nightly()` rebuilds changed days and adds the days since the last run. The Render server runs it every 6 hours when `ENABLE_TIMERS=1`, or call `POST /jobs/reports` with the `x-cron-secret` header from any scheduler. Run `select gr_refresh_all();` once first.

## Honest limits
- Stock on hand is not a report here; the warehouse server owns stock.
- Archived months are left out of detail reports (a warning says which). Summary reports still include them.
- Tested with 12,000 rows and 11 automated checks, not with millions of rows on a real Supabase plan.
