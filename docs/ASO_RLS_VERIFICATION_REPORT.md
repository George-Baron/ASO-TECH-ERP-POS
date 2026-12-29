# ASO-TECH row-level security verification report

Status: **verified locally only. Not verified on your live Supabase database.** Nothing in this report may be read as a production-readiness claim.

## What was tested locally
`tests/rls_probe.sh` builds a throwaway Postgres with the project's SQL and signs in as: head-office admin, branch manager, two cashiers (different branches), HR officer, a deactivated user, and an anonymous visitor. Result: 18 of 18 checks as expected (full table in `SECURITY_MATRIX.md`): anonymous reads refused; a cashier reads only own-branch sales; cross-branch reads and writes refused; cashiers cannot read HR or payroll records, write products, delete anything, or make themselves administrators; deactivated users read nothing; only the administrator changes company settings.

## Added since
- Migration 018: company scope on `records` (read and update policies).
- Migration 021: server-only tables (`erp_access_deny`, `erp_cutover`, `erp_contact`, `erp_outbox`) have row-level security on and no grants to `anon` or `authenticated`. Same for earlier `erp_*` tables.
- Migration 022: three restrictive policies on `records` (insert, update, delete) that refuse browser writes to a cut-over module's own record types. Tested by `render-server/test/cutover_lock.test.mjs`: blocked after cut-over, reads still allowed, other modules and shared collections unaffected, server role unaffected, reverting reopens the module.

## Known gaps (from the probe, unchanged)
1. Reads are limited by branch, not by role (except HR records).
2. Shared records (products with costs, contacts) are readable by every signed-in user.
3. Server-side writes to `records` use the server's own database role and bypass these policies by design; the services enforce roles themselves.

## What you must run on the live database
1. `LIVE="<connection string>" bash tests/rls_probe.sh live` (read the safety notes at the top of the script; use a read-only test setup; never paste the string in chat).
2. Settings → Check database setup in the app: every line must show Done.
3. After the tills use the upload gateway everywhere, lock the POS record types the same way as migration 022 (a later step; do not do it earlier or tills stop syncing).
Record the date, the result of each probe line and who ran it at the bottom of this file.

| Date | Run by | Result | Notes |
|---|---|---|---|
| (not yet run live) | | | |
