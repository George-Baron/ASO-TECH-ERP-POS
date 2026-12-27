# Manufacturing Phase 2: planning and material

Phase 2 answers three questions: what must we make and by when, what materials will we be short of, and can the factory actually do it. It plans and suggests. It does not issue material, produce stock or post journals (that is Phase 3), and it never approves a purchase.

## What is in it
- **Demand**: orders, forecasts or manual requests with a due date. Linked demand becomes "planned" when the plan that carries it is approved.
- **Production plan (MPS)**: a list of what to make, how many and by when. Prepared by one person, approved by another. Approval is refused if any product has no approved bill of materials on its due date. After approval nothing can be edited, even from SQL. A single line can be withdrawn if nothing is reserved or scheduled for it.
- **Planning parameters** per product: make or buy (automatic if blank: make when an approved BOM exists), lead days, lot multiple, minimum order, safety stock, supplier.
- **Material planning (MRP)**: explodes every open line of approved plans through all BOM levels (phantoms pass straight through, only the primary alternative is planned).
- **Reservations**: set aside usable stock for a plan line.
- **Scheduling**: places each operation of the approved routing on work-centre days, working backward from the due date.
- **Capacity and rough-cut**: scheduled hours against capacity; hours the approved plan needs against capacity.
- **Calendar**: Saturday and Sunday are off; extra days off (holidays) are added by a manager.

## How MRP works (exact rules)
For each plan line, in due-date order, and for every component below it:
1. Required = line quantity x (planned quantity / BOM output) x (1 + loss %) x (1 + BOM scrap %) x (100 / yield %).
2. Subtract stock reserved for that same plan line, then free stock, then open purchase orders that arrive by the need date.
3. Free stock = on hand outside receiving, dispatch, issuing, quarantine and damaged locations, minus customer reservations, minus manufacturing reservations, minus the product's safety stock.
4. Open purchase order quantity = ordered minus received on confirmed or partly received orders, arriving on the order's `eta` (or its date if there is no eta).
5. What remains is the net requirement. It is raised to the minimum order, then rounded up to the lot multiple. Any extra is kept as surplus and used by later lines in the same run.
6. Release date = need date minus lead time. For made items the lead time is the larger of the lead days and the routing lead time (work plus waiting and moving time, in 8 hour days). A release date before today is marked LATE.
7. Components of a made item are needed on its release date.

Worked example from the tests: RM1 stock 50 usable (30 in receiving and 20 in quarantine do not count), safety 10, lot 25. Need 200: 200 - 40 = 160, rounded to 175, surplus 15. A later need of 20 uses the surplus: 5 left, rounded to 25. RM2: need 300, open PO 100, net 200, minimum order 250.

## Purchase requisitions
"Create purchase requisition" turns the open buy suggestions of a run into ONE requisition with status pending, in the same list the purchasing screen uses. It records the MRP run number; each suggestion records the requisition. It cannot be created twice. A person approves it in purchasing as usual. Suggestions can be dismissed with a reason.

## Scheduling rules
- Backward from the due date, one working day at a time, never above a work centre's hours per day (capacity already used by other active schedules is respected).
- An earlier operation must finish at least one working day before the next one starts, plus extra working days for its waiting and moving time (per 8 hours, rounded up).
- Operations in the same parallel group finish on the same day.
- If the main work centre has machines and none is available (maintenance, breakdown, restricted), the alternative work centre is used with a warning. With no alternative the schedule is refused.
- If the schedule would have to start in the past, it is saved but flagged: the due date cannot be met.

## Controls
| Rule | How |
|---|---|
| Maker is not checker | Plans cannot be approved by their maker (database). |
| Approved plan is immutable | Triggers refuse edits and deletes, even from SQL. |
| No over-reservation | One reservation per product at a time (database lock); 8 simultaneous requests in the test reserved exactly the stock that exists. |
| No double requisition, no double schedule | Refused with a clear message. |
| Repeat safety | MRP run and create calls accept an Idempotency-Key. |
| Audit | Every action and every refused attempt is recorded. |
| Browser access | None; all tables have row level security with no grants. |
| AI and approvals | The planner only suggests. It cannot approve a purchase, release stock or post anything. |

## Roles
`production` and `manager` plan (demand, plans, MRP, reservations, schedules); `manager` and `admin` approve plans and manage the calendar; the view roles from Phase 1 can see everything.

## Set-up (owner)
1. Run `supabase_mfg_002_planning.sql` after `supabase_mfg_001_engineering.sql`.
2. Redeploy Render and upload the new `mfg.html`.
3. In Production plan, save planning parameters for your main materials (lead days, lot size, safety stock, supplier).
4. Record approved routings for products you want scheduled, and put purchase order ETAs on confirmed orders so MRP can count incoming stock on time.
Rollback: `supabase_mfg_002_planning_down.sql` (removes plans, runs, reservations and schedules; requisitions already created stay).

## Honest limits
- Scheduling is by whole days, not hours of the day. A day with capacity left can take part of a job.
- Capacity is per work centre, not multiplied by the number of machines.
- MRP nets over the whole horizon by need date; it does not use weekly buckets.
- Expired lots are not excluded from usable stock. Forecasts are not consumed by orders automatically: demand is turned into plan lines by a person.
- Reservations are soft (a planning claim). Stock is only moved in Phase 3 when materials are issued to a production order.
- Make suggestions are not production orders yet. Phase 3 turns them into orders.
- Tested locally on Postgres with a mocked browser. Not tested: live Supabase, real purchase orders with ETAs, a factory with hundreds of plan lines.
