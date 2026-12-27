# Inventory module: audit against the EIMS specification, and build plan
Date: 2026-12-15. Method: read the code (`index.html`, `supabase_*.sql`) and ran tests. "Exists" means it is in the code and was tested in this project. Nothing here has been run on a live Supabase project with real users.

## 1. What the app already has (do not rebuild)
- Append-only stock ledger (`moves`), locked against edit/delete in the database; per-branch and per-location balances; branch isolation by RLS.
- Lots with expiry, serial tracking, lot-aware allocation (earliest expiry first, expired lots skipped), expiry tags.
- Purchase orders with approval limits, partial receipts, QC hold and quarantine location, NCR and scrap, vendor price lists, 3-way matching tolerance, landed cost.
- Put-away rules, replenishment and pick/load tasks, pick waves, load check, delivery orders to invoices, oversell control.
- Branch transfers with an in-transit state, cycle counts with variance posting, adjustments with reasons and approval, period locks.
- Reorder level and max, velocity-based replenishment suggestions (lead, review and safety days), purchase requests with approval.
- Manufacturing, returns, journals for stock, COGS, scrap and adjustments.
- 16 roles, audit log, saved views, CSV/Excel exports.
- New this round: categories and subcategories, archive, safe delete, bulk edit, price rules, and the inventory dashboard.

## 2. Gap table (spec section -> status)
| Spec | Status | What is missing |
|---|---|---|
| 2 Dashboard | Partial (new) | Filters by supplier/brand/date, inventory accuracy, aging chart, real-time push, pending adjustments and counts cards |
| 3 Product master | Partial | Brand, manufacturer, product type, image, description, QR; several barcodes per product and per pack; full unit-of-measure conversion table; FIFO and specific costing; price history; margin analysis page |
| 4 Locations | Partial | Zone/aisle/rack/shelf/bin hierarchy (locations are flat and typed); capacity; consignment stock; location restrictions |
| 5 Stock engine | Partial | Forecasted and quarantined quantities in one view; idempotency keys on posting; reversal transactions for posted moves (today corrections are new moves) |
| 6 Receiving | Partial | GRN document, advance shipping notice, over-delivery controls, supplier discrepancy report, delivery note capture |
| 7 WMS | Partial | Zone, cluster and batch picking; route optimisation; bin utilisation and productivity reports; worker mobile mode; cross-docking |
| 8 Barcodes | Partial | EAN/UPC check-digit validation, duplicate detection on import, QR, GS1, bulk generation, RFID |
| 9 Lots and expiry | Mostly there | Configurable alert thresholds (180/90/60/30/7), recall management, expiry discounts, supplier return workflow, blocking expired sales needs a dedicated test |
| 10 Forecasting | Partial | EOQ, seasonality, exponential smoothing, forecast accuracy, confidence |
| 11 Counting | Partial | Blind counts, ABC-based schedules, recount requests, count lines that match (for accuracy %), high-value second approval |
| 12 Transfers | Partial | Request/approval/reservation stages, partial receipt with discrepancy, intercompany |
| 13 Returns and damage | Partial | Return authorisation, damage report with cost centre and disposal approval, supplier credit-note tracking |
| 14 Valuation | Partial | FIFO layers, goods-received-not-invoiced clearing account, valuation report by method |
| 15 Procurement | Mostly there | Alternative suppliers ranking, supplier lead-time history report |
| 16 Sales/POS | Partial | Backorders, partial fulfilment, configurable negative-stock policy per location |
| 17 Reports | Partial | Aging, turnover and DIO by product, fill rate, stockout rate, scheduled reports, custom builder |
| 18 AI assistant | Partial | Natural-language inventory questions (the Render AI planners exist but are not wired to inventory Q&A) |
| 19 Roles | Partial | Inventory-specific roles (storekeeper, receiving officer, stock controller), approval limits for adjustments, segregation of duties on adjustments |
| 20 Workflow engine | Partial | Trigger/condition/action builder; today rules are fixed in code |
| 21 Mobile | Missing | Worker mode, offline capture queue with duplicate protection |
| 22 Security/performance | Mostly there | Idempotency, rate limiting on APIs, load tests at 100k/day (device limits documented) |

## 3. Honest constraints
- This is a single-file browser app with a generic `records` table, not a relational schema of 35 tables. The spec's "relational integrity" items (stock-movement lines, reservations, cost layers) would be built as new collections with SQL checks, not new tables per entity, unless the data is moved to a server database.
- Native Android/iOS apps and RFID middleware are out of scope for a single HTML file; a mobile web mode with camera scanning is realistic.
- Machine-learning forecasting needs history; statistical methods (moving average, exponential smoothing, seasonality) are realistic first.
- Beating Odoo 18 must be shown by tests and benchmarks, not claimed.

## 4. Build plan (each phase tested before the next)
1. **Product master (DONE Dec 15: brand, manufacturer, type, description, image link, extra barcodes with units, pack names and barcodes, EAN/UPC check digits, duplicate detection and a barcode check report; still open: image upload, a full unit-of-measure conversion table beyond named packs):** brand, manufacturer, type, image, description; multiple barcodes per product and pack with EAN/UPC validation and duplicate detection; unit conversion table.
2. **Locations (DONE Dec 15: zone/aisle/rack/shelf/bin tree with generator, capacity with enforcement on transfers and put-away suggestions, utilisation, consignment owner; open: capacity by volume or weight, location access restrictions):** zone/aisle/rack/bin tree under each warehouse, capacity and bin utilisation, consignment owner field.
3. **Stock engine (DONE Dec 15: ledger check incl. recount vs shown balances, double-posting detection, reversal postings, forecast and quarantine quantities; open: reservations as their own records, cloud-side idempotency keys):** idempotency keys, reversal moves, quarantined and forecast quantities.
4. **Receiving (DONE Dec 15: GRN documents, supplier delivery note/driver/vehicle, reject quantity with reason that never enters stock, over-delivery tolerance, close short, receiving report by supplier; open: advance shipping notices, GRN photos/attachments, expected-date lateness):** GRN, over/under-delivery rules, discrepancy report.
5. **Counting (DONE Dec 15: count sessions with frozen quantities, blind counts, ABC schedule and due list, random sample, recount requests, mandatory reasons, second-person posting above a limit, unlisted items, accuracy KPI; open: scheduled recurring sessions, mobile scanning of counts, attachments/evidence):** blind and ABC counts, recount, second approval above a value limit, accuracy KPI.
6. **Transfers and returns:** request/approve/reserve stages, return authorisation, damage report.
7. **Valuation (DONE):** FIFO layers, GRNI account, valuation by method.
8. **Expiry and recall (DONE):** configurable thresholds, recall workflow, expiry discount rule.
9. **(DONE) Replenishment and forecasting:** EOQ, exponential smoothing, seasonality, accuracy tracking.
10. **(DONE) Reports:** aging, turnover, fill rate, stockout rate, scheduled and custom reports.
11. **(DONE) Roles and workflow:** inventory roles, adjustment approval limits, rule builder.
12. **(DONE) Mobile worker mode and stock questions:** scan, count, move, damage; fixed-question stock Q&A (not an AI model).
