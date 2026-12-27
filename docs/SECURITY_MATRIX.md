# Security matrix (row-level security and server access)

Probe: `tests/rls_probe.sh`. It signs in as six users (head-office admin, branch manager, two cashiers in different branches, HR officer, deactivated user) and as an anonymous visitor, then tries to read, write and escalate. It ran against the policies **as written in the repository SQL**, in a local database with a Supabase-style `auth.uid()`. **It has not been run against the live Supabase database.** To check the live database, the owner (or an engineer) runs it in `live` mode (see the header of the script) with a connection string for a throwaway test user set, never with real staff accounts.

## Result of the probe (local, policies as written)
| Test | Result |
|---|---|
| Anonymous visitor reads records or profiles | refused |
| Branch 1 cashier reads branch 1 sales | allowed |
| Branch 1 cashier reads a branch 2 sale by exact ID | refused (0 rows) |
| Branch 1 cashier reads branch 2 journals | refused |
| Head office admin reads both branches | allowed |
| Cashier reads employee and payroll records | refused |
| HR officer reads employee records | allowed |
| Deactivated user reads anything | refused |
| Cashier reads other staff profiles | refused (own profile only) |
| Cashier writes a product record (role not allowed) | refused |
| Cashier writes a sale labelled for branch 2 | refused |
| Cashier writes a sale for own branch | allowed |
| Cashier edits a sale so it moves to branch 2 | refused |
| Cashier edits a branch 2 sale | refused (0 rows) |
| Cashier deletes anything | refused |
| Manager changes company settings | refused |
| Admin changes company settings | allowed |
| Cashier makes self admin / gives self all branches / creates an admin profile | refused |

## Known gaps (honest list)
1. **Reads are limited by branch, not by role** (except HR records). A branch cashier can read that branch's journals, bills and costs by querying the database directly. The screens hide them, the database does not. Closing this means a read rule per record type, which each module migration adds as its data moves to typed server tables.
2. **Shared records are readable by every signed-in user** (products with costs, contacts).
3. ~~No company column on `records`~~ **Closed locally by migration 018** (company column, set by the database, read and update policies). Not yet tested on the live database. Server-side writes to `records` (WMS, jobs) still default to the main company.
4. Not tested: manipulated request parameters on the old Supabase direct calls beyond the ID probe above, MFA, password policy, account lockout and login history (these are Supabase Auth settings, not code in this repository).

## Server (`/erp/v1`) access rules, tested in `render-server/test/erp.test.mjs`
Identity is taken only from the Supabase token verified by Supabase plus the `profiles` table. Sent headers such as `x-role`, `x-company` and `x-user` are ignored; a head-office user may choose a branch with `x-branch` only if it is a real branch. Inactive users get 403. The audit table is append-only (updates, deletes and truncate are refused) and is not readable or writable by browser roles. Another company's audit events are never returned.

## Approvals and notifications (migration 015)
The six new tables have RLS enabled and all privileges revoked from `anon` and `authenticated`; only the Render server (database owner role) reads or writes them. The approval history table refuses update and delete (tested). Company and branch limits are applied in the server code and tested (other company sees nothing, other-branch manager cannot see or decide). These tables are not yet in `tests/rls_probe.sh`.

## Documents (migration 017) and company scope (018)
`erp_document` has RLS enabled with all privileges revoked from `anon` and `authenticated`; access only through `/erp/v1/documents`, which applies company and branch rules and makes HR and payroll files administrator-only. Migration 018 adds `records.company_id` with a trigger that sets it from the signed-in user's profile (the browser cannot choose or change it). RLS probe: 7 new company checks, all pass locally.
