# Manufacturing Phase 3: execution

Migration: `supabase_mfg_003_execution.sql` (rollback: `supabase_mfg_003_execution_down.sql`). Run it after 001 and 002.
Server: `/mfg/v1/orders…`, `/mfg/v1/downtime…`, `/mfg/v1/wip`. Screens: the **Production orders** tab in `mfg.html`, and the tablet page `shopfloor.html`.

## What it does
- **Production orders** (draft, released, in progress, completed, closed, cancelled). Creating an order needs an approved bill of materials. The BOM version, routing version, components, operations and the **standard cost** are frozen on the order, so later engineering changes never alter an open order.
- **Release is maker-checker.** The person who created an order cannot release it; a manager or admin releases it. Nothing can be issued before release.
- **Material issue, return and scrap** move real stock through the one warehouse engine (`wms_post_move`) and post balanced journals to **1260 Work in Process**. Issues must be components of the order, from a usable location (not quarantine, damaged or dispatch), and not expired lots. Over-issue needs a manager and a reason. Returns must reference what was issued, with a reason.
- **Operations** follow the routing sequence. Starting needs an available machine or work centre; an open stoppage on the work centre blocks the start. Reporting hours posts conversion cost (hours × work-centre rate) and can record named people. Skipping an operation needs a reason.
- **Subcontracting**: send out and receive back with a fee (Dr 1260, Cr 2110).
- **Downtime**: start and end stoppages (planned or unplanned); a machine under stoppage shows as down and is restored when it ends.
- **Finished goods receipt**: stock in at standard unit cost, lot created, product average cost updated, applied labour and overhead from the BOM added to work in process. Needs issued material and a finished operation. More than the ordered quantity needs a manager and a reason. Goods can be received into a quarantine location to wait for a quality check (the quality gate itself is Phase 4).
- **Complete and close**: completion needs every operation finished or skipped. Closing (manager) moves the remaining work-in-process balance to **5120 Production Variance**, writes a summary and freezes the order.
- **Reversals**: hours, subcontract fees and scrap entries can be reversed (manager, with a reason); material is corrected by a return. A reversal references the original and can be done once.
- Reports: work in process by order, downtime by work centre.

## Control rules this phase enforces in the database
Unique transaction numbers; issues reference a released order; returns reference issued quantity; receipts reference a valid open order; balanced journals only; closed accounting periods refuse postings; no negative stock (the warehouse engine refuses); posted entries cannot be edited or deleted (database triggers); closed and cancelled orders are frozen; no closing or completing with open operations; every refusal is audited.

## Worked example (the test uses exactly this)
Order of 1,000 units. Materials 2,000 × 5 + 3,000 × 2 = 16,000. Standard operations 3,037.5 (Press 42.29 h × 60 = 2,537.5; Pack 16.67 h × 30 = 500). BOM labour and overhead 750. Standard total 19,787.5, 19.7875 a unit.
Actual hours 42.5 (2,550) and 16.5 (495). Work in process before close 19,795. Close writes **7.50 unfavourable** to 5120; work in process ends at zero.

## Not in this phase
Quality gate and release of finished goods, batch genealogy reports, CAPA, costing methods other than standard, maintenance, the full 15-rule 1,000-unit certification run: Phase 4. Serial-tracked items are refused with a clear message. The earlier simple Manufacturing screens in `index.html` keep working with their own records.

## Owner steps
Run `supabase_mfg_003_execution.sql` in the Supabase SQL editor (after 001 and 002), upload `mfg.html` and `shopfloor.html`, redeploy the Render server. Open the chart of accounts once and confirm 1260 and 5120 appear.
