# ASO-TECH security and permissions

## Principles
- The server never trusts the browser for permissions, prices, totals, taxes, stock or approval state.
- No service-role key in the browser, `config.js` or the repo. The only place it may live is the Render environment variable `SUPABASE_SERVICE_KEY` (optional, used only to create logins and reset passwords). `python3 scripts/wms_secret_scan.py` scans tracked files in the release gate.
- Every sensitive change is audited (`erp_audit`, append only, inside the same transaction).
- No destructive migrations.

## Identity
Supabase Auth signs people in. The server verifies each token, then loads `profiles` (role, branch, company, active). Deactivated users are refused on all four gateways; locked users are refused on `/erp/v1` with HTTP 423 (5 failures in 15 minutes lock for 15 minutes; administrators can lock and unlock, never themselves). Sign-in history is recorded (`erp_login_event`). Two-step sign-in (authenticator app) is available on the My security page once switched on in Supabase; the app asks for the code at sign-in. See `IDENTITY_SETTINGS.md` for the Supabase switches you must set.

## Roles
16 roles (`ERP_PERMISSION_MATRIX.md` lists what each sees). One role per person. Role checks are repeated inside every server service. The administrator can change roles, branches and contact details in Administration → Users, with these guards: the role and branch must exist; you cannot remove your own or the last administrator; every change is audited.

## Access limits per person
Administration → Access switches a module off for one person. The server refuses that person on the module's routes for `/erp/v1`, `/wms/v1` and `/mfg/v1`, and the menu hides it. Limits can only remove access; they never add access beyond the role.

## Branch and company scope
`company_id` on every record (migration 018) and `branch_id` on branch data. Branch users only receive their own branch in the server reports and lists. Row-level security on `records` limits browser reads and writes by branch and role (`SECURITY_MATRIX.md`, `ASO_RLS_VERIFICATION_REPORT.md`).

## Approvals (maker–checker)
Purchase orders above a limit, stock adjustments, payroll, large refunds and others need a second person. The maker cannot approve their own request; approvals can be delegated; the approval and the action are audited.

## Passwords and secrets
Administration passes new passwords straight to the Supabase login service and never stores or logs them (a test checks the audit log). Minimum 10 characters. Provider keys (email, SMS, model key) are read from the server environment and never returned by any API or shown on screen.

## AI
Agents can only write tasks and purchase requests; a person decides on each suggestion; agents start switched off. They can never post journals, pay, confirm or receive orders, change stock, approve their own work, change permissions or delete audit records. A test reads the agent code and fails if it mentions those tables.

## Known gaps
1. The server does not check that two-step sign-in was completed (the app asks for it).
2. The lock only covers `/erp/v1`; Supabase itself still accepts password guesses (use Supabase rate limits and CAPTCHA).
3. Reads of `records` are limited by branch, not by role, except HR records: a branch cashier could read that branch's journals by querying the database directly. Server-only (`erp_*`) tables are not exposed.
4. Live RLS has not been tested on your database (`ASO_RLS_VERIFICATION_REPORT.md`).
