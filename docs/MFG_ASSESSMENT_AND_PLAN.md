# Manufacturing: implementation assessment and build plan

Written 21 December 2026, before any manufacturing code, as the master prompt requires (section 12). Everything under "What exists" was read from the code in this repository, not assumed.

## 1. What exists today
| Area | Today | Where |
|---|---|---|
| Bill of materials | One level only. Components, output quantity, flat labour and overhead per batch, one active BOM per product, loop check. No versions, no effective dates, no approval, no alternatives, no by-products, no yield or loss allowance, no phantom or multilevel explosion | `index.html` (`boms`, `bomForm`, `bomCycle`, `bomCost`) |
| Manufacturing orders | draft, confirmed, done, cancelled. Sub-orders for short components. Completion takes components from stock (shop floor first, then earliest expiry), posts scrap, posts the finished goods to the receiving bay, one journal (Dr 1200 finished goods, Cr 1200 materials, Cr 5500 production costs applied, Dr 5110 scrap) and updates average cost. All done in the browser in one go | `index.html` (`mfgDone`) |
| Quality | Incoming inspection and NCR for purchases, supplier quality scores, quarantine location. Nothing for in-process or final inspection of production | `index.html` (`qcs`, `ncrs`) |
| Inventory and warehouse | One ledger (`moves`). The WMS (phases 1 to 10) owns warehouse jobs on the server behind flags. Manufacturing move types `mfg-use`, `mfg-scrap`, `mfg-out` are posted by the browser and are not blocked by the ledger flag | `index.html`, `supabase_wms_*.sql` |
| Accounting | Journals, periods, fixed assets and depreciation, budgets, analytic accounts | `index.html` |
| HR | Employees, attendance, leave, pay runs | `index.html` |
| Approvals | Database-enforced approvals exist (W1) | `supabase_approvals.sql` |
| Not present at all | Routing, operations, work centres, machines, calendars, MRP, MPS, scheduling, shop floor, WIP, labour time, downtime, maintenance, packaging orders, subcontracting, batch genealogy, serial products in production, costing variances, safety, documents, engineering changes, manufacturing reports | |

The existing screens work and stay. Nothing is deleted. Existing BOMs and orders are imported, not abandoned (see 4).

## 2. The main decision: where the new manufacturing runs
**Recommended: same pattern as the WMS.** New tables prefixed `mfg_` with the rules in Postgres functions; a Render API under `/mfg/v1/*` using the same sign-in, roles, branch rules, audit and idempotency; new pages (`mfg.html` for the office, `shopfloor.html` for tablets and phones); stock still goes only into the one ledger through the existing `wms_post_move`. The main app gets a link and, where a phase touches it, a small change.

Why: the rules you list (maker-checker approval, no negative stock, no closing with open operations, reproducible cost, balanced journals, no deletion of posted history, versions that running orders keep) must hold even if a browser is offline, edited or buggy. In the browser they are only a promise. On the server they are enforced and testable, as the 117 WMS tests show.

The alternative, extending `index.html` only, is faster to start and keeps one file, but cannot enforce those rules, cannot run MRP over 100,000 products, and keeps the single-device risk. It is not recommended.

## 3. Modules mapped to phases (the prompt's five phases)
| Phase | Prompt modules | Main deliverables | Gate |
|---|---|---|---|
| 1 Foundation and engineering | 2, 3, 4, 9, 13 (register), 24 (basic), roles | Product manufacturing profile and revisions, engineering change request and order, multilevel BOM with versions, effective dates, approval, phantom, alternatives, by-products, yield and loss allowance, explosion, reverse lookup, compare, cost roll-up; routing with operations and versions; plants, lines, work centres, machines, calendars, shifts; manufacturing roles and approval limits; audit. Import of existing BOMs | BOM explosion exact (1,000 units x 2 kg = 2,000 kg plus allowance), version immutability, maker-checker, roll-back test |
| 2 Planning and material | 5, 6, 14, 25, 26, 10 (reservation), 21 | Master schedule, MRP (gross, net, shortages, planned orders, safety stock, lead times, MOQ), capacity planning and finite scheduling with Gantt, material reservation through the WMS reservation engine, requisitions traced to the shortage that caused them (never auto-approved), sales-order demand | MRP hand-calculated cases, capacity conflict cases, no double reservation under load |
| 3 Execution | 7, 8, 10, 11, 15, 16, 17, 18 | Production orders (full lifecycle), release, shop-floor page with scanning, operation start and finish, quantities good, rejected and scrap, material issue and return, backflush, WIP stages, labour and machine time, downtime, packaging orders, subcontracting with company-owned material at the subcontractor | The whole order can run on a tablet; issues need an approved order; no consumption beyond stock |
| 4 Quality, costing, control | 12, 19, 20, 22, 23, 13 (maintenance) | In-process and final inspection, NCR and CAPA, batch release, genealogy forward and backward, recall simulation, finished-goods receipt only after quality clearance, costing (standard, actual, average, FIFO, batch, job, process, activity-based) with variances, balanced journals through controlled posting, maintenance orders, safety register | Accounting and inventory reconciliation; the mandatory 1,000-unit end-to-end scenario |
| 5 Intelligence and enterprise | 1, 27, notifications, reports | Manufacturing dashboard, 30 reports with Excel/CSV/PDF export, rule-based assistants on the same model as the WMS command centre (explained, audited, never approve, release stock, change BOMs or post), alerts, multi-factory and multi-company, standalone mode, integration API, performance and security pass | Release gate, load test, acceptance report |

## 4. How it connects without duplicating anything
- **Products, partners, locations, lots, moves, journals, periods**: the existing records. No second copy.
- **Stock**: only `wms_post_move`. New move types (`mfg-issue`, `mfg-return`, `mfg-wip`, `mfg-output`, `mfg-scrap`, `mfg-subcon`) are added to its rules and to the ledger guard so the browser cannot post them once the manufacturing flag is on. Same idempotency and audit as the WMS.
- **Warehouse**: issue and putaway use WMS bins, reservations and quarantine. Finished goods land in the receiving bay or quarantine, then normal put-away.
- **Accounting**: journals only through one posting function that checks balance, period and reversal reference. No direct journal editing.
- **HR and payroll**: employee records are read for operators, skills and rates. Payroll itself is untouched.
- **Existing BOMs and orders**: a one-time import creates version 1 of each BOM (marked "imported") and keeps old orders readable. Old screens keep working until the new ones are accepted.

## 5. How your 15 control rules are enforced
1 Unique transaction reference: every move carries a reference and an idempotency key. 2 Issue needs an approved order: the issue function checks status. 3 Returns reference the issue: the return function takes the issue line. 4 Receipt references a valid order. 5 Genealogy rows are written in the same transaction as the output. 6 Costing stores every input so a cost can be recomputed. 7 Journals checked for balance before saving. 8 Reversals store the original reference. 9 One key, one posting. 10 No negative stock (existing rule), exceptions need a recorded approval. 11 Approved BOM versions are locked; changes make a new version through approval. 12 Finished goods enter unrestricted stock only after quality release. 13 Closing is refused while mandatory operations are open. 14 Approved records are immutable; edits create versions with an audit entry. 15 No delete on posted transactions; reversals only.

## 6. Honest limits to agree up front
- 27 modules and 20 steps is a programme of several weeks of careful work, not one pass. Each phase ends with passing tests, a regression run of everything before it, and an acceptance note. I will not say "complete" on screens alone.
- **IoT and machine data**: the API will accept readings from real equipment, clearly labelled with their source. No simulated readings are shown as real.
- **AI**: rule-based assistants only (as in the WMS), unless you later choose an outside AI service. They recommend; they cannot approve, release or post.
- **Costing methods**: standard, actual, average, FIFO, batch, job and process are straightforward. Activity-based costing is built as a configurable overhead allocation, not a full ABC study.
- **Statutory and industry compliance** (ISO, food, pharma): the system carries configurable checklists and records; it does not itself certify compliance.
- Everything is tested locally first. Live Supabase, Render and real tablets are the owner's checks, as with the WMS.

## 7. Build-later list (raise after manufacturing is finished)
Buyer pack update (W1 to W7, WMS, manufacturing), report builder (W5), splitting `index.html` into modules (approved), payroll rules (W6, skipped for now), WMS gaps: serial and inspection receiving, pallets, label printing, carrier links, automatic alerts, credit notes from returns.
