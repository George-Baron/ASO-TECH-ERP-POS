# ASO-TECH ERP: pre-migration baseline

Taken before any server-migration change. Source: the `aso-complete.zip` build, git commit `5a9aeed` (82 local commits on `fix/money-errors-and-daily-gaps`, none yet pushed).

## Test results (release gate, 19 steps, all PASS)
| Step | Result |
|---|---|
| Server suites (API, WMS, locations, inbound, mobile, picking, packing, replenish, counting, command, readiness, manufacturing, server reports) | 193 tests, 193 pass, 0 fail |
| Migrations: build, run twice, roll back 013 to 001, rebuild | pass |
| Browser page tests (scan, command, warehouse tools, manufacturing, shop floor, report builder, large reports, storefront, portal, apply) | pass |
| Browser app tests (48 files in `tests/`: inventory, valuation, accounting reports, returns, price rules, restaurant, helpdesk and others) | all pass |
| Output escaping scan, SQL hardening, secret scan, split integrity, sync safety, load and memo tests | pass |

Known failing tests: none. Known defects found by the audit are listed in the migration register under Risks; none was hidden by weakening a test.

## Build
Static site (no build step). Render server: `node --check` clean, `npm test` passes. SQL: 13 warehouse migrations, 5 manufacturing migrations, base files; all have `_down` files for 001 to 013 (WMS) and 001 to 005 (manufacturing).

## Not verifiable from this environment (needs the live deployment)
- State of the real Supabase database (which migrations are applied, real row-level-security policies on `records`).
- Render deployment, scheduled jobs actually running, secrets set.
- Paystack and webhook behaviour with real accounts, email and SMS providers (none are wired).
- Behaviour on real phones, printers and scanners, and under real load.

## Existing API routes
- `/wms/v1/*`: about 106 route handlers (stock, locations, inbound, mobile, picking, packing, replenishment, counting, command centre, gaps).
- `/mfg/v1/*`: about 92 route handlers (engineering, planning, execution, quality, intelligence).
- `/report/v1/*`: catalog, status, run (read-only).
- `/jobs/*` (cron-secret): engine, reports, webhooks; `/health`; `/api` (key-based ERP API).
- Edge functions (Supabase): `ai-agent`, `api`, `paystack-init`, `paystack-webhook`, `webhook-dispatch`.

## Existing frontend workflows
`index.html` plus 11 scripts in `js/` (511 functions, 80 browser state lists, 11 uses of localStorage and 2 of IndexedDB). Separate pages: store, portal, apply, reports, bigreports, warehouse_plus, scan, command, mfg, shopfloor.
