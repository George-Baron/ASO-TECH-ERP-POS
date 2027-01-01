# ASO-TECH ERP: server migration register

Rule being applied: every department except POS must keep its authoritative data and business rules on the server. This register records where each department stands today, from the source code (not from old documents). Last updated: audit step, before any migration change.

## Key findings (written before the migration began; items 1, 2, 3 and 7 are superseded, see the Progress section and `ASO_ENTERPRISE_SERVER_ARCHITECTURE.md`)
1. **The main app does not call the Render server at all** (zero `fetch` calls in `js/`). It talks only to Supabase through `supabase.js`.
2. **All authoritative data outside WMS and manufacturing is browser state.** 80 lists (`S.products`, `S.moves`, `S.journals`, `S.invoices`, ...) live in memory and IndexedDB, and are mirrored to one generic table `records(coll, id, data jsonb)`. Totals, tax, discounts, stock checks, approvals and journals are computed in the browser and stored as the browser sent them.
3. **Two stock engines can exist at once.** The browser posts stock moves itself; the WMS server posts through `wms_post_move` when its flags are on. The existing flag design avoids double posting, but the browser path is still the default for everything else.
4. **Two manufacturing implementations exist**: browser (`boms`, `mos`, 7 + 4 uses in `js/`) and the server `mfg_*` tables (38 tables, about 92 routes). The browser version is the old one and is kept for the old screens.
5. **Typed server tables exist only for**: WMS (`wms_*`, 31), manufacturing (`mfg_*`, 38), e-commerce (`web_*`), webhooks, API keys, AI (`ai_*`), and the new derived reporting tables (`gr_*`). Everything else is JSON in `records`.
6. **Row-level security on `records` and what it enforces was not verified** (needs the live database). Treat branch and company isolation for browser-written data as unproven until tested.
7. **Offline**: POS offline queue and sync already exist (`dirtyRows`, retry, daily verified sync, 24 h warning). Non-POS departments currently work offline too; under the new policy they will stop doing so.

## Register
Status key: S = server authoritative today, B = browser authoritative (JSON in `records`), P = partial. Size is a rough build estimate: M = about 1 week, L = 2 to 3 weeks, XL = 4 weeks or more, of focused work.

| # | Module | Today | Browser lists (`S.`) | Frontend (`js/`) | Server today | Tests today | Size | Depends on |
|---|---|---|---|---|---|---|---|---|
| 0 | Shared foundation (company scope, access control, approvals, audit, notifications, files) | B | users, settings, audit, saved, devices, companies | 01, 06, 11 | WMS has its own auth, flags, audit, idempotency. Not shared. | approvals_app, worker_mode | XL | none |
| 1 | Inventory | P | products, moves, lots, cats, adjreqs, counts, pcosts, recalls, dmgs, irules, xfers, grns | 01, 04, 07, 08, 09 | WMS owns stock posting when flags are on (`wms_post_move`); `/wms/v1/stock` | inventory, stock_engine, valuation, adjustment_rules, count_sessions, expiry_recall, stock_overview, forecast, memo_incremental | XL | 0 |
| 2 | Warehouse (WMS) | S | wtasks, putrules, waves, locations, srules (browser copies) | 04, 06 | about 106 routes, 31 tables, 13 migrations | 193 server tests, scan/command/warehouse pages | M (clean-up only) | 0 |
| 3 | Procurement | B | po, preqs, bills, grns, vprices, partners (vendors), rmas | 02, 05, 08, 10 | none | receiving_grn, supplier_claims, transfers_returns | XL | 0, 1 |
| 4 | Accounting | B | journals, accounts, periods, fxrates, bstmt, fassets, budgets, payments, analytics | 01, 03, 10 | read-only summaries in `gr_*` | accounting_reports, analytic_accounts | XL | 0 |
| 5 | Sales management | B | invoices, quotes, dos, returns, partners (customers), prules, coupons | 02, 06, 08, 09 | none | price_rules, coupons_giftcards, refund_giftcard, variants | XL | 0, 1, 4 |
| 6 | POS | B (kept) | sales, holds, csess, cashmoves, vouchers, points | 02, 11 | `/erp/v1/pos` upload gateway (built, default OFF; till refunds, loyalty points and the server catalogue now go through it; optional record lock in migration 023, not yet tried on live Supabase) | history_window, sync_safety, load | L (sync gateway only) | 0, 1, 4, 5 |
| 7 | CRM | S (built, incl. tasks, import and export) | leads, comms, points | 05 | `/erp/v1/crm` (leads, pipeline, customers, contacts) | (covered inside other tests) | M | 0 |
| 8 | Manufacturing | S (new) + B (old) | boms, mos | 05 | about 92 routes, 38 tables | mfg_page, shopfloor_page, mfg server suites | M (retire browser copy) | 0, 1 |
| 9 | Quality | S (inside mfg) + B | qcs, ncrs | 05 | `mfg_qc_plan`, `mfg_inspection`, `mfg_ncr`, `mfg_capa` | mfg suites | M | 8 |
| 10 | HR | S (built, incl. leave balances, payslips, recruitment) | employees, attend, leaves, applicants, jobs | 05, 10 | `/erp/v1/hr` (employees, attendance, leave, payroll) | helpdesk_recruitment, recruit_links | L | 0 |
| 11 | Payroll | B | payruns, ptime | 05 | none | (none dedicated) | L | 10, 4 |
| 12 | Projects | S (built) | projects, tasks, ptime, pcosts | 06 | `/erp/v1/projects` | (none dedicated) | M | 0 |
| 13 | Helpdesk | S (built) | tickets | 09 | `/erp/v1/helpdesk` | helpdesk_recruitment | M | 0 |
| 14 | E-commerce | P | web orders (browser side) | 08 | `web_*` tables, Paystack edge functions | storefront, web_orders_erp, portal_* | M | 5 |
| 15 | Logistics, fleet | S (built, new: vehicles, trips, fuel) | dos, vehicles, trips, fuel | 02 | `/erp/v1/logistics` plus WMS shipments, carriers, PODs | warehouse_plus_page | M | 2 |
| 16 | Reporting, analytics | S (built: live reports, server) | saved, analytics | 02, 06, 09 | `/report/v1` for sales, stock moves, trial balance | reports_page, bigreports_page, inventory_reports | L (move browser reports) | 1, 4, 5 |
| 17 | AI and automation | S (built: agent controls, guard, suggestions) | opsruns, srules, irules, sreps | 05 | edge function `ai-agent`, WMS agents | (covered in WMS suites) | M | 0 |
| 18 | Administration and settings | S (built: users, access, branches, numbering, settings, cut-over, messages) | settings, users, branches, seq | 01, 11 | `profiles` table, Supabase auth | backup_check | L | 0 |

## Progress
- Module 0 (foundation): slices 1 to 4 done (MFA and session list still open) (gateway, API client, audit log, numbering, security probe, approval engine, in-app notifications, Inbox page). MFA, session list, documents and company scope on old records remain. See `FOUNDATION_STATUS.md`.
- All other modules: not started.

## Per module record (to be completed as each module is migrated)
For each module the migration will add: existing business logic summary, preserved features, features to refactor, features to create, acceptance criteria, status, and risks. They are listed here once the order is agreed so the register does not claim work that has not been analysed.

## Proposed order
1. **Foundation (module 0)**: company and branch scope, server-side roles and permissions, audit log, approvals, notifications. Everything else depends on it.
2. **Inventory (1)**: one authoritative movement ledger on the server; the browser stops posting stock. Reuses WMS `wms_post_move`.
3. **Procurement (3)**, then **Accounting (4)**, then **Sales (5)**: these three have the money rules, so each needs typed tables, server-calculated totals and tests against the ledger.
4. **POS sync gateway (6)**: idempotent upload, conflict handling, review queue. POS keeps its browser queue.
5. Remaining departments (CRM, HR, payroll, projects, helpdesk, logistics, quality, e-commerce), then reporting and AI, then administration last (it touches every screen).
6. Retire the browser copies of manufacturing and WMS lists once nothing reads them.

## Risks to decide before starting
- **Offline for non-POS departments ends.** Purchasing, accounting and warehouse screens will need a connection. Say so to the buyer.
- **Existing data**: records already in `records` must be imported into typed tables without loss (migrations must not destroy data, so `records` stays as read-only history).
- **Scale of work**: this is several months of effort. The register sizes above are rough and will be refined module by module.
- **Row-level security** on current tables must be reviewed against the live database before relying on it.
- Module 1 (Inventory): slice 1 built (availability, reservations, approval-gated adjustments, valuation, history, reconcile on the existing single ledger; migration 019). Browser cutover, product master, conversions, batch/expiry, counts and import still to do.
- Module 1 (Inventory): slice 2 built (product master with price history, lots and expiry, FEFO, conversions, reorder, data quality; migration 020). Remaining: screen cutover so the browser stops posting stock, final reconciliation with Accounting.
- Module 3 (Procurement): slice 1-2 built (orders, approval, vendor prices, requests, bills with 3-way match and journal posting). Remaining: supplier credit notes and returns, claims, imports, vendor emails, screen cutover.
- Module 3 (Procurement): slice 3 built (returns to vendor with stock, journal and refund). Remaining: claims, order import/export, vendor emails and PDFs, retiring the browser's own purchasing writes.
- Module 4 (Accounting): slice 1 built (chart, journals, reversals, periods, payments, trial balance, statements). Remaining: bank reconciliation, FX, fixed assets, budgets, analytic accounts, tax, year-end, P&L and balance sheet on the server, old-journal history import, screen cutover.
- Module 4 (Accounting): slice 2 built (P&L, balance sheet, year-end, budgets, fixed assets, bank reconciliation). Remaining: FX, analytic accounts, tax returns, old-journal history import, screen cutover.
- Module 5 (Sales): slices 1-2 built (quotations, delivery orders, delivery with invoice and journals, price rules, statements, report, customer returns and credit notes, coupons and gift cards, recurring invoices, online-store orders, printable quotations). Remaining: till refunds (with the POS gateway), email of quotations (needs a provider), old-screen cutover.

- Accounting leftovers built (local tests only): foreign currency, analytic accounts on the server, tax and withholding return, old-journal import. Not covered: automatic revaluation of foreign balances, statutory tax-form layouts, withholding on supplier payments.
- Procurement leftovers built (local tests only): vendor claims, vendor price import, CSV export, email and print of purchase orders. Not covered: PDF attachments (print view only), supplier portal replies.
- Sales leftover built: email and print of quotations.
- Warehouse and Manufacturing leftovers built (local tests only): routing editor, planning lines, quality plan form, subcontracting. Not yet built: scan flows for warehouse tasks on phones.

### Update: Procurement and Products (requisition to RFQ to award)
Requisitions, RFQs, quotations, comparison and award now run on the server (`erp/rfq.js`); product master and barcode tools in `erp/products2.js`. Receiving, quality, bills and 3-way match were already server-side and are unchanged. Local test database only.
