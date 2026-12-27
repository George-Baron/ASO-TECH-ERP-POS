# ASO-TECH SERVICES: buyer pack (update of 22 December 2026)

## 1. What it is
One business system for a trading, warehousing and manufacturing company: point of sale (works offline), sales, purchasing, inventory, deliveries, accounting, HR, CRM, projects, online store and customer portal, a warehouse management layer (WMS) and a manufacturing layer. Web based, runs in a browser or phone, data in Supabase (Postgres), optional always-on server on Render.

## 2. What is new since the last pack
**Warehouse management (10 phases plus the gaps round):** serial and inspection receiving, pallets with SSCC, labels, carrier tracking links, alert inbox with webhook, draft credit notes from returns (manager approval by a second person). Original ten phases: bins and capacity, receiving against purchase orders, put-away, phone scanning with offline queue, wave picking with first-expiry-first-out reservations, packing and dispatch with proof of delivery, cross-dock and replenishment, blind counts with approval, returns and quarantine, a command centre with seven rule-based assistants (off / observe / suggest / auto).

**Manufacturing (5 phases):**
1. Engineering: versioned bills of materials and routings, maker-checker approval, work centres, machines, change control, import of old BOMs as version 1.
2. Planning: production plan, material planning against stock, capacity and schedule.
3. Execution: production orders with frozen BOM and standard cost, issue/return/scrap through the one stock ledger, operations, labour, subcontracting, downtime, finished-goods receipt, completion, closing with variance, reversals, tablet shop-floor page.
4. Quality and control: quality plans, quarantine gate on finished goods (decided by a different person), non-conformances, corrective actions, batch genealogy both ways, cost variance split (usage, price, efficiency, spending, subcontract), maintenance, safety incidents, fifteen automatic control-rule checks.
5. Intelligence: dashboard (OEE estimate, on-time, yield, first-pass quality, scrap, downtime, variance), rule-based alerts, 35 reports with safe CSV, all-factories view, API index.

## 3. Design that matters to a buyer
- **One stock ledger.** Warehouse and manufacturing post stock only through a single server-side database function. No second stock engine, no negative stock, bins only, branch rules.
- **Controls enforced in the database, not the screen:** maker-checker approvals, period lock, audit log on every action including failures, idempotent requests (a repeated request is applied once), roles with least access.
- **Money reconciles:** manufacturing journals (WIP 1260, scrap 5110, variance 5120) are tested to balance, and control rule checks run on the real data.
- **AI is advisory.** Assistants and alerts are rules. They never approve purchases, change approved BOMs, post money, release quarantined stock or override quality.
- **Safe to roll out and back:** additive numbered migrations, each with a tested rollback; feature flags; the original `index.html` is unchanged by the WMS and manufacturing work (checked by hash).
- **Security:** no service-role key in browser code, secret scan on every release, output-escaping scan, SQL hardening checks (pinned search_path, no function open to browsers), branch isolation tested.

## 4. Evidence (automated, local test environment)
- Release gate result: PASS (see `docs/WMS_LAST_GATE_RUN.txt`).
- Server tests against a real Postgres built from the project's own SQL: 117 for core and WMS, 41 for manufacturing, 0 failed.
- The 1,000-unit manufacturing test runs end to end with quality: 950 released, 50 scrapped, exact cost and variance, genealogy both ways, all 15 control rules passing, and a planted bad journal detected.
- Concurrency, crash-recovery, volume and speed tests (for example dashboard 18 ms and alerts 5 ms with 400 extra orders and over 30,000 movements).
- Migration round trip: build, run twice, roll back all files, rebuild.
- Browser tests for the phone page, command centre, manufacturing screen and shop-floor page, plus about 50 browser and SQL test scripts for the main app.

## 5. Honest status (tell a buyer this)
Everything above is **proven on a local test environment**. It is **not yet proven** on the live Supabase project, a live Render server, or real phones and tablets. Before calling it production-proven the owner must: run the SQL files on live Supabase; deploy Render with secrets; run the release checklist with real data including a restore drill; test on at least two real phones/tablets with signal loss; run the real-system checklist.

## 6. Known limits
- Warehouse: no live carrier connections, no email or SMS alerts (webhook only), no direct printer drivers (browser print and ZPL file), no signature capture.
- Manufacturing: standard costing only; OEE is an estimate from reported data (no machine sensing); no supplier quality scoring, statistical process control or calibration; factories are branches, not separate tenants.
- Platform: no standalone/offline-install mode for the whole ERP, no webhooks or API keys for outside parties yet, no statutory payroll rules, report builder is read-only with browser-saved definitions (see REPORT_BUILDER.md), no demand forecasting beyond recent-rate rules, main app is one large file (splitting approved, not done).
- Speed numbers are from a laptop-class database, not Supabase's hosted tiers.

## 7. Where to look
Module register `ERP_MODULE_REGISTER.md`; architecture `ERP_SYSTEM_ARCHITECTURE.md`, `WMS_ARCHITECTURE.md`; WMS evidence `WMS_ACCEPTANCE_REPORT.md`; manufacturing `MFG_PHASE1` to `MFG_PHASE5`; rollback `WMS_ROLLBACK_AND_RUNBOOK.md`, `ERP_ROLLBACK_GUIDE.md`; release `WMS_RELEASE_CHECKLIST.md`; test report `ERP_TESTING_REPORT.md`.
