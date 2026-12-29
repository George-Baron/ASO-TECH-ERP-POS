# ASO-TECH versus Odoo 18: competitive gap analysis

**ASO-TECH does not yet surpass Odoo 18, and this file does not claim it.** It records where ASO-TECH stands, with the evidence level for each capability. Odoo statements come from general product knowledge of Odoo 18's standard apps, not from a side-by-side run on the same data; a like-for-like workflow trial is still to be done with the buyer.

Scale: **Missing** (nothing) · **Partial** (some workflows) · **Implemented** (code and screen exist) · **Tested** (automated tests passed on a local database) · **Production-validated** (a person ran it on the live system with recorded evidence — none yet). A table or screen alone is not "Implemented".

| Capability | ASO-TECH today | Evidence / main gap | Odoo 18 reference point |
|---|---|---|---|
| Functional coverage | Partial | 19-module register; 14 modules server-built; leftovers listed in the register | Broad app catalogue, Studio, many localisations |
| Inventory | Tested | one stock ledger via `wms_post_move`, lots, FEFO, units, reservations, valuation, reconcile; no serial-number traceability screens beyond lots, no landed costs | Mature: routes, lots/serials, landed costs, multi-step |
| Warehouse | Tested | ~108 routes, put-away, wave/pick/pack, replenishment, counting, scan flows; label/carrier integrations missing | Strong standard WMS features |
| Procurement | Tested | requests, orders with approval, three-way match, vendor returns; no vendor claims, import/export, email/PDF | RFQ, blanket orders, vendor pricelists, EDI add-ons |
| Accounting | Tested | double-entry ledger, periods, P&L, balance sheet, bank reconciliation, assets, budgets; no foreign exchange, analytic accounts on server, statutory tax returns, bank feeds | Full accounting, localisations, bank sync (Enterprise) |
| Manufacturing | Tested | BOM versions, routing, planning, shop floor, quality, costing, intelligence; no subcontracting, MPS lines UI, PLM | MRP, work centres, subcontracting, PLM (Enterprise) |
| Quality | Tested | plans, inspections, NCR, CAPA inside manufacturing | Quality app (Enterprise) |
| Sales | Tested | quotations, delivery, invoices, returns, credit notes, price rules, coupons, recurring; no email of quotations, e-signature | Quotation builder, e-sign, subscriptions |
| CRM | Implemented | leads, pipeline, contacts, assignment (tested server-side); no activities scheduling, lead scoring, email integration | Pipeline, activities, scoring, mail gateway |
| POS | Tested (local) | offline selling, upload gateway, exceptions, gift cards, coupons; till refunds and points via gateway pending; not tested on real hardware | Restaurant/retail, IoT box, many payment terminals |
| HR | Tested | employees, attendance, leave with approval; recruitment still browser-side | Employees, time off, recruitment, appraisals |
| Payroll | Tested | server-calculated, maker–checker, month lock, journals; no statutory rules (skipped by decision), no payslip PDF/email | Localised payroll rules (Enterprise) |
| Projects | Tested | projects, tasks, time, costs; no Gantt | Gantt, timesheets, billing |
| Helpdesk | Tested | tickets, SLA, report; no email-to-ticket | Helpdesk with channels (Enterprise) |
| E-commerce | Implemented | storefront, orders into sales, Paystack functions; not live tested | Website/eCommerce builder |
| Logistics | Tested | vehicles, trips, fuel, delivered stops post the delivery; no GPS or route optimisation | Delivery carriers, fleet |
| Reporting | Tested | live ageing, sales by product/customer/branch, cash, key figures, large-report engine, report builder; no scheduled or exported (PDF/CSV) reports on the server screens | Dashboards, pivots, spreadsheet BI |
| AI | Implemented | five guarded agents, human decision on every suggestion; no chat assistant | AI features arriving in 17/18 |
| Security | Tested | server-side checks, RLS probe (local), audit, approvals, locks, per-person module limits, MFA screen; live RLS untested; server does not enforce MFA | Access rights, record rules, MFA, audit |
| Workflow flexibility | Partial | approval policies are configurable; no visual workflow/automation builder | Studio, automated actions |
| Integration | Partial | API, webhooks, Paystack, email/SMS queue; no connector library, no bank feeds | Large integration ecosystem |
| Performance | Tested (local) | 1,000,000-sale load test, summary tables, indexes; no live load test | Proven at scale (hosted) |
| Usability | Partial | one menu entry per module, plain-language errors; no formal usability study; screens are generic tables for several modules | Polished UI |
| Extensibility | Partial | plain JS, documented API, webhooks; no module/plugin system | Module framework, Studio |
| Administration | Tested | users, access limits, branches, numbering, settings, cut-over, outbox, audit; multi-company UI limited | Settings, multi-company, user groups |

## Where ASO-TECH is already strong (arguable, not proven against Odoo)
Offline-first POS with a verified upload gateway and exception review; one stock ledger and one accounting ledger with every module posting through them; maker–checker and audit built into money flows; low-cost hosting (Vercel + Supabase + Render).

## To earn "surpass"
Production-validate every row to at least Tested on live data, close the gaps above, run like-for-like workflows with the buyer (purchase-to-pay, order-to-cash, make-to-stock, month-end close, a busy POS day) and record timings and defects here.
