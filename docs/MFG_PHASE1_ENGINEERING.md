# Manufacturing Phase 1: engineering foundation

What it gives you, how it is protected, and what it does not do yet. Phase 1 holds the engineering data that production, planning and costing will use in later phases. It does not issue materials or produce stock yet; the existing Manufacturing screens keep doing that until Phase 3 replaces them.

## What is in it
- **Product manufacturing profile**: kind (raw, component, intermediate, semi-finished, finished, co-product, by-product), unit, weight, volume, dimensions, instructions, lifecycle (draft, active, obsolete) and revision. A draft can be edited freely. An active or obsolete product changes only through an approved engineering change.
- **Engineering change (ECR/ECO)**: made by one person, approved or rejected by another (never the maker), then implemented, which bumps the product revision. Only whitelisted profile fields can be changed this way.
- **Bill of materials**: versions with output quantity, yield %, scrap %, labour, overhead, start date; lines with quantity, loss %, alternative groups and priorities; co-product and by-product outputs with cost share. Phantom BOMs are expanded in place. Draft, submitted, approved, superseded, rejected. A new draft is a copy of the approved version.
- **Routing**: versions with operations (work centre, alternative work centre, setup, run, wait, move times, labour, skills, tooling, inspection flag), same approval and locking.
- **Work centres and machines**: capacity hours per day, cost per hour, efficiency; machine status (available, maintenance, down, restricted) with a safety restriction note. A machine check says whether a machine can be scheduled.
- **Calculations**: material explosion to raw level, where-used, version comparison, cost roll-up, routing time and cost.
- **Import**: your earlier simple BOMs become version 1 (approved, marked imported). Incomplete ones are skipped and listed. Old records are not touched; running it twice adds nothing.

## Exact formula
Required quantity of a component = line quantity x (target quantity / BOM output quantity) x (1 + line loss %) x (1 + BOM scrap %) x (100 / yield %).
Worked example in the tests: output 10, yield 80 %, scrap 5 %, RM1 2 per 10 with 10 % loss. For 1,000 units: 2 x 100 x 1.10 x 1.05 x 1.25 = 288.75.
Routing time for a quantity: (setup + run x quantity) / (work centre efficiency / 100); cost = time / 60 x cost per hour.

## Controls enforced by the database (not just the screen)
| Rule | How |
|---|---|
| Maker is not checker | Approving your own BOM, routing or change is refused (`MFG_SELF_APPROVAL`). |
| No silent change of approved records | Triggers refuse update or delete of non-draft versions and their lines, even from SQL. |
| No loops | Saving a BOM that would contain its own product, directly or deeper, is refused (`MFG_CYCLE`); depth over 20 is refused. |
| Reason for rejection | Required. |
| Audit | Every create, save, submit, approve, reject and every refused attempt is recorded; the audit table cannot be edited or deleted. |
| Browser access | None. All `mfg_` tables have row level security with no grants; functions are not executable by browsers. The server uses its own connection. |
| Repeat safety | Create calls accept an Idempotency-Key; the same key with the same request returns the first result, with a different request is refused. |

## Roles
`production`: view, edit, submit. `manager`: all including approve and configure. `admin`: everything. `warehouse, inventory, purchasing, purchasing_mgr, accounts, auditor`: view. Others: no access. Only manager and admin see the audit list (auditor too).

## Set-up (owner)
1. Run `supabase_mfg_001_engineering.sql` in the Supabase SQL editor after the WMS files (it uses `wms_next` and `wms_branch_code`).
2. Redeploy the Render server (new `/mfg/v1` routes). No new secrets.
3. Upload `mfg.html` next to `config.js` (uses the same `wms` server address).
4. Sign in as a manager, open Manufacturing engineering, use Import earlier BOMs, then check each imported BOM.
Rollback: `supabase_mfg_001_engineering_down.sql` removes only mfg_ objects (it deletes engineering history, so export first).

## Tested
10 database-backed API tests, a browser test of the screen, and the migration round trip (build, run twice, roll back, re-apply, build on a rebuilt WMS). Not tested: a live Supabase project, real users on tablets, large BOMs with thousands of lines.

## Not in this phase
Planning (MPS, MRP), production orders and shop floor, WIP, quality, genealogy, costing variances, journals, reports, assistants. These are Phases 2 to 5.
