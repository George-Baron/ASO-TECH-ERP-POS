> **Superseded (2026-12-29).** It was a gap analysis of the old browser app. The authoritative document is [ASO_SERVER_MIGRATION_REGISTER.md](ASO_SERVER_MIGRATION_REGISTER.md). This file is kept as history and may be out of date.

# ERP module register and gap analysis

Status key: **Working** = built and tested in a browser with demo data. **Needs improvement** = works but below the brief. **Incomplete** = partly built. **Missing** = not built. **Critical risk** = a weakness that matters for a buyer.

Nothing here is based on how a screen looks. Each "Working" line was exercised by an automated browser test (see `ERP_TESTING_REPORT.md`).

## Module 1: Inventory

| Capability | Status | Notes |
|---|---|---|
| Multi-branch, multi-location stock | Working | Stock is a movement ledger by location |
| Lots, expiry, serial tracking | Working | Per product: none, lot or serial |
| Branch transfers with in-transit stock | Working | Send, receive, cancel |
| Counts, adjustments | Working | Cycle counts post adjustment journals |
| Pricing, pack variants, import and export | Working | Cost-plus markups per piece and pack |
| Barcode labels (Code 128) | Working | Roll or A4 sheet |
| Reorder points, replenishment to draft RFQ | Working | |
| Average-cost valuation reconciled to the Inventory account | Working | |
| Reorder recommendations with reasons, days of cover, stock-out date | Working (new) | Rules over the last 60 days of sales |
| Dead stock, slow stock, ABC analysis | Working (new) | |
| Branch-to-branch transfer recommendations | Working (new) | Managers with all-branch view only |
| Unusual cost change and duplicate product detection | Working (new) | |
| FIFO or standard costing choice | Missing | Average cost only |
| Variant attributes | Missing | Use separate products |
| Stock reservations, quarantine and damaged states | Missing | |
| Demand forecasting, seasonality, XYZ analysis | Missing | Only recent-rate rules exist |
| Shrinkage analysis report | Incomplete | Adjustments are recorded; no dedicated report |

## Module 2: Procurement

| Capability | Status | Notes |
|---|---|---|
| Vendors, RFQ, purchase order, approval limit | Working | |
| Partial receiving, goods received | Working | |
| Vendor bills with three-way match | Working | |
| Vendor price lists, price comparison | Working (new) | |
| Purchase requests with approval, one-click RFQ | Working (new) | |
| Vendor returns, credit | Working | |
| Supplier performance score | Working (new) | Fill rate, on-time, price stability |
| Supplier registration, approval, documents | Missing | |
| Multiple quotations per RFQ and side-by-side comparison | Incomplete | Price comparison uses lists and past orders |
| Contracts, risk monitoring, quality inspection on receipt | Missing | |

## Module 3: Warehouse

| Capability | Status | Notes |
|---|---|---|
| Locations, put-away rules, pick lists, waves, load check | Working | |
| Returns and damaged returns | Working | |
| Zone, aisle, rack, bin hierarchy | Incomplete | Flat locations |
| Warehouse task assignment and productivity | Incomplete | Generic tasks exist; not tied to pick or put-away steps |
| Cross-docking, barcode-scan stock moves | Missing | Labels print; scanning does not move stock |

## Module 4: Sales, POS, customers

| Capability | Status | Notes |
|---|---|---|
| POS with sessions, split payments, credit sales, credit limits | Working | |
| Quotations to delivery order to invoice | Working | |
| Returns and refunds with approval limit | Working | |
| Loyalty points | Working | |
| Customer statements, receivables | Working | |
| Sales report by product, any range, Excel and CSV | Working | |
| Promotions, price groups, wallet, commissions | Missing | |
| CRM pipeline, leads, complaints, segmentation | Missing | |

## Module 5: Accounting

| Capability | Status | Notes |
|---|---|---|
| Chart of accounts, double entry, journals | Working | Every posting is balance-checked in tests |
| Trial balance, P&L, balance sheet, ageing, VAT | Working | |
| Bank reconciliation | Working | Cannot finish with a difference |
| Fixed assets and depreciation | Working | Straight line and declining balance, disposal gain or loss |
| Foreign-currency accounts and revaluation | Working | |
| Expenses, statements, ledger, budgets, period close | Working | |
| Posted journals locked | Working | Database rule; corrections by new entry |
| Reversal entries | Missing | No one-click reversal |
| Cash flow statement, cost centres, petty cash, vouchers | Missing | |
| Approval workflow for journals | Missing | |

## Modules 6 to 8: Manufacturing, Quality, HR

| Module | Status |
|---|---|
| Manufacturing (BOMs, work orders, costing) | Missing |
| Quality management (inspection, NCR, CAPA, recall) | Missing. Lot and expiry tracking exist. |
| HR and payroll | Missing |

## Module 9: Tasks and projects

| Capability | Status | Notes |
|---|---|---|
| Tasks with owner, deadline, priority, comments, completion evidence | Working (new) | |
| Escalation of overdue tasks | Working (new) | |
| Management view of delayed work | Working (new) | Command centre |
| Subtasks, dependencies, recurring tasks, attachments, projects | Missing | |

## Parts 4 and 5: AI operations and workflow engine

| Capability | Status | Notes |
|---|---|---|
| Exception detection across stock, receivables, payables, deliveries, transfers, expiry, quotes, costs | Working (new) | 11 rules |
| Tasks assigned to the responsible role, no duplicates, execution ID per run | Working (new) | |
| Autonomy levels 0 to 3 | Working (new) | Level 4 deliberately not built |
| Purchase requests prepared automatically, approved requests turned into draft RFQs | Working (new) | Never confirms or pays |
| Audit log of every automated action | Working (new) | |
| Language-model agents (12 specialised agents) | Missing | The engine is rules, not a model |
| Configurable triggers, conditions and actions designed by the user | Incomplete | Studio automations support notify and set-field only; the engine's rule set is fixed |
| Runs unattended | Missing | There is no server; it runs while a manager is signed in |

## Parts 6 to 12

| Area | Status | Notes |
|---|---|---|
| Dashboards and reports | Needs improvement | Good operational reports; no forecasting or GMROI |
| PDF export | Incomplete | Print to PDF from the browser |
| Multi-company, inter-company | Missing | Multi-branch only |
| Role-based security, branch isolation, locked ledgers | Working | See permission matrix |
| Login history, failed-login monitoring, session management | Missing | |
| Warehouse-level and department-level permissions | Missing | |
| Offline sales, queue, sync, duplicate protection | Working | |
| Two offline devices selling the same last unit | **Critical risk** | Stock can go negative; the engine flags negative stock but does not prevent it |
| Open API, webhooks, payment and logistics integrations | Missing | Needs a server |
| Email and SMS sending | Missing | The app opens the user's own email, SMS or WhatsApp |
| Pagination and server-side reporting | **Critical risk** | The browser holds the whole dataset. Fine for a shop; not for very large histories |
| Responsive layout, global product search, notifications, command centre | Working | |
| Saved filters, keyboard shortcuts, approval inbox | Approval inbox Working (new); the others Missing | |

## Recommended order for the remaining work

1. Close the two critical risks: a stock reservation or oversell check, and a server-side layer (Supabase Edge Functions) for privileged actions and paged reports.
2. Accounting gaps: reversal entries, cash flow statement, journal approval.
3. Quality management and warehouse task steps, because they extend work already in place.
4. HR and payroll, then manufacturing, as separate modules.
5. Integrations and a public API once the server layer exists.

## Phase 3 additions (December 2026)

| Module | Status | What exists | What does not |
|---|---|---|---|
| Manufacturing | Working (tested in the browser) | Bills of materials with several components, multi-level (a component can have its own BOM), cycle check, manufacturing orders, shortage check, "make sub-order", scrap, labour and overhead, finished goods valued at weighted average, balanced journal | Serial-tracked finished goods, work centres and routing, planning from sales demand, by-products |
| Quality | Working (tested) | Products flagged for inspection are held in a QUARANTINE location on receipt, pass or fail with reason, non-conformance reports with cause, corrective and preventive action, scrap write-off journal, supplier rejection rate | Inspection of manufactured goods, sampling plans, certificates |
| HR and payroll | Working (tested) | Employees, daily attendance, leave with overlap check, payroll preparation, verification by a second person, posting, payment journal, CSV | Statutory tax tables (you set flat percentages yourself), payslip printing, bonuses and allowances, loan deductions, employee self-service |
| CRM | Working (tested) | Leads, pipeline with weighted forecast, contact log, follow-up tasks, win creates a customer, customer history and balances | Email or WhatsApp sending from inside the app, lead scoring, campaigns |
| Multi-company | Working (basic) | Companies grouping branches, View selector for a company, per-company and group figures | Separate legal books, separate charts of accounts, inter-company trading and eliminations |
| API | Written, **not tested live** | Read and write REST over hashed API keys, HR and ledger writes blocked | Rate limits, OpenAPI file |
| Webhooks | Written; database side tested, dispatcher **not tested live** | Queue filled by a trigger, HMAC-signed delivery, retries with back-off | |
| AI planners (inventory, demand, finance, sales, hr) | Written, **never run against a real model**; facts functions and guardrails tested | Levels 0 to 4 (observe, suggest, draft, escalate, self-maintain), switched off by default, daily cap, validated answers, cannot touch money or stock | Agents for the remaining areas of the brief (quality, projects, manufacturing); executing money or stock actions is deliberately not built |

| Warehouse task steps | Working (tested) | Put-away, pick, load-check and shop-floor replenishment tasks generated from real stock and orders, claim, barcode or location scan checks, partial quantities, problem reporting, performance tab | Voice or handheld-specific screens, batch picking routes |
| Projects | Working (tested) | Projects with tasks, assignees, time and cost logging, budget against actual, health, timeline chart | Resource calendars, invoicing from a project, posting costs to the accounts |
| Insights (BI) | Working (tested) | Sales, margin, products, categories, customers, branches, payment methods, stock value and cover, dead stock, receivables and payables ageing, CSV downloads | Custom report builder, scheduled report emails |
| Oversell control | Working (tested) | Offline share per device, supervisor approval, block or warn policy, repair list, device list | A true central reservation: two devices that are both offline can still each sell their share |
| Saved views, shortcuts, command palette | Working (tested) | Save and share filter sets per page, Ctrl+K, g-then-letter navigation, help | |

Still open from the brief: a server-side layer for very large data, and a central stock reservation that works without a connection.

| Render server (API, webhooks, AI planners, engine) | `render-server/` | Built, tested locally (13 tests). Not run on a real Render account. |

| Roles and restrictions (16 roles) | `ROLES` in index.html, `supabase_roles.sql` | Built, tested locally. Not tested on a live project. |
