# Shared foundation: status against section 7.8 acceptance criteria

Slices 1 to 4 are built. This is still a start, not the whole foundation.

| Criterion | Status |
|---|---|
| Authentication works through the main frontend | Done for the server connection: the app signs in to Supabase, and the server verifies that token (`js/00-api.js`, `/erp/v1/me`). Tested with a real server and browser using a stub for Supabase's token check; **not tested against live Supabase.** |
| Server-side permissions work | Started: role checks on audit and numbering. The full permission model per module comes with each module migration. |
| Company and branch scoping | **Done for the old records too (migration 018):** `records.company_id`, set by the database from the user's profile, cannot be changed by a browser user, and read and update policies require the same company. Tested with the RLS probe (7 checks). With one company nothing changes. The server's own writes use the default company until each module moves. |
| RLS has been tested | Tested locally against the repository policies (24 probes pass, 3 gaps listed). Not tested on the live database. |
| Audit events are created | Done for the gateway (append-only table, `audit()` service). Existing modules do not write to it yet. |
| Approval workflows | **Built (slice 2), tested locally** (17 server tests, 12 browser checks): policies by module, entity, amount range and branch; sequential levels with approval limits; parallel steps with required counts; delegation; separation of duties; reject with reason, cancel, resubmit (new version); expiry and escalation by background job; append-only history; every action audited. **No business module calls it yet.** Each module will submit with a server-computed amount when it is migrated. |
| Notifications | **In-app built** (`erp_notification`, count, mark read, Inbox page). Email, SMS and push are not built: they need provider accounts, and nothing will claim delivery without the provider's confirmation. |
| Document numbering | Done (`/numbering/next`). Modules do not use it yet. |
| Attachments and documents | **Built (slice 4), tested locally** (5 server tests): upload, list, download, remove on any record; allowed types only, content check, 5 MB cap, company and branch rules, HR and payroll files administrator-only, downloads of those audited, safe download headers. Files are kept in the database for now (Supabase Storage later, same API). No screen yet: modules will add attach buttons as they migrate. |
| Identity extras | **Partly built (slice 3):** sign-in history, automatic and manual lock (enforced on the `/erp/v1`, WMS, manufacturing and report APIs), admin panel. **Not built:** MFA screen, session list, server-side password policy. Settings to switch on in Supabase: `docs/IDENTITY_SETTINGS.md`. |
| Existing WMS and manufacturing tests still pass | Yes (release gate). |
| Existing permission behaviour not broken | Yes (all existing browser and server tests pass). |

## Next slices
2. Done: approval workflow engine and in-app notifications.
3. Done in part: sign-in history and lock on all server APIs. Still to do: MFA screen, session list.
4. Done: document storage service, company scope on the old records (migrations 017 and 018).

Still open before Inventory (section 7.8): reads on old records are limited by branch, not by role (needs each module to move first, see the security matrix), MFA and session list, email/SMS channels, and a live RLS test.
4. Document storage service.
5. Company scope on the old records and read rules by role (closes the gaps in `SECURITY_MATRIX.md`).
