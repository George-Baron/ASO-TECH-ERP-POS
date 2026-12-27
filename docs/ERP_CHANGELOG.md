# Changelog

Newest first. All changes are additive to the original app.

## Operations expansion (this phase)
- Operations page: command centre, tasks, approvals inbox, inventory intelligence, supplier scores, engine log
- Rules engine with autonomy levels 0 to 3, de-duplication, escalation, run history, audit entries
- Reorder recommendations with reasons, days of cover, stock-out date, branch transfer recommendations, dead and slow stock, ABC, cost-change and duplicate detection
- Supplier performance scoring
- Bell panel now includes tasks due
- New collections: `tasks`, `opsruns`
- Documentation set under `docs/`

## Import and export
- CSV export and import for purchase RFQs and orders, quotations and sales orders (draft delivery orders)

## Purchasing and inventory extras
- Barcode label printing (Code 128), supplier price comparison, purchase requests with approval, alerts panel

## Accounting checks
- Fixed asset disposal cannot be dated before posted depreciation
- Bank reconciliation cannot be finished with a non-zero difference

## Earlier phases
- Sales report with CSV and Excel download
- Phone layout fix
- Credit sales, quotations, receipt paper sizes, cloud restore, password reset, database role security, locked journals
- Statements, expenses, ledger, company details on documents, WhatsApp receipts, daily summary
- Offline sign-in, branch transfers, import wizard and opening balances
- Inventory pricing with pack variants, date-range CSV download and import, pack selection at the POS
- Fixes: bill VAT, discount stacking, return tax and costing; typed POS quantity, delivery cancel, invoice print

## Phase 3 (December 2026)
- Manufacturing: bills of materials, manufacturing orders, sub-orders, scrap, costing
- Quality: receipt inspection with quarantine, non-conformance reports with corrective and preventive action, supplier rejection rate
- HR and payroll: employees, attendance, leave, payroll with second-person verification and journals
- CRM: leads, pipeline, contact history, customer view
- Multi-company: companies over branches, company view and group figures
- `supabase_phase3.sql`: HR data restricted by the database, write limits for new modules, API keys, webhook queue, AI run log and facts function (all additive, safe to run twice)
- `supabase/functions`: `api`, `webhook-dispatch`, `ai-agent` (untested live)
- Receipt flow change: products flagged for inspection now move to QUARANTINE on receipt (others behave exactly as before)

## Phase 4 (December 2026)
- Oversell control: offline device shares, supervisor approval, block or warn policy, repair list, device list
- Warehouse tasks, Projects, Insights dashboards
- Saved views, keyboard shortcuts, command palette
- AI planners: demand, finance, sales and hr added to inventory; autonomy levels 0 to 4 with per-agent switch and daily cap (`ai_config`); validated purchase requests and draft messages; escalation and self-maintenance
- `supabase_phase3.sql`: write limits for new collections, five facts functions, `ai_config`

## Render server
- Added `render-server/`: a Node service for Render with the API, webhook delivery, five AI planners (levels 0-4), a scheduled engine (`ENGINE_LEVEL`) and `/jobs/tick`. The POS never calls it. Setup: `docs/ERP_RENDER_SETUP.md`.
- Fixed during testing: the tick lock now uses one dedicated database connection (a pooled session lock would never have been released).

## More roles and restrictions
- Added 10 roles (Cashier POS only, POS Supervisor, Inventory Manager, Purchasing Manager, Sales Manager, Production & Quality, HR Officer, Delivery Driver, Project User, Auditor read-only). Each role opens its own home screen. Product costs are hidden from roles without cost access. `supabase_roles.sql` adds the same limits to the database.
