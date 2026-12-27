# Manufacturing Phase 4: quality, genealogy, variance, maintenance, safety, control rules

Migration: `supabase_mfg_004_quality.sql` (rollback: `supabase_mfg_004_quality_down.sql`). Run it after 001, 002 and 003.
Server: `/mfg/v1/quality/*`, `/trace`, `/orders/:id/variance`, `/variance`, `/maintenance*`, `/incidents*`, `/control`. Screen: the **Quality & control** tab in `mfg.html`.

## Quality gate on finished goods (rule 12)
- A product with at least one active quality check (a number with limits, or pass/fail) **must be received into a quarantine location**; the receipt opens a pending inspection.
- Only someone with quality rights (new role `quality`, or a manager) can decide, and **never the person who produced the goods** (or sent them to rework).
- Every mandatory check needs a result. Out-of-spec results cannot be accepted, except by a manager with a written reason (a recorded concession).
- Partial release: accept part of the lot; the rest becomes a **non-conformance** (needs a defect description). Accepted stock moves from quarantine to a normal location through the warehouse engine.
- Non-conformance outcomes: **scrap** (stock removed, Dr 5110 / Cr 1200 at standard cost), **rework** (a new inspection by a different person), **use as is** (manager only, with a reason).
- An order cannot be completed while an inspection or non-conformance is open.
- **Corrective and preventive actions**: created from a non-conformance, marked done with a note, **verified by a different person** with quality or manager rights.

## Batch genealogy
`/trace?product=&lot=` works both ways from the posted ledger (so it cannot disagree with it): finished lot → orders → component lots, and component lot → orders → finished lots, plus the lot's inspections.

## Cost variance
`/orders/:id/variance` splits actual against the frozen standard into material usage, material price, labour efficiency, spending, subcontract, standard revaluation, applied overhead and volume, with an "unexplained" line that must be zero. Positive means over standard. Costing method is **standard costing** (average cost of the product still updates on receipt). Other methods are not built.

## Maintenance and safety
Maintenance plans (every N days), maintenance orders (the machine becomes unavailable while one is open and returns to its previous state when finished), a due list with overdue flags, and safety incidents (a major incident can only be closed by a manager).

## The fifteen control rules
`/control` (managers, admins, auditors) tests each rule on the real data and counts violations: unique references; issues reference a released order; returns within issued; receipts reference a valid order; lots on receipts; reproducible standard cost; balanced journals; reversals mirror originals; one stock posting per transaction; no negative stock; locked and independently approved BOMs; quality release; no completion with open operations; audit trail for approvals; posted transactions cannot be deleted.

## The mandatory 1,000-unit test (`mfg_quality.test.mjs`)
One order of 1,000 units with two lots of a component: receipt refused outside quarantine; inspection refused for missing results, out-of-spec results and the producer; 950 released and 50 held with a non-conformance; the 50 scrapped (5110 up by 989.38); corrective action done and verified by a second person; order completed and closed with variance 7.50 (efficiency 12.50 on Press, minus 5.00 on Pack); genealogy traced both ways; every control rule passes; and a planted unbalanced journal is detected.

## Notes for the owner
Run the migration, set quality staff's role to `quality` (the migration allows it on profiles). The old `index.html` Users screen does not list this role yet; set it in Supabase (`update profiles set role='quality' where username='…'`). Upload `mfg.html`, redeploy Render.
## Not built
Supplier quality (incoming inspection of purchased goods), SPC charts, calibration records, statutory safety reporting, costing methods other than standard.
