# ASO-TECH testing and acceptance

## What is run
`bash scripts/wms_release_gate.sh` (about 25 to 30 minutes) must end `GATE: PASS`. The latest output is in `docs/WMS_LAST_GATE_RUN.txt`. It runs:
1. **Server suites** (`cd render-server && npm test`): more than 330 tests across foundation, approvals, identity, inventory, products, procurement, accounting, sales, POS gateway, CRM, HR, projects, helpdesk, logistics, reports, administration, cut-over lock, AI governance, warehouse, manufacturing and server reports. Each suite builds its own Postgres database.
2. **Migrations:** build, run twice, roll back 022 to 001, rebuild.
3. **Real-browser page tests** (Playwright, real gateway, real database): one per module screen — scan, command centre, warehouse tools, manufacturing, shop floor, stock, accounting, procurement, sales, POS gateway, CRM, HR, projects/helpdesk/logistics, reports, administration and My security, approvals inbox, app-to-server connection, report builder, large reports, storefront, portal.
4. **App tests** (`tests/`, 60+ files): inventory, valuation, accounting reports, returns, price rules, coupons, gift cards, helpdesk, restaurant and others.
5. **Static checks:** output-escaping scan, SQL hardening, secret scan, split integrity (script order identical in `index.html` and `sw.js`), baseline hash of `index.html` + `js/`.
6. **Row-level security probe** (18 checks, local).
7. **Load and safety:** sync-safety tests and the 1,000,000-sale load test (`HIGH_VOLUME_LOAD.md`).

Rules kept: no test was weakened to pass; a failing step is fixed or reported.

## Acceptance checklist (to be signed on the live system)
| # | Check | Evidence needed | Done by / date |
|---|---|---|---|
| 1 | Migrations 001 to 022 applied; Settings → Check database setup shows Done | screenshot | |
| 2 | Administrator created before the link is shared | screenshot of Administration → Users | |
| 3 | Live RLS probe passes (`ASO_RLS_VERIFICATION_REPORT.md`) | probe output | |
| 4 | Sign-in works on Vercel with the publishable/anon key; no key error | screenshot | |
| 5 | Render health: `/erp/v1/health` and `/wms/v1/health` return ok, schema 22 | response | |
| 6 | One purchase from order to bill to payment; trial balance balances | screenshots | |
| 7 | One sale from quotation to delivery to invoice to receipt; stock and ledger agree (Inventory reconcile, Reports ageing) | screenshots | |
| 8 | One till sale made offline then uploaded; no duplicate; exception review works | screenshots | |
| 9 | One payroll run: prepare, verify (second person), post, pay | screenshots | |
| 10 | Two users, branch isolation: branch user cannot see another branch's reports | screenshots | |
| 11 | A module switched off for a person is refused and hidden | screenshots | |
| 12 | Restore drill on a scratch project (`ASO_BACKUP_AND_DISASTER_RECOVERY.md`) | time taken, checks | |
| 13 | Real receipt printer and phone scanner tried | photos | |
| 14 | Email and SMS test messages arrive (if used) | screenshots | |
| 15 | Load: a busy-day rehearsal agreed with the buyer | numbers | |

## Claims policy
"Built" means the code exists. "Tested" means an automated test passed on a local database. "Production-validated" means a person ran it on the live system and recorded evidence above. At the time of writing **nothing is production-validated**, and no document may say otherwise until rows above are signed.
