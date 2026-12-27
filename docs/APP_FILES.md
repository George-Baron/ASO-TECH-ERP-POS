# App files (after the split)

`index.html` is now only the page shell. The program itself moved, unchanged, into 11 files in the `js/` folder, loaded in this order:

| File | Holds |
|---|---|
| 01-core.js | helpers, stock and payment caches, password hashing, roles, saving on the device, seed and migration, app shell, sign-in and setup, generic form, dashboard, products, company details on documents, statements, expenses, ledger |
| 02-sales-docs-reports-pos.js | quotations, receipt paper, cloud restore, password reset, sales report, import wizard and opening balances, contacts and loyalty, order forms, purchases, deliveries (pick, load, deliver), POS discounts, customer and vendor returns |
| 03-accounting.js | accounting, periods, currencies, bank reconciliation, ageing, VAT, budgets, fixed assets, custom fields and automations |
| 04-warehouse-transfers.js | lots, expiry, put-away, waves, counts, reorder, landed cost, transfers between branches |
| 05-purchasing-operations-mfg.js | RFQs, vendor price lists, approvals, 3-way match, document export, operations and rules engine, manufacturing, quality, HR and payroll, CRM, companies |
| 06-oversell-projects-history-window.js | oversell control, warehouse task steps, projects, insights, saved views and shortcuts, extra roles, device history window, price rules |
| 07-inventory-stock-overview.js | categories, archive, bulk edit, inventory dashboard, stock overview and stock card, product master (barcodes), warehouse layout, stock engine safeguards, receiving notes |
| 08-counting-receiving.js | counting sessions, transfer requests and reservations, valuation and FIFO layers, supplier claims, expiry actions, demand forecast, online store (ERP side) |
| 09-inventory-reports.js | inventory reports, adjustment approvals, worker (phone) mode, coupons and gift cards, variants, analytic accounts, helpdesk |
| 10-recruitment-portal-store.js | recruitment, restaurant mode, customer and vendor portal, balance sheet and cash flow, barcode labels, supplier price comparison, purchase requests, alerts |
| 11-pos-sessions-sync-boot.js | POS sessions and cash control, split payments, pricing (cost plus markup, pack sizes), settings, users, sync, backup, start-up, cloud sign-in and shared database |

Why it is safe: the files are plain scripts (not modules), so every function and variable is shared exactly as before. Joined in order they are byte for byte the old script. `tests/split_integrity_test.py` checks the order, the offline cache list, that each file parses, that no top-level name is declared twice, and that the app starts without errors.

Uploading: put `index.html`, `sw.js` and the whole `js/` folder on GitHub. If `js/` is missing the app will not start. The offline cache version is now `aso-v2`, so phones pick up the new files on their next online visit.

Rolling back: the previous single-file `index.html` is in git history (commit before "Split index.html").
