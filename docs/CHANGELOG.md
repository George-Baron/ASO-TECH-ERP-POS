## Foundation: second sign-in step enforced on the server
- With `REQUIRE_MFA=1`, all four gateways refuse a person with a verified authenticator unless the token carries `aal2`. Off by default. Tested on the test database with a stand-in factors table only.


## Launcher and module navigation (Odoo-style architecture)
- New `js/13-navigation.js`: Home is an application launcher in two columns (Core business / Operations & support). Clicking a module opens its own menu page with a navy module bar, dropdown menu groups (open on click; hover only highlights), a breadcrumb and one workspace at a time. Nothing else is drawn until a destination is picked.
- One reusable architecture for every module. Menus are declared once (`MENUS`) and map to the existing screens; every server tab not named in a group is swept into "Other" so nothing becomes unreachable. Purchases, Inventory and Accounting have their inner tabs regrouped; older tools sit under "Other tools".
- Routes `#/module/item` (for example `#/po/prf-rf`); browser Back, Forward and direct addresses work. Breadcrumb parents are links.
- Global search box finds menus and modules as well as products. Administrators can arrange which column each module sits in, or hide it, under "Arrange columns" (stored in app settings). Role visibility still uses `can('v:module')`; the server still decides every action.
- Old sidebar and tab strips are not drawn in this mode. Automated suites that drive the old tab buttons run with `navigator.webdriver` set and keep the old chrome unless the address has `?nav=new`. New page test: `tests/navigation_page_test.py` (added to the release gate).
- Limits: Restaurant, Quality, Dashboard and other single-screen modules open directly (no menus); old Accounting/Sales/HR "other tools" screens keep their own internal buttons; no Purchases "Reporting" or "Configuration" menu because those pages do not exist yet.

## Reporting and AI extras
- Reports: one list of reports with a chart and CSV download, saved reports, and daily, weekly or monthly emailed schedules (through the message queue; run with the saver's own permissions).
- AI: a read-only assistant (the model sees only figures the asker may see, has no tools, 30 questions a day each) and an automation rule builder whose rules can only create tasks for people. The assistant needs an AI key on the server; not tried against the real service.

## Projects, helpdesk and logistics extras
- Projects: timeline (Gantt) view of tasks by start and due date, with late tasks in red.
- Helpdesk: email the customer from a ticket; the message goes through the queue and is noted on the ticket.
- Logistics: delivery confirmation can carry the phone location and a photo (stored as a document); stop order can be changed on a planned trip. Maps use the saved coordinates; no automatic route optimisation yet.

## CRM extras: follow-up tasks, import and export
- Follow-up tasks about a lead or a customer with due dates, overdue flag, done / move / cancel / reopen. Owner or manager only; sales staff see their own.
- Lead import (check first, saved only when asked, duplicates skipped) and CSV downloads of leads and customers.

## HR extras: leave balances, payslips, recruitment on the server
- Leave balances by year (annual and sick limits from settings, proration in the first year, carry-over cap) checked when leave is approved; an administrator can approve over the balance and it is audited.
- Payslips: print page and email through the message queue for posted or paid payrolls. Staff without an email address are skipped and listed.
- Recruitment: jobs, applicants, stages and hiring (creates the employee through the HR service, closes a filled job) now run on the server. Tested on the test database only. Print pages are HTML, not PDF attachments.

## Server migration: audit and foundation slice 1
- `docs/ASO_PRE_MIGRATION_BASELINE.md`, `docs/ASO_SERVER_MIGRATION_REGISTER.md` (audit).
- Migration 014: `erp_company`, `profiles.company_id`, append-only `erp_audit`, `erp_idempotency`, `erp_sequence` and `erp_next_number`.
- Server gateway `/erp/v1` (`render-server/erp/`): me, health, audit, numbering; request IDs, rate limit, idempotency. Tests: `render-server/test/erp.test.mjs` (9).
- App: `js/00-api.js` API client and a Server connection panel in Settings (offline cache `aso-v3`). Test: `tests/server_connection_test.py`.
- Security: `tests/rls_probe.sh` (24 probes) and `docs/SECURITY_MATRIX.md` with the known gaps. API contract: `docs/ERP_API_CONTRACT.md`. Status: `docs/FOUNDATION_STATUS.md`.

## Foundation slice 2: approvals and in-app notifications
- Migration 015: `erp_approval_policy/step/request/action` (history append-only), `erp_delegation`, `erp_notification`. Rolls back cleanly.
- Server `render-server/erp/approvals.js`, routes under `/erp/v1/approvals` and `/erp/v1/notifications`, background job `approvals` (tick and `/jobs/approvals`). Tests: `render-server/test/approvals.test.mjs` (17).
- App: new **Inbox** page (`js/00-inbox.js`, menu item for every role), API client methods, offline cache `aso-v4`. Test: `tests/inbox_page_test.py`.
- Email, SMS and push are not built (need provider accounts).

## Foundation slice 3: sign-in history and account lock
- Migration 016 (`erp_login_event`, `erp_user_lock`), `render-server/erp/identity.js`, routes `/erp/v1/auth/*`, lock check on every `/erp/v1` call (423). Tests: `identity.test.mjs` (7), `tests/identity_panel_test.py`. Settings panel for administrators. See `docs/IDENTITY_SETTINGS.md` for limits and Supabase settings.

## Foundation slice 4: lock on all APIs, documents, company scope on records
- Account lock now enforced by the shared sign-in check, so WMS, manufacturing, report and ERP APIs all refuse a locked user (tested).
- Migration 017 and `erp/documents.js`: attachments with access rules (5 tests).
- Migration 018: `records.company_id` + policies; 7 new checks in `tests/rls_probe.sh`.
- App API client gained document methods.

## Inventory migration, slice 1 (server service, no screen yet)
- Migration 019 (`erp_stock_reservation`, `erp_stock_adjustment`) and `render-server/erp/inventory.js`, routes under `/erp/v1/inventory`: availability (on hand, quarantined, damaged, expired, held for delivery orders, reserved, available), reservations for any module (idempotent, atomic, expiry, release, partial consume), adjustments (direct or held for approval, posted only through `wms_post_move`), valuation (average or FIFO), movement history, ledger reconciliation.
- One stock ledger only: nothing here writes stock except `wms_post_move`. Tests: `inventory.test.mjs` (6), including the master prompt's inventory scenario up to valuation. The accounting reconciliation step waits for the Accounting module.
- Not done yet: the browser still posts its own stock moves (cutover comes with the screen migration), product master, unit conversions, batch/expiry rules, stock counts and reorder rules on the server, data import of old lists.

## Inventory migration, slice 2 (server service, no screen yet)
- Migration 020 (`erp_price_history`, append-only) and `erp/products.js`: `/erp/v1/products` create, update, soft delete, list, search, barcode lookup (with pack units), categories, price history. The server computes prices from markup, checks SKU and barcode uniqueness across products, packs and extra codes, refuses stale edits (`expected_u`), and refuses deleting a product with stock or reservations. Products stay in the same `records` store the app reads.
- `/erp/v1/inventory`: lots with expiry status, first-expiry-first-out picks, piece/pack conversion, reorder report (counts only sellable, unreserved, unexpired stock), data quality report (duplicate SKUs and barcodes, moves for missing products or locations, negative balances, bad prices, bad expiry dates, ledger vs view).
- Counts and inter-branch transfers stay in the existing WMS APIs (already server-authoritative); not rebuilt.
- Tests: `products.test.mjs` (7), `inventory.test.mjs` (8). Fixed a FIFO tie-break for moves posted in the same millisecond.

## index.html split into js/ files
- The 3,900-line script moved into `js/01..11-*.js` (plain scripts, same order, byte-identical when joined). `index.html` is now a 110-line shell. Offline cache updated (`aso-v2`).
- Tests and gate updated (escape scan, ROLES read, baseline hash over index.html + js/), new `tests/split_integrity_test.py`. See `docs/APP_FILES.md`.

## High volume, step 4: 1,000,000-sales load test
- `render-server/test/hv_load.sh` and `docs/HIGH_VOLUME_LOAD.md` with measured results; size guide in `docs/DATABASE_GROWTH.md` corrected to the measured numbers.
- Fix: `gr_health()` reported 0 bytes for the typed tables (partitioned parents); now sums the partitions.

## High volume, step 3: server report engine
- New `render-server/report/` (read-only API `/report/v1`), `bigreports.html` page, nightly job `/jobs/reports`, and a scheduler step every 6 hours.
- Migration 013 extended: `gr_dirty`, `gr_nightly()`, `gr_report_daily()`; fix: old-dated records arriving before their month existed no longer block creating or archiving that month.
- Tests: `render-server/test/report.test.mjs` (11), `tests/bigreports_page_test.py`; both in the release gate.

## High volume, step 1: sync safety
- The device now remembers what the database has confirmed (separate local store), so a restart no longer re-sends everything.
- Unsynced changes are counted in the status bar; after 24 hours without reaching the database a warning shows and the dot turns red, with advice to download a backup.
- Daily cycle (also on login, reconnect and when the app is opened): pull, push, then check a sample of recent records exist on the server and resend any that are missing.
- Automatic history roll-over once a day, only after a confirmed full sync and never while anything is unsynced or refused.
- History window can now be 1 to 30 days (exact day cut) for very busy shops; 31 or more still cuts at month start.
- Test: `tests/sync_safety_test.py` (in the release gate).

## Manufacturing phase 4: quality, genealogy, variance, maintenance, safety
- New `supabase_mfg_004_quality.sql` (+ `_down`): quality plans, inspection with quarantine hold and release by a different person, partial release, non-conformances (scrap, rework, use-as-is), corrective actions with independent verification, batch genealogy both ways, cost variance split, maintenance plans and orders, safety incidents, and a check of the fifteen control rules. Adds a `quality` profile role.
- `mfg_receive`, `mfg_order_complete` and `mfg_order_close` re-declared only to add the quality rules; the rollback restores the earlier versions.
- New routes `/mfg/v1/quality/*`, `/trace`, `/variance`, `/maintenance*`, `/incidents*`, `/control`; new tab Quality & control in `mfg.html`.
- Fix: operations in progress now show Report and Finish buttons (the screens looked for a wrong status name).
- Tests: `mfg_quality.test.mjs` (7 tests including the full 1,000-unit run with quality), extended page tests, migration round trip covers 004.

## Manufacturing phase 3: execution
- New `supabase_mfg_003_execution.sql` (+ `_down`): production orders with frozen BOM, routing and standard cost; release by a second person; material issue, return and scrap through the one warehouse engine with balanced journals to 1260 Work in Process; operations, labour and machine hours; subcontracting; downtime; finished-goods receipt at standard cost with lots and average cost; completion; close with variance to 5120; reversals; work-in-process and downtime reports. `wms_post_move` is widened only to accept the `mfg-*` stock types.
- New API routes `/mfg/v1/orders`, `/downtime`, `/wip`; new permissions `mfg.order`, `mfg.stock`, `mfg.floor` and a `supervisor` role; new tab Production orders in `mfg.html`; new tablet page `shopfloor.html`.
- Posted manufacturing entries cannot be edited or deleted (database triggers); closed periods, expired lots, quarantine locations and negative stock are refused.
- Tests: `render-server/test/mfg_execution.test.mjs` (7 tests, real Postgres, includes the exact 1,000-unit order run), `tests/shopfloor_page_test.py`, extended page test, migration round trip covers 003 (apply twice, roll back, restore `wms_post_move`).

## Manufacturing phase 2: planning and material
- New `supabase_mfg_002_planning.sql` (+ `_down`): demand, master production schedule (maker-checker, locked once approved), MRP runs and suggestions, requisitions with two-way traceability, material reservations, finite-capacity backward scheduling with a working calendar, machine availability rules, capacity report, rough-cut load.
- New API routes under `/mfg/v1` (demands, mps, mrp, params, calendar, schedules, capacity, rough-cut), new permission `mfg.plan`, three new tabs in `mfg.html`.
- MRP only suggests. Purchase suggestions become one pending requisition in the existing list; a person approves it there. No stock or journal is posted.
- Tests: `render-server/test/mfg_planning.test.mjs` (10 tests, real Postgres, exact figures), extended `tests/mfg_page_test.py`, migration round trip now covers 001 and 002.

## Manufacturing phase 1: engineering foundation
- New `supabase_mfg_001_engineering.sql` (+ `_down`): plants, work centres, machines, product manufacturing profiles, engineering changes (ECR/ECO), versioned bills of materials and routings with maker-checker approval, BOM explosion, where-used, compare, cost roll-up, routing time and cost, machine availability, import of the earlier simple BOMs as version 1.
- New API `/mfg/v1/*` (`render-server/mfg/`), new screen `mfg.html`. The old Manufacturing screens and `index.html` are unchanged.
- Approved, superseded and submitted versions are locked by database triggers, even against direct SQL. Audit rows cannot be changed or deleted.
- Tests: `render-server/test/mfg_engineering.test.mjs` (10 tests, real Postgres), `tests/mfg_page_test.py`, manufacturing added to the migration round trip and the release gate.


## Device history window (Dec 14, 2026)
- Settings → "Device history window" (admin, cloud only, off by default). Keeps N days (min 31, whole months) in full on this device; older stock moves, account entries, POS sales, points, audit and settled invoices/bills/orders are replaced by summaries (stock per product/place/lot, account totals per month). Everything stays in Supabase.
- Summary rows are never sent to Supabase; later pulls skip old rows; "Reload full history" restores. Bank-account and foreign-currency entries are never summarised. Runs only when everything is synced; downloads a backup first.
- Tested: stock, trial balance (all-time and month-aligned), AR/AP and points identical before/after; re-run changes nothing; reload round trip OK (tests/history_window_test.py).
- Limits: reports starting mid-month before the cut are incomplete on the device; head-office ('ALL') devices still pull everything; not tested on a live project or a real phone.
- Also: faster AR/AP (memoised paid/credited sums).

## Price rules (Dec 15, 2026)
- Settings → "Price rules": pricelists per customer, quantity breaks and dated promotions (percent off or fixed price; all products, a category or one product; minimum quantity; date range). Lowest matching price wins and never raises a price. Used by the POS, delivery orders and quotations. Pack prices are unchanged; manual line discounts stack on top. Tested in tests/price_rules_test.py (13 checks) and all regression suites unchanged.
- Correction to earlier comparison: bank reconciliation with CSV import and auto-match, aged AR/AP, budgets, fixed assets, FX revaluation, landed cost, reorder rules, approvals and expenses already existed.

## Inventory (Dec 15, 2026)
- Categories and subcategories, archive, safe delete (only products with no transactions), tick-to-select and mass edit (tests/inventory_test.py).
- Inventory dashboard tab with drill-down on every card: stock, value, available, reserved, incoming, quarantine, damaged, expired, near expiry, low, out, over, negative, fast/slow/non-moving, pending work, turnover and DIO (tests/inventory_dashboard_test.py, 15 checks).
- docs/INVENTORY_AUDIT_AND_PLAN.md: audit against the EIMS specification and the phased plan.

## Inventory phase 1: product master (Dec 15, 2026)
- Brand, manufacturer, product type, description, image link on the product form.
- Extra barcodes per product (code or code:units), a name and barcode per pack size. Scanning any of them at the till finds the product and the right quantity (a carton code adds 12 units). Warehouse scanning accepts them too.
- Numeric 8/12/13/14-digit codes are checked as EAN/UPC/GTIN (wrong check digit asks before saving); the same code on two products is refused; Products -> "Barcode check" lists duplicates and wrong check digits in the catalogue (including ones brought in by import).
- Bulk repricing keeps pack names and barcodes. 66,000 products: first scan builds the index in about 66 ms, later scans about 0.0004 ms (tests/product_master_test.py, 30 checks).
- Not done: image upload (links only), QR/GS1 parsing, import wizard validation of extra barcodes.

## Inventory phase 2: warehouse layout (Dec 15, 2026)
- Settings -> "Warehouse layout": zone > aisle > rack > shelf > bin tree per branch, generator (up to 3000 bins at a time, all or nothing), per-bin unit limit, utilisation, empty and full bin counts, roll-up of units per container, rename, safe removal (hidden, history kept; blocked while stock is under it).
- Bins are ordinary storage locations with a parent, so moves, counts, reports and sync keep working. Containers cannot hold stock; transfers and put-away respect a bin's limit.
- Consignment: a bin can be owned by a supplier; the dashboard shows it and leaves it out of the value of our own stock. Accounting entries are NOT changed by consignment (no automatic supplier liability handling).
- tests/warehouse_layout_test.py, 19 checks.

## Inventory phase 3: stock engine (Dec 15, 2026)
- Inventory -> Dashboard -> "Ledger check": reads every movement and journal and reports zero/invalid quantities, movements to missing products or locations, stock in containers, possible double postings (same type, reference, product, place, lot and quantity within 10 seconds), negative balances (including lots), unbalanced journals, and any balance on screen that differs from a fresh recount of the ledger.
- "Reverse a posting" (permission stock.adjust, reason required): posts opposite movements with reference REV-<ref>, linked to the originals; originals are never deleted. Refuses a second reversal, a reversal of a reversal, and a reversal that would take stock below zero. Journal entries touching only inventory, COGS and stock-adjustment accounts are reversed too; entries that also touch payables, receivables or sales are left alone and reported (use a credit note, return or payment).
- Dashboard drill-down now shows on hand, reserved, available, incoming, forecast (available + incoming) and quarantine; new Forecast card.
- Double-click guard on manufacturing completion and NCR scrap (a second identical call within 2 s is ignored, only if the first posted something). Deliveries, transfers, cancels and QC decisions already refuse a repeat with a clear message.
- Cloud sync is already idempotent by record id (the same row sent twice is one row).
- tests/stock_engine_test.py, 20 checks.

## Inventory phase 4: receiving (Dec 15, 2026)
- Receive form: supplier delivery note number (optional, or required in Settings), driver, vehicle, note; per line "Accept now", "Reject" with a reason (damaged, wrong item, quality, expired, other). Rejected goods never enter stock or the inventory journal.
- Every receipt writes a numbered GRN (goods received note) with ordered, already received, accepted, rejected, lots; viewable and printable.
- Over-delivery: refused beyond the tolerance set in Settings -> Receiving rules (0% by default, so behaviour matches before except for a clear message instead of a silent cap).
- "Close short": finishes a partly received order the supplier will not complete; the shortage is recorded on the lines.
- Purchases -> "Receiving report": per supplier GRN count, ordered, received, closed short, rejected, fill rate, reject rate, GRNs with problems, plus the list of GRNs.
- tests/receiving_grn_test.py, 17 checks. Not done: advance shipping notices, attachments, lateness against expected dates.

## Inventory phase 5: counting (Dec 15, 2026)
- Inventory -> Counts: count sessions for a location or the whole branch; items = all, ABC class A/B/C, only items due by the ABC schedule (A every 30 days, B 90, C 180 by default), or a random sample. System quantities are frozen at the start.
- Blind counting hides the system quantity until the count is submitted. Counted quantities are attributed to the user and time; changed entries keep their history.
- Review shows difference, value and percent; every difference needs a reason; lines can be sent back for recount; items not on the sheet can be added.
- Posting adjusts stock by (counted - frozen quantity), so sales made while counting are kept; refuses if that would take a lot or location below zero. Existing cycle-count journals (inventory vs adjustment account) are reused. Optional limit: differences at or above it must be posted by someone who did not count or submit.
- Accuracy KPI (lines exact and value accuracy, last 365 days, completed counts only) on the Counts tab and the dashboard.
- ABC = items ranked by 90-day sales value at cost: A top 80%, B next 15%, C rest.
- tests/count_sessions_test.py, 20 checks. The older quick count of one location remains.

## Inventory phase 6: transfers and returns
- Transfers: a branch can request stock from another. The sending branch approves (per-line quantity, checked against free stock) or declines. Approved stock is reserved: POS and manual transfers cannot take it. Dispatch posts the moves (earliest expiry first, never from quarantine) and puts the value in Inventory in Transit.
- Receiving a transfer: per-line received quantity, over-receipt refused. A shortage is either written off (Dr 5100 / Cr 1250, reason required) or left in transit to follow. Classic send and receive unchanged.
- Return authorisation (RMA): request, approve (expiry days), reject. Optional setting makes it mandatory before a customer return. Used once.
- Customer returns: new condition "Inspect first" puts the goods in quarantine with a pending QC.
- Damage reports: stock leaves the shelf into quarantine; a second person approves the write-off (Dr 5100 / Cr 1200) or sends it back. Own-approval limit in `dmgLimit`.
- Not done: supplier credit-note and replacement tracking.
- Tests: `tests/transfers_returns_test.py` (35 checks). Regression suites unchanged.

## Inventory phase 7: valuation
- Inventory → Valuation tab: stock value by weighted average (what the books use), FIFO layers (newest purchases remain) and last purchase cost, with the ledger's account 1200 beside it and the difference. Per-product layer view. Consignment excluded. Stock with no purchase layer is flagged and valued at average.
- Unbilled receipts (GRNI) report by purchase order with age, checked against account 2110. The GRNI posting already existed (receipt Dr 1200 / Cr 2110, bill clears it).
- Read-only: no posting changed. Switching the books themselves to FIFO is not done.
- Tests: `tests/valuation_test.py`.

## Supplier claims (credit notes and replacements)
- Returns → Supplier claims: every return to a vendor is tracked as a claim. Record the supplier's credit note (number, date, amount; difference from the return value shown; duplicate numbers refused), or switch to "replacement instead" and record quantities as they arrive (cannot exceed what is owed). Dispute and close-with-reason, with history; claims older than `claimDays` (default 14) show their age.
- Tracking only: no new postings (the return already reduced payables). Receive replacements through a normal purchase order.
- Tests: `tests/supplier_claims_test.py`.

## Inventory phase 8: expiry and recall
- Inventory → Expiry & recalls. Lots grouped by days left using limits you set (default 180, 90, 60, 30, 7) plus an Expired group, with value per group. Consignment excluded.
- Expired lots: "Report for write-off" moves them to quarantine and raises a damage report, so a second person approves (Dr 5100 / Cr 1200).
- Markdown: creates a normal price rule for the product with an end date (it covers the whole product; the form says how many later-dated units would also be cheaper). Lot-level pricing at the till is not done.
- Recalls: start for a product (all lots or named lots, class I-III, reason). Each branch holds its stock into quarantine, then writes it off or releases it. Trace lists every recorded sale and delivery of the lots (customer, date, quantity). Cannot close while recalled units remain on shelves or in quarantine. Recalled lots are tagged in the expiry list.
- Not done: blocking new receipts of a recalled lot; automatic customer notification.
- Tests: `tests/expiry_recall_test.py` (20 checks).

## Inventory phase 9: forecast and replenishment
- Inventory → Forecast. Monthly demand from the ledger (sales and deliveries less returns, complete months only). Per product: 3-month moving average and exponential smoothing, the better one chosen by a 3-month backtest; forecast error (WAPE) per product and overall accuracy. A seasonal factor for the coming month is used only with 24+ months of history.
- Safety stock (service level 90/95/99%), reorder point (demand over lead time + safety), economic order quantity (order cost and holding % set in Forecast settings), suggested order = reorder point + EOQ − (on hand + on order). Per-product `lead` days override the default.
- "Create draft purchase orders" reuses the existing reorder routine (drafts per vendor, products with no vendor are listed).
- Read-only apart from draft POs. Not done: promotions or stock-outs adjusting the history, multi-step lead-time distributions.
- Tests: `tests/forecast_test.py` (16 checks).

## Inventory phase 9 and online store
- Phase 9: see the forecast entry above.
- Online store (stages 1-3): `supabase_ecommerce.sql`, ERP "Online store" page (orders, catalogue publish, store settings, confirm to delivery order, status sync), `store.html`, Paystack Edge Functions, `docs/ECOMMERCE_SETUP.md`. Tests: `tests/ecommerce_sql_test.sh` (44), `tests/web_orders_erp_test.py` (24), `tests/storefront_test.py` (23), `supabase/functions/_shared/paystack.test.mjs`.

## Inventory phase 10: reports
- Inventory → Reports: stock aging (FIFO layer age in 6 buckets plus unknown age), turnover (units sold ÷ average stock, annualised, days of stock, overall turns), fill rate (units and lines on delivered delivery orders, short deliveries listed), stockout rate (share of days a selling product had nothing, counted only after its first stock). Period 30/90/180/365 days. CSV download on each.
- My reports: saved custom stock lists (columns, category, on-hand range, sort), CSV download, soft delete, schedule (daily, weekly, monthly) that shows "due" when the app is opened. Not emailed (needs the Render server).
- Read-only. Tests: `tests/inventory_reports_test.py`.

## Inventory phase 11: approvals and rules
- New permission `stock.approve` (Manager, Inventory Manager, Administrator). The existing Warehouse and Inventory roles are kept; no new database role names, so no SQL change.
- Manual stock adjustments now need a reason (7 choices plus a note). A setting (Inventory → Approvals → Set approval limit, default 0 = none) sends adjustments worth more than the limit to an approval queue when the person cannot approve. Nothing moves until an approver confirms; approver cannot approve their own request; if stock changed meanwhile the approver is warned and the counted quantity is posted; requester can withdraw; reject needs a reason.
- Inventory → Rules: simple rule builder. When: stock is low (reorder point or a number), stock expires within N days, stock below zero, stock not selling in N days (optional minimum value), large adjustment in the last 7 days (minimum value). Then: show an alert, or (low stock only) create draft purchase orders once a day per rule for products with a vendor. Rules run when the Rules page is opened or "Check now" is pressed; there is no background server.
- Approval is enforced by the app. The database does not yet refuse a hand-made write to the approval records (the database role list is unchanged).
- Tests: `tests/adjustment_rules_test.py` (28 checks).

## Inventory Phase 12: worker mode and stock questions
- New **Worker mode** page (phone friendly, for anyone with stock access): scan or type a barcode, SKU or name, see stock per place and lot, then Count/correct, Move, or Report damaged. These reuse the normal code, so the Phase 11 approval limit and the damage approval still apply.
- Camera scanning works only in browsers that support `BarcodeDetector` (Chrome on Android). Not tested on a real phone. Hardware and Bluetooth scanners that type into the box work everywhere.
- **Ask about stock** (Worker mode and Inventory, tab "Ask"): fixed question types answered from your own records (how many, where is, low, out of stock, expiring in N days, best sellers, slow stock, stock value, price, last received/sold). Not an AI model; it says when it does not understand. Costs and stock value are hidden from roles without cost access.
- Refactor: `adjForm` and `dmgNew` callbacks moved into `adjSubmit` and `dmgPost`.
- Tests: `tests/worker_mode_test.py`.

## Coupons and gift cards, small gaps closed
- **Coupons** (percent or fixed amount, minimum spend, use limit, dates) and **gift cards** (prepaid; money held in new account 2300 Gift Card Liability) on the POS payment screen; new page Coupons & gifts. Balances and use counts are worked out from sales, so cashiers (who cannot write new collections) still work and several tills stay consistent. Known limit: two offline tills can spend the same last balance. Returns do not refund to a gift card or restore a coupon use.
- A recalled lot (open recall) can no longer be received on a purchase order.
- Web orders: the delivery fee is added to the invoice when delivered (new account 4030 Delivery Fees) and the card payment is recorded against the invoice (bank 1010).
- Online prices now use price rules that need no customer and no minimum quantity (press Publish again after changing a rule).
- Added `docs/REAL_SYSTEM_TEST_CHECKLIST.md`.
- Tests: `tests/coupons_giftcards_test.py`, `tests/small_gaps_test.py`.

## Variants, analytic accounts, helpdesk, recruitment, restaurant mode, portal, refunds to gift cards
- **Variants** (Inventory → Variants): one product in sizes, colours and so on. Each variant is an ordinary product with its own SKU, barcode, stock and price. Generator makes every combination (up to 200 at a time), "Add variants" adds only new combinations, and a size x colour stock grid shows what is on hand.
- **Analytic accounts** (Accounting → Analytic): tag expenses and manual journal lines with a project or department, see income, expenses and profit per tag for any dates, drill down to the lines. Optional branch default tag for income and expense lines. Account 4030 and 2300/2400 added to the chart.
- **Helpdesk** (new page): tickets with priority, status, assignee, notes and a response deadline per priority (editable). Overdue tab. Roles: manager, sales, sales manager, supervisor.
- **Recruitment** (HR → Recruitment): jobs, applicants in a pipeline (New, Screening, Interview, Offer, Hired, Rejected), duplicate-applicant check, "Hire" creates the employee record and closes the job when all positions are filled.
- **Restaurant** (new page): tables, order per table, kitchen tickets (new, cooking, ready, served, with age and a late warning), bill and pay through the normal POS payment screen, tips held in 2400 Tips Payable and paid out by a supervisor.
- **Customer and vendor portal**: Contacts → Portal makes a private read-only link (`portal.html?t=...`) showing that contact's invoices and deliveries, or purchase orders and bills. Needs `supabase_modules2.sql`.
- **Refund to a gift card**: a sales return can be refunded as store credit (a new gift card). A full return gives a coupon use back.
- `supabase_modules2.sql`: write rules for the new record types (applicants and jobs are limited to admin, manager and HR for both reading and writing; cashiers may write restaurant orders), and the portal function.
- Tests: `variants_test.py`, `analytic_accounts_test.py`, `helpdesk_recruitment_test.py`, `restaurant_test.py`, `portal_erp_test.py`, `portal_page_test.py`, `refund_giftcard_test.py`, `modules2_sql_test.sh` (87 database checks).
- Limits: restaurant has no split bill, table merge or recipes/ingredient deduction; helpdesk deadlines do not pause while waiting for the customer; portal has no payments or login (the link is the credential); recruitment has no CV upload or email sending.

## Recruitment links (Dec 18)
- **Application link**: HR → Recruitment → job → Application links. Each link can be for everyone or for one person (applications allowed = 1), with an optional end date and a Turn off button. Candidates open `apply.html?t=...`, fill the form and upload a CV and up to 5 other documents (PDF, image, Word, 5 MB each). They arrive in the New column with an "online" tag.
- **New stage**: New, Screening, Interview, Offer, **Final documents**, Hired, Rejected.
- **Final documents link**: on a candidate at Offer, press "Final documents link", choose which documents to request (ID, photo, guarantor form, certificate by default). The candidate fills in address, next of kin, bank details and uploads each document. One use only; making a new link switches the old one off. The card shows "documents received".
- Open any uploaded file from the candidate card (a 5-minute private link). Hiring pre-fills the employee record from the submitted details and asks before hiring someone who sent no final documents.
- Files are in a private storage bucket `recruit`; only admin, manager and HR can read them.
- New files: `apply.html`, `supabase_recruit.sql`; `supabase_modules2.sql` updated (run it again first). Tests: `recruit_sql_test.sh` (45), `apply_page_test.py` (23), `recruit_links_test.py` (28).
- Limits: no email sending (copy the link and send it yourself), no CV reading, links need internet.

## W1: database enforcement of stock-adjustment approvals (Dec 19)
- New file `supabase_approvals.sql` (run once, safe to repeat). Nothing happens until an administrator opens Inventory, Approvals, Limit and sets "Also enforce in the database" to Yes.
- When on: a manual stock adjustment above the approval limit can only be saved by admin, manager or inventory; others must send a request. A request can only be approved or rejected by an approver, never by the person who made it, and cannot be created already approved by a non-approver. Stock counts, sales and other moves are not limited. Writes with no signed-in user (server key) are not checked.
- The app behaves as before; the database now refuses the same actions if someone bypasses the screen.
- Tests: `approvals_sql_test.sh` (23 checks), `approvals_app_test.py` (9 checks); regression runs and older suites unchanged.
- Limits: roles are fixed in SQL as admin, manager and inventory (a custom role given the approve permission in the app is not recognised by the database). Only manual adjustments are covered, not purchase approvals or credit limits yet.

## W2: security hardening (Dec 19)
- **Portal links expire.** A new link works for 90 days. Contacts, Portal, "Change end date" sets another date or none. Expired links show nothing. Existing links keep working (no end date) until you set one. `supabase_modules2.sql` updated (run it again).
- **Per-address order limit.** The online store now remembers the connection address of each order and refuses a 21st order from one address in an hour (the phone limit of 5 per hour and the shop-wide hourly cap stay). `supabase_ecommerce.sql` updated: adds an `ip` column to `web_orders` and replaces `place_order`; run it again.
- **Paystack origin.** `paystack-init` accepts calls only from the origin you name if you set the secret `ALLOWED_ORIGIN` (for example `supabase secrets set ALLOWED_ORIGIN=https://yourname.github.io`). Unset keeps the old behaviour.
- **Form labels are escaped** in every pop-up form (a label built from typed text could previously inject markup).
- **New safety tests.** `hardening_sql_test.sh` (16 checks) fails if any security-definer function lacks a fixed `search_path`, or if a new function becomes callable by the public without being added to the approved list. `escape_scan_test.py` fails if typed text is written into a page without `esc()`. `portal_expiry_test.py` (11 checks).
- Audit corrections: the store already had a per-phone limit (5 an hour), so risk 4 was only the missing per-address limit. 18 database functions are callable by the public; 4 return data by design (`place_order`, `track_order`, `portal_view`, `recruit_*`), the rest are login helpers that answer null or false for anyone not signed in, and trigger functions.
- Not changed: `config.js` still has `emailDomain: 'gmail.com'` (a testing setting). Change it to your company domain before go-live.

## W7: setup check, backup check, hosting (Dec 19)
- **Settings, Check database setup** (administrator, online): lists which SQL files have been run and which are still missing. Needs `supabase_version.sql` run once. It only reads the database catalogue.
- **Settings, Check a backup file**: compares a backup file with the live data by record type, changes nothing.
- `docs/BACKUP_AND_RESTORE.md`: three layers of backup and a restore drill on a scratch Supabase project (to be run by you).
- `docs/HOSTING.md` and `vercel.json`: recommended hosting is Vercel for the app, Supabase for data, Render only for the optional server.
- Tests: `version_sql_test.sh` (7 checks), `backup_check_test.py` (12 checks).
- Not done: the restore drill itself (needs your scratch project).

## W4: accounting reports (Dec 19)
Audit correction first: the app already had a VAT return (date range or period, output and input VAT, settle VAT, CSV and print), a profit and loss with a date range, ageing, a ledger and year-end closing. The audit wrongly listed "no statutory tax return reports". What was really missing is below. Three new tabs in Accounting; no existing tab, journal or calculation was changed.
- **Balance sheet at date**: any date, with an optional second date to compare. Includes every entry up to the date. Shows "profit not yet closed to equity" and warns if assets do not equal liabilities plus equity (a one-sided entry).
- **Cash flow**: direct method by operating, investing and financing activity for a date range, with opening cash, net change and closing cash. Each cash movement is shown against the account on the other side of the entry, so customer collections appear under Accounts Receivable. It checks that opening plus change equals closing and says so if not. Cash means accounts 1000 and 1010.
- **Compare periods**: income and expense by account for a period against the same number of days just before it, with change and percent.
- All three export CSV; balance sheet and cash flow can be printed.
- Test: `accounting_reports_test.py` (32 checks with hand-calculated figures); regression runs and the older suites unchanged.
- Limits: cash flow is by cash and bank accounts 1000 and 1010 only; any other bank account you add is not included. No indirect-method cash flow, no withholding tax and no statutory return layout for a tax authority (the current VAT return is a working report, not an official form). Those need the tax rules you want to follow.

## WMS Phase 1: foundation (Dec 19, 2026)
- New `supabase_wms_001_foundation.sql` (+ down file): flags (all OFF), idempotency keys, WMS audit, `wms_stock_on_hand` view over the single `moves` ledger, server-only `wms_post_move`, and a browser guard that only acts when flag `ledger` is ON.
- New API at `/wms/v1` on the Render server (`render-server/wms/`): auth middleware, permissions equal to the app roles, services, repository, GS1 barcode parsing, reconciliation endpoint. See docs/WMS_ARCHITECTURE.md.
- Tested: `render-server/test/wms.test.mjs` 13 pass against a real local Postgres (posting shape, replay, parallel last-unit race, same key at once, container/branch/deleted refusals, negative stock, audit, guard on/off, anon/authenticated denied, role map equals index.html). `index.html` is unchanged by this phase.
- Limits: no screen uses it yet; head-office (ALL) profiles not supported by the API yet; not tested on live Supabase or Render.

## WMS Phase 2: warehouse and location management (Dec 19, 2026)
- `supabase_wms_002_locations.sql` (+ down): server-only location create/update/retire with hierarchy, duplicate, loop, capacity and stock-history rules; blocked locations and capacity enforced when posting stock; `locations` flag guard for browsers.
- API: locations list with on-hand, create, update, block/unblock, retire, lookup by barcode/id/name. Head-office users pass `x-branch`.
- Tested: `wms_locations.test.mjs` 10 pass and `wms.test.mjs` 13 pass on local Postgres. `index.html` unchanged; the existing location screen still works while the flag is OFF.
- Limits: capacity is in units for the whole location (no volume or weight yet); no location screen on the API yet; not tested on live Supabase.

## WMS Phase 3: inbound (Dec 20, 2026)
- `supabase_wms_003_inbound.sql` (+ down): dock doors, advance ship notices with dock appointments (no overlaps), server-side receiving against a purchase order (GRN, stock, order lines, average cost, lots, journal, recall and period checks, one transaction), put-away with bin suggestion.
- API: `/wms/v1/docks`, `/asn`, `/inbound/*`. Permission map now includes `po.create`.
- Tested: `wms_inbound.test.mjs` 11 pass (all-or-nothing refusals, journal Dr 1200 Cr 2110 equals GRN value, average cost, replay, race for the last quantity, overlap rules, capacity/blocked put-away, anon/authenticated denied); earlier WMS suites still pass. `index.html` unchanged.
- Limits: serial and quality-check products still received in the app; no supplier portal for notices; no screen uses the API yet; not tested on live Supabase.

## WMS Phase 4: mobile scanning (Dec 20, 2026)
- New `scan.html` phone page: receive, put away, move, look up; camera or hardware scanner; unsent operations wait on the phone and are replayed safely.
- Server: `/wms/v1/scan/resolve`, `/batch`, `/me`; `supabase_wms_004_mobile.sql` (+ down) adds the scan log and device list. `config.js` gets an empty `wms` setting (your existing keys are unchanged).
- Tested: `wms_mobile.test.mjs` 7 pass; `scan_page_test.py` 0 fail (login, lowercase email, escaping of product names, offline then online sends once, refused item kept with reason, put-away warning, move, sign out); earlier WMS suites and `index.html` unchanged.
- Limits: scans need a connection; no pallet labels or counting yet; not tested on a real phone, camera or live server.

## WMS Phase 5: reservation and picking (Dec 20, 2026)
- `supabase_wms_005_picking.sql` (+ down): holds on specific bins and lots (first expiry first out), waves, pick confirmation to the ISSUING BAY, short-pick handling, release, browser guard on order status under flag `picking`.
- API: `/wms/v1/picking/*`; availability now shows reserved and free-to-promise; batch accepts `pick`. Phone: Pick orders screen in `scan.html`.
- Tested: `wms_picking.test.mjs` 13 pass (FEFO, blocked/expired skipped, races, all-or-nothing waves, wrong bin, short pick reallocation and unresolved shortage, edited-order refusal, cancel frees hold, guard, anon denied, ledger reconciles); `scan_page_test.py` 0 fail; earlier WMS suites pass; `index.html` unchanged.
- Limits: single allocation rule, no route optimisation, no serial numbers; app's own pick button unaware of holds until flags ON; not tested on live Supabase or a real phone.

## WMS Phase 6: packing, dispatch, proof of delivery (Dec 20, 2026)
- `supabase_wms_006_packing.sql` (+ down): packages with quantity limits, shipments (load manifests), server-side dispatch that posts the `load` moves and sets orders to `loaded`, proof of delivery, guard under flag `packing`.
- API: `/wms/v1/packing/*`, `/shipments`, `/delivery/*`; scan resolves package numbers. Phone: Pack, Dispatch and Proof of delivery screens.
- Final delivery (invoice, journal, `delivery` moves) deliberately stays in the app; `delivery` removed from the default blocked move types.
- Tested: `wms_packing.test.mjs` 12 pass; `scan_page_test.py` 0 fail; earlier WMS suites pass; `index.html` unchanged.
- Limits: no printed labels, carrier integration, signatures or partial dispatch; not tested on live Supabase or a real phone.

## WMS Phase 7: cross-dock and replenishment (Dec 20, 2026)
- `supabase_wms_007_replenish.sql` (+ down): cross-dock holds on stock still in the RECEIVING BAY for a waiting order (whole lines only, oldest order first), min/max replenishment rules per pick bin with move tasks from bulk storage (first expiry first out, bin capacity respected, open tasks count as stock on the way), put-away now refuses stock that is held. `wms_free`, `wms_reserve_inner`, `wms_putaway` are re-declared (down file says how to restore).
- API: `/wms/v1/xdock/plan|apply`, `/wms/v1/replen/rules|generate|tasks|confirm|cancel`; batch accepts `repl`. Phone: Replenish and Cross-dock screens.
- Tested: `wms_replenish.test.mjs` 9 pass (plan order, short/duplicate refusals, replay, put-away held, rule validation, capacity, idempotent generate, partial confirm, wrong bin, cancel, lots, no source, browser roles denied, reconcile, audit); `scan_page_test.py` 0 fail; earlier WMS suites pass; `index.html` unchanged.
- Limits: tasks are created when someone presses Generate (no automatic timer yet); no pallet moves; cross-dock needs the goods already received; not tested on live Supabase or a real phone.

## WMS Phase 8: counting, returns, quality hold (Dec 20, 2026)
- `supabase_wms_008_counting.sql` (+ down): stock counts (snapshot of chosen bins, blind by default, unexpected items accepted, recount of chosen lines, manager/admin review and post, differences posted as `adjust` moves with a reason, overlap between open counts refused), customer returns (receiving bay, quarantine or damaged, never a pick bin; optional delivery order with a limit on the total returned), quality hold (bin to quarantine, refuses stock held for orders) and quality decisions (release to a bin, scrap, return to supplier; scrap and supplier return need a manager or admin).
- API: `/wms/v1/counts*`, `/returns*`, `/quality/*`; batch accepts `count`. Phone: Count stock, Customer return, Quality hold screens.
- Tested: `wms_counting.test.mjs` 9 pass; `scan_page_test.py` 0 fail; earlier suites pass.
- Limits: a count adjusts by (counted minus snapshot), so moves made during a count are kept; no automatic count schedule or ABC classes; no serial or QC-inspection receiving yet; returns do not create credit notes (accounting stays in the app); not tested on live Supabase or a real phone.

## WMS Phase 9: command centre and seven assistants (Dec 20, 2026)
- `supabase_wms_009_command.sql` (+ down): `wms_command` (live numbers), `wms_agent_setting` (level per branch and assistant: off, observe, suggest, auto), `wms_finding`, `wms_agent_run`, `wms_finding_resolve`. Seven rule-based assistants (no language model, no outside service): replenishment, shortage, expiry, put-away ageing, cross-dock, counting, anomaly. Default level is observe. Only replenishment and cross-dock may act by themselves; every other action needs a person to accept it, and accepting runs the normal service with that person's own permissions. Re-running never duplicates findings and clears those that no longer apply. `wms_quality_hold` re-declared so an expired lot can be held (also fixed in 008).
- API: `/wms/v1/command`, `/agents`, `/agents/level`, `/agents/run`, `/agents/findings`, accept and dismiss; `POST /jobs/wms-agents` (cron secret) runs every branch.
- Page: `command.html` (command centre: numbers, findings with Accept/Dismiss, assistant levels).
- Tested: `wms_command.test.mjs` 9 pass; `command_page_test.py` 0 fail; earlier suites pass.
- Limits: findings are only as good as the stock records; the cron call must be scheduled by you (e.g. every 30 minutes); the anomaly threshold is a plain number per branch (default 50000, same currency as product cost); no email or push alerts yet; not tested on live Supabase.

## WMS Phase 10: production readiness (Dec 21, 2026)
- New: `render-server/test/wms_readiness.test.mjs` (11 tests: concurrency, atomic rollback, connection loss, route sweep, bad input, deactivated user, 40,000-row volume, ops status), `render-server/test/wms_migrations.sh` (build, run twice, roll back 009 to 001, rebuild), `scripts/wms_release_gate.sh` and `scripts/wms_secret_scan.py`, `GET /wms/v1/ops/status` (manager or admin: schema version, flags, stuck requests, ledger check, urgent findings).
- Fixed: the server could have crashed when the database dropped an idle connection (pool error listener added). The 007 down file now restores the 003/005 versions of the three functions it replaced (the first round trip needed that).
- Docs: `WMS_RELEASE_CHECKLIST.md`, `WMS_ROLLBACK_AND_RUNBOOK.md`, `WMS_ACCEPTANCE_REPORT.md`, `WMS_LAST_GATE_RUN.txt`, `WMS_INDEX_BASELINE.sha256`.
- Result: gate PASS locally (117 server tests, migration round trip, browser tests, escape scan, SQL hardening, secret scan, index.html unchanged). Not yet proven on live Supabase, Render or real phones.

## Manufacturing Phase 5 (intelligence)
- Migration 005 (indexes and read-only functions, no tables), dashboard, rule-based alerts, 35 reports with safe CSV, all-factories view, API index, Dashboard & reports tab. See docs/MFG_PHASE5_INTELLIGENCE.md.

## Report builder
- New read-only page reports.html (filters, grouping, totals, names, CSV, saved reports). See docs/REPORT_BUILDER.md. Added to the release gate and escape scan.

## WMS gaps (migration 010)
- Serial and inspection receiving, pallets with SSCC, labels (SVG and ZPL), carrier tracking links, alert inbox with signed webhook, draft credit notes from returns, new warehouse_plus.html page. See docs/WMS_PHASE11_GAPS.md.

## Branch types
- Warehouse or Shop per branch. Only the warehouse has Receiving Bay, zones and put-away; shops receive straight onto the Shop Floor. See docs/BRANCH_TYPES.md.

## Stock overview
- New Inventory > Overview tab: by product and by location/lot, filters, CSV export, balance check. See docs/STOCK_OVERVIEW.md.

## WMS migration 011
- Warehouse server knows branch types: shops receive onto the Shop Floor, put-away and zones refused for shops. See docs/BRANCH_TYPES.md.

## Speed and scale (load test)
- Browser: put-away suggestions built once (Stock tab with a big receipt went from 17 s to 0.09 s), stock index updated incrementally after each sale, safe batched saving above about 1 million rows (2 million rows used to fail silently), warning message if the device cannot save.
- Warehouse server: WMS migration 012 index (stock check 110 ms to 3 ms at 1 million movements).
- Tools: tests/load_test.py, tests/memo_incremental_test.py. Results in docs/LOAD_TEST.md.

## Stock card
- Overview tab: Stock card (period) with opening, movements by kind, closing and checks against place and lot balances and the books; CSV negative-number fix. See docs/STOCK_OVERVIEW.md.

## Procurement slice 1 and 2 (server service and Purchasing (server) screen)
- `erp/procurement.js` and `erp/ledger.js`; routes under `/erp/v1/procurement`: purchase orders (create, edit draft, confirm with approval policy, check approval, cancel, close short), vendor prices (best price by quantity and dates), purchase requests (decide, turn into orders grouped by vendor), vendor bills with 3-way match (cannot bill more than received, price tolerance, duplicate vendor invoice refused, override needs a manager/accountant and a reason) that post a balanced journal in the same transaction.
- Orders, bills and journals stay in the same `records` store and shape, so the WMS receiving function and old screens keep working. Server numbers look like `PO-MAIN-S-0001`, separate from the browser's.
- The ledger writer refuses unbalanced entries, unknown accounts and closed periods; the Accounting module will extend it.
- Tests: `procurement.test.mjs` (10), `tests/procurement_page_test.py` (9 checks), both in the gate. New page `js/00-procurement-server.js` (menu: Purchasing (server)).
- Not yet: supplier credit notes and returns to vendor, supplier claims, import/export of orders, order PDFs, email to vendors. Receiving already runs on the server through the WMS.

## Accounting slice 1 (server service and Accounting (server) screen)
- `erp/accounting.js`; routes under `/erp/v1/accounting`: chart of accounts (type locked once an account has postings, switch off instead of delete), manual journals (balanced, known and active accounts, description required, server numbers `JE-<branch>-S-0001`), reversals (once only, a reversal cannot be reversed, reason required, original never touched), fiscal periods (generate a year, close only ended periods and in order, reopen by an administrator with a reason; posting into a closed period is refused for every service), payments against vendor bills and customer invoices (overpayment refused, credits counted, cash or bank accounts only), trial balance and account statement with opening and running balance, journal search.
- There is no route to edit or delete a journal. Tests: `accounting.test.mjs` (6), `tests/accounting_page_test.py` (9 checks), both in the gate. Page: `js/00-accounting-server.js`.

## Projects, Helpdesk and Logistics on the server (modules 12, 13, 15)
- **Projects** (`render-server/erp/projects.js`, `/erp/v1/projects`): server numbers (`PRJ-…-S-`, `TSK-…-S-`); manager/administrator create and change projects; client must be a customer and the project manager an active user; status moves are checked (planning, active, on hold, done, cancelled; done and cancelled are final; done is refused while tasks are open; cancelling cancels open tasks); tasks only on planning or active projects, assigned to an active user, updated by their owner or a manager (only a manager cancels); time logging checks hours (0 to 24, not future, 24 hours a day across projects), only a manager may use a different hourly cost than the project rate; costs manager-only; budget health (on track, at risk, late, over budget, closed) computed on the server, with an over-budget warning when time or a cost crosses the budget.
- **Helpdesk** (`erp/helpdesk.js`, `/erp/v1/helpdesk`): server numbers `TKT-…-S-`; the deadline is set from the priority (default 72/24/8/2 hours, changeable by a manager and applied to new tickets) and recalculated from opening time when the priority changes; solving needs a note; only a manager closes; closed is final; solved tickets can be reopened (solved time cleared); assign only to active ticket handlers; overdue and service report (solved in time, average hours to solve, by priority).
- **Logistics** (`erp/logistics.js`, `/erp/v1/logistics`) is new: vehicles (unique plate, capacity, status), trips that carry picked or loaded delivery orders (today or later, active vehicle and driver, no double booking of vehicle or driver on a day, an order on only one live trip, capacity with manager override), dispatch (all orders loaded, odometer not below the last trip), stop results (delivered posts the delivery through Sales: stock out, invoice and journals; failed needs a reason and the order stays loaded for another attempt), completion (every stop has a result, end odometer not below start), cancel only before departure, fuel log (odometer cannot go backwards), transport report (success rate, km, litres per 100 km, cost per km). Warehouse staff plan and dispatch; confirming a delivery needs sales, manager or administrator because it posts accounts.
- Shared: `GET /erp/v1/staff?roles=` lists active staff with real user ids for people pickers; Logistics is a new menu entry; Projects and Helpdesk keep one entry each with the older screens on a second button.
- Tests: `render-server/test/{projects,helpdesk,logistics}.test.mjs` (5, 4, 5) and `tests/projects_helpdesk_logistics_page_test.py`.
- Not yet: project tasks created by the Operations engine are untouched, no Gantt on the server screen, no email to customers from tickets, no live GPS or proof-of-delivery photos, no route optimisation.

## HR and payroll on the server (module 10)
- `render-server/erp/hr.js`, routes `/erp/v1/hr/{employees,attendance,leaves,leaves/:id/decide,payroll,payroll/:id/{verify,post,pay,cancel},summary}`. Records stay in `employees`, `attend`, `leaves`, `payruns`. Only administrators and managers can see or change anything (salaries are private); managers are limited to their own branch.
- Server rules: employee and run numbers; salary history kept on each change; attendance not in the future and only on days the person was employed; leave overlap refused (rejected leave does not block), a decision is made once; payroll is calculated on the server from salary, absent days, approved unpaid leave and days outside employment using the pay-day, pension and tax rates in Settings (the browser total is ignored); one run per branch and month; no future month; the preparer cannot verify while another HR manager exists (a sole HR manager may, and it is flagged); posting makes the journal (6020 expense, 2320 net pay payable, 2310 pension and tax payable) through the shared ledger writer in an open period; paying clears 2320 from bank or cash only; a posted or paid month locks attendance and leave changes; a posted run cannot be cancelled.
- **Fix:** the old browser payroll posted net pay to account 2300, which the POS already uses for gift card liability, so payroll and gift cards were mixed in one account. Payroll now uses 2320 "Salaries Payable" in both the server and the older screen. Journals already posted under 2300 are not changed.
- Screen: HR & Payroll is one menu entry (Staff & payroll, with recruitment and the older tools on a second button). Tests: `render-server/test/hr.test.mjs` (6), `tests/hr_page_test.py`.
- Not yet: payslip PDF and email, statutory tax tables (rates are owner-set percentages only), leave balances and entitlements, recruitment on the server.

## CRM on the server (module 7)
- `render-server/erp/crm.js`, routes `/erp/v1/crm/{leads,leads/:id,leads/:id/contact,leads/:id/stage,leads/:id/assign,pipeline,customers,customers/:id/contacts}`. Records stay in `leads` (contacts inside the lead), `comms` (customer contact history) and `partners`.
- Rules on the server: lead numbers `LEAD-<branch>-S-nnnn`; owner is the caller; only the owner or a manager changes a lead; a manager reassigns to an active sales user, manager or administrator; duplicate open lead (same email or phone) refused unless confirmed; negative value, bad email, unknown stage refused; lost needs a reason; won at zero value needs confirmation; won creates the customer once or links one with the same email or phone; won and lost are final; pipeline totals, 10/25/50/75 weights, overdue follow-ups and win rate computed on the server; customer overview from sales and invoices.
- Screen: CRM is one menu entry (Leads & customers, with the older tools on a second button). Tests: `render-server/test/crm.test.mjs` (5), `tests/crm_page_test.py`.
- Not yet: follow-up tasks are not created from the server (the older screen still does that), no import/export of leads, no email integration.

## POS upload gateway (module 6)
- Server: `render-server/erp/pos.js`, routes `/erp/v1/pos/{catalogue,sales,exceptions,exceptions/:id/resolve,summary}`. A till uploads finished sales in batches of up to 100; each sale is accepted once (its id), in its own transaction: stock out of the branch shop location through `wms_post_move`, journals through the shared ledger writer, a server invoice for sales on account, and the sale record flagged `source: server`.
- The server uses its own product cost (the till's cost is ignored). Structurally wrong sales are refused one by one (unknown product, bad quantity, other branch, totals that do not add up, payments that do not equal the total, unknown payment method, account sale without customer, no shop location, closed period). Odd but real sales are accepted and listed for a manager: price differs, stock short, unknown coupon or gift card, gift card over balance, credit limit. A manager resolves each with a note.
- A sale already stored by the old browser sync is reported as a duplicate and never posted again.
- Till: new setting `posGateway` (default OFF). When ON, a waiting sale's stock moves, journals and invoice are held back from the generic sync until the server confirms; then the provisional copies are dropped and the server's are pulled. Sales > Till uploads shows today's totals, open exceptions, turn on/off, upload now and the way to release a refused sale to the old sync.
- Not covered: till refunds and loyalty points still use the older sync; locking `sales`, `moves` and `journals` against direct writes by till users (a Supabase policy change) is an owner step after live tests.
- Tests: `render-server/test/pos.test.mjs` (7), `tests/pos_gateway_page_test.py`.

## Sales slice 2 (Sales module complete on the server)
- Customer returns and credit notes against an invoice (`POST /sales/returns`): lines checked against what was sold and already returned (including warehouse credit notes still waiting), stock back to the receiving bay or quarantine (nothing for written-off goods), credit note journal (4020, 2200, 1100 and 1200/5000 for goods back), invoice due reduced, optional cash or bank refund limited to what was actually paid, return authorisation (RMA) honoured when the setting is on, managers needed above the refund limit. The warehouse return flow (goods received, credit note drafted, approved) stays on `/wms/v1` and its approvals now appear in the Sales Returns tab.
- Coupons and gift cards: managers make coupons, sales sells gift cards (cash or bank in, account 2300), balances and uses count tills and server invoices together; coupons apply to delivery orders before tax and are re-checked at delivery; gift cards pay part or all of an invoice at delivery. The older browser screens now also count server invoices when working out uses and balances.
- Recurring invoices for services (manager only): one invoice per template per run, date moves on, credit limit respected.
- Online-store orders: list, confirm (makes a delivery order with the web prices, finds or creates the customer by phone, card-paid orders arrive paid) and cancel (stock back on the web shelf).
- Printable quotations (browser print). Email of quotations still needs an email provider account.
- Tests: `sales.test.mjs` now 14, page test extended.
- Still on the POS gateway step: refunds of till sales (the POS side of returns).

## Sales slice 1
- `erp/sales.js` (`/erp/v1/sales`): quotations (create, change while draft, send with approval policy module `sales` entity `quote`, settle, accept or reject, convert once into a draft delivery order), delivery orders (create, change, cancel while draft and unreserved), delivery (loaded order only: stock out of the dispatch bin, server-numbered invoice, balanced journals 1100/4000/4030/2200 and 5000/1200, credit-limit check, all in one transaction, never twice), invoices with what is due, customer statement with credit limit left, price rules (manager only; lowest live rule wins by product, category, quantity, customer and dates), price preview, sales report.
- Server rules: the browser's price, total, status and number are ignored; sales role may give at most 10% discount and cannot change a price; a manager can change a price only with a reason; archived products and vendors cannot be sold to.
- Menu: one Sales entry (`js/00-sales-server.js`) with the old Quotations and Deliveries screens moved under "Reports & older screens".
- Tests: `sales.test.mjs` (9), `tests/sales_page_test.py`.
- Not yet: customer returns and credit notes from Sales (the warehouse return flow still does these), coupons and gift cards on the server, e-commerce orders, recurring invoices, PDF and email of quotations.

## Warehouse and Manufacturing in the main menu
- New menu entries Warehouse and Manufacturing (the old browser versions stay on a second button). Built on a small shared toolkit (`js/00-grid.js`): each module is a set of tabs, each tab a list read from the server with row buttons and a "new" form; the server decides who may do what and the screen shows its refusal in plain words.
- Warehouse (`js/00-warehouse-server.js`, `/wms/v1`): status and switches, receiving (orders waiting, put-away queue, advance notices), picking (reserve, release, waves), packing and shipping (shipments, pallets, carriers), counts, replenishment, quality holds and inspection decisions, returns and credit notes, locations and docks, stock by bin and ledger check, alerts and assistants.
- Manufacturing (`js/00-manufacturing-server.js`, `/mfg/v1`): factory overview and alerts, production orders (create, release, finish, close, cancel), recipes (components, submit, approve by a different person, new draft) and routings, planning (master schedule, material planning run, capacity), shop floor (work in progress, downtime), quality, maintenance, reports.
- `API` client takes a `version` option so one client serves `/erp/v1`, `/wms/v1` and `/mfg/v1`.
- Test: `tests/warehouse_mfg_page_test.py` (added to the gate); the test server now installs the five manufacturing SQL files.
- Not yet on these screens: scanning flows (use the Scan page on phones), routing editor, MPS line editing, quality plan forms, subcontracting and per-operation floor reporting (the Shop floor page still covers those).

## One entry per module
- The menu no longer has separate "(server)" entries. Purchases, Inventory and Accounting each show the server-checked screens first and the older tools on a second button (`js/12-unified-modules.js`). Without a server address in config.js the older screen shows alone.

## Accounting slice 2
- `erp/accounting2.js`: profit and loss and balance sheet from the journals (closing entries not counted as income or expense, balance sheet includes current earnings and says whether it balances); year-end closing entry per branch (once only, year must have ended, profit moved to 3100); budgets per account and year with variance against actual; fixed assets (straight line or declining balance, purchase journal, depreciation for all due months in one transaction, disposal with gain or loss); bank reconciliation (statement line import with duplicate skipping, auto-match same amount within 7 days, finish only at zero difference, undo the latest).
- Tests: `accounting2.test.mjs` (5), accounting page test extended. Tests caught and fixed a year-end balancing bug and an account switch-on bug.
- Not yet: foreign-currency accounts and revaluation, analytic accounts, tax returns, import of old journals as opening history, screen cutover.

## Procurement slice 3: returns to vendor
- `/erp/v1/procurement/returns` (POST, GET): stock leaves through the one ledger (`wms_post_move`, type `vreturn`, refused if the location lacks the stock), goods-received-not-invoiced, payables and VAT reversed in one journal, billed part credited to the vendor bill, cash or bank refund posted when the bill was already paid. All in one transaction; nothing is half-written.
- Screen: Returns to vendor tab and a Return to vendor button on each received order. Tests: 12 server tests, 12 screen checks.
- Not done: average-cost restatement of the product cost field (stock value is derived from the moves, so the ledger stays right).

## Inventory slice 3: "Stock (server)" screen
- New page `js/00-stock-server.js` (menu: Stock (server)): availability, valuation (average or FIFO), adjustments (approval-aware), reservations, expiry, reorder, data checks. Everything shown is counted by the server.
- Old Inventory screens are untouched. The browser still posts stock for flows that have not been moved yet; each flow moves with its module (receipts with Procurement, deliveries with Sales).
- Test: `tests/stock_server_page_test.py` (11 checks), added to the release gate.

## Reporting on the server
- `render-server/erp/reports.js`, routes `/erp/v1/insights/{kpis,receivables,payables,cash,sales/product|customer|branch}` (read-only, role and branch limited). Aged receivables and payables (net of payments and credit notes, as of any date), sales by product, customer and branch with margin (till sales plus delivered orders), cash and bank from the journals, and a key-figures page.
- App: new **Reports** menu entry (`js/00-reports-server.js`). Tests: `render-server/test/reports.test.mjs` (4), `tests/reports_page_test.py`.
- Not built: saved/scheduled reports, CSV/PDF export, chart views, FX and analytic-account reports. Delivered-order cost uses the product cost.

## Administration, access, My security, cut-over and messages
- Migration 021 (`erp_access_deny`, `erp_cutover`, `erp_contact`, `erp_outbox`) and migration 022 (cut-over lock). Both additive, with `_down` files. Upload 021, then 022.
- Server `render-server/erp/admin.js`, `notify.js`; routes `/erp/v1/admin/{users,users/:id,users/:id/password,access,branches,numbering,settings,cutover,outbox}` and `GET /erp/v1/cutover`. Administrator only except reading the cut-over list.
- Users: create (through the Supabase login service, needs `SUPABASE_SERVICE_KEY` on Render), edit name, role, branch, contact; switch off and on (also bans the login); lock and unlock; password reset. Rules: cannot remove your own or the last administrator, role and branch must exist, passwords at least 10 characters and never logged.
- Access: switch a module off per person. Enforced on the server for the /erp/v1 modules and for Warehouse (`/wms/v1`) and Manufacturing (`/mfg/v1`); the app also hides the menu entry.
- Branches (unique code, code locked once created, cannot switch off a branch with users or the last branch), numbering (counters only move forward), settings (named settings only, range checked, merged, audited).
- Cut-over: per module. The app hides that module's older browser tools, and migration 022 makes the database refuse direct browser writes to that module's own record types. Shared record types (invoices, payments, journals, moves, sales, partners, accounts, returns) are NOT locked yet.
- Foundation leftovers: My security page (change password, authenticator-app two-step sign-in with a code prompt at sign-in, recent sign-ins), email/SMS queue with Resend and Twilio style providers, approvals copy by email/text when a person has contact details.
- Tests: `admin.test.mjs` (9), `cutover_lock.test.mjs` (3), `tests/admin_page_test.py`.
- Not done: the server does not itself check that a signed-in person completed the two-step code (it is asked at sign-in in the app); provider accounts are the owner's; live RLS test.

## AI and automation governance
- `render-server/erp/ai.js`, routes `/erp/v1/ai/{agents,agents/:name,agents/:name/run,runs,suggestions,suggestions/:id/decide}`.
- Guard: server jobs and agents can write only `tasks` and `preqs` (purchase requests) — `insertRecord` and `saveRecord` refuse anything else; a test also reads the agent code and fails if it mentions journals, payments, stock moves, profiles or the audit log.
- Administrator switches agents on and off, sets level (0–4) and daily limit, and can run one now; every change and run is audited (runs as source `ai`). Managers, administrators and auditors can read. All agents start switched off.
- Suggestions: a person (administrator or manager) accepts (becomes their open task) or dismisses (reason required); agents cannot decide; a decided suggestion cannot be decided twice.
- Screen: Administration → AI agents, AI suggestions, AI runs. Tests `ai.test.mjs` (5), extended `tests/admin_page_test.py`.
- Not built: AI chat assistant, AI-drafted documents, rule builder for automations, and agents that act on non-inventory facts beyond the five existing ones.

## POS leftovers: refunds, loyalty points, till catalogue, optional lock
- `POST /erp/v1/pos/returns` (`render-server/erp/pos.js` `returnOne`): server-recomputed till refunds, stock back, journal, store-credit gift card, coupon void, points reversed and restored, exceptions `refund_unapproved` and `return_to_inspect`. Sale upload now posts loyalty earn/redeem itself.
- Till: held back while waiting (`gwHold`), uploaded after sales (`gwUploadReturns`), prices and tax from the server (`gwCatalogue`, Refresh prices button).
- Migration 023 (`pos_lock`, with down file): optional lock key `posgw` in Cut-over. Schema is now 23.
- Tests: `pos_returns.test.mjs` (6), `cutover_lock.test.mjs` (+1), extended `tests/pos_gateway_page_test.py`.

## Accounting leftovers: foreign currency, analytic accounts, tax returns, journal import
- `render-server/erp/accounting3.js`, routes under `/erp/v1/accounting`: `currencies`, `currencies/rates`, `fx-journals`, `analytics`, `analytics/report`, `reports/tax`, `tax-returns`, `journals/import`.
- Foreign-currency entries convert at the saved rate on the entry date; a rounding difference up to 0.05 goes on the largest line of the lighter side. The ledger now refuses an analytic code that does not exist or is switched off.
- Tax return: VAT from 2200 and 1300, withholding from 2310 and 2320, frozen copy on filing, optional settlement entry, no overlapping periods.
- Journal import: grouped, all-or-nothing, dry run by default, safe to repeat (skips entries already imported).
- Screen: Accounting, "Currency, tax & import" (`js/00-ledger-extras-server.js`). Tests: `accounting_extras.test.mjs` (5), `tests/accounting_extras_page_test.py`.

## Sales and procurement: email and print documents
- `render-server/erp/docmail.js`: `POST /erp/v1/sales/quotes/:id/email`, `GET .../print`, `POST /erp/v1/procurement/pos/:id/email`, `GET .../print`. Text and totals come from the saved record. A quotation can be emailed once sent or accepted; a purchase order once confirmed. Email goes through the message queue, so it leaves only when the administrator has set up an email service. Print returns a page the browser prints or saves as PDF (no attachment is sent).
- Screens: Email and Print / PDF buttons on quotations and on the purchase order window. Tests: `docmail.test.mjs` (3), extended `tests/sales_page_test.py`.

## Procurement: vendor claims, price import, CSV export
- `render-server/erp/claims.js`: `/erp/v1/procurement/claims` (raise, send by email, settle as credit or refund, close, export). Damaged claims are limited to what was received, short claims to what is missing, both worked out from the order cost. Settling posts dr 2100 (credit) or cash/bank (refund) and cr 5200 (price claims) or 5100 (damaged, short, other); accounts staff only.
- `render-server/erp/procio.js`: `/procurement/prices/import` (check first, all or nothing, matches product by id, SKU or barcode and supplier by id or name), `/procurement/prices/export`, `/procurement/pos/export`.
- Screens: Purchases, "Vendor claims" (`js/00-procurement-claims-server.js`) with an "Import & export" tab. Tests: `claims.test.mjs` (4), `tests/procurement_extras_page_test.py`.

## Manufacturing screens and subcontracting
- Manufacturing: routing editor (new routing, operations as one line per step, submit, approve, reject, new draft), planning lines for master schedules (edit, submit, approve, reject) and a quality plan form. All use the existing manufacturing server checks; no new database changes.
- Subcontracting (`render-server/erp/subcon.js`, `/erp/v1/procurement/subcontracts`): draft, send components out of stock, receive finished goods (partial allowed) at component cost plus fee, fee booked dr 1200 cr 2100, close returns unused components in proportion, cancel a draft. Screen: Purchases, Claims, subcontracting & import, Subcontracting.
- Tests: `subcon.test.mjs` (3); extended `tests/warehouse_mfg_page_test.py` and `tests/procurement_extras_page_test.py`.

## Product master, barcode scanning, requisitions and RFQs
- Server: full product master, supplier codes, units, variants, duplicate, approval, barcode check/generate/register, context-aware scan, labels, minimum selling price.
- Server: requisitions by barcode with reorder suggestions and import check; multi-supplier RFQs; quotations; landed-cost comparison; award into purchase orders with audit and reason for off-cheapest choices.
- Screen: Purchases, "Requisitions, RFQs & product master". Tests: products_master, rfq, procurement_rfq_page_test.
- Not built: QR label drawing (labels use Code 128), PDF RFQ attachments (print view only). Not tested on live services.

## Warehouse scan work (phones and handheld scanners)
- Warehouse, new tab "Scan work": pick, put away, replenish and count, one task at a time. Each bin and product is scanned (scanner Enter key or camera where the browser supports it) and resolved by the warehouse server; wrong bin or wrong product is refused with a plain message; each confirmation carries its own idempotency key.
- Tested in a real browser against a real gateway: put-away, count and replenishment (including refusals). Picking uses the same screen code but has no browser test yet. No offline queue in this screen (the server batch endpoint exists); tested on a test database only, not on real phones.

## Two purchase routes and receiving sheets
- Purchase orders carry a destination (warehouse receiving bay or a named shop floor), validated on the server.
- Receiving sheet: product details and barcode, received and rejected quantities, cost, markup for the piece and each pack; Received sends it to a manager; validating posts stock and pushes the new selling prices. Warehouse receipts never change prices.
- Tests: receipts (server, 4), procurement_receipt_page_test (browser). Not done: phone camera scan on the sheet is the same text box (scanner Enter key); tested on a local test database only.
- Purchases: sheets (new order, order detail, bill, return, vendor price, receiving sheet, quotation comparison) now open inside the page, above the list, instead of floating over it. Small prompts (reasons, RFQ and quotation entry forms) are still dialogs. Receiving sheet and RFQ numbers fixed (no double dash).
- Forms and reason prompts in Purchases (RFQ, quotation, cancel and close reasons, validate confirmation) also open inside the page; no browser pop-ups remain there.
- Layout: on desktop the menu stays fixed top to bottom and only the page area scrolls.
