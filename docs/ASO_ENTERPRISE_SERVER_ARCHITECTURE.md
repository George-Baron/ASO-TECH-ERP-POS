# ASO-TECH enterprise server architecture

Authoritative. Replaces `ERP_SYSTEM_ARCHITECTURE.md` (marked superseded). Updated 2026-12-29. Everything below was built and tested on a local Postgres; nothing has been run against the live Supabase, Render, Vercel, Paystack, phones or printers (see `ASO_TESTING_AND_ACCEPTANCE.md`).

## The rule
Every department except POS keeps its authoritative data and business rules on the server. The browser shows screens and sends requests; the server decides prices, totals, taxes, stock, approvals and permissions. POS alone keeps a browser queue so it can sell offline, and uploads through a server gateway.

## Parts
| Part | Where | Role |
|---|---|---|
| Web app | `index.html` shell + `js/*.js` (plain scripts, loaded in alphabetical order), served by Vercel or GitHub Pages | Screens only. Talks to Supabase (sign-in, older generic data) and to the Render server. |
| Database and sign-in | Supabase (Postgres + Auth) | Data, row-level security, logins. |
| Business server | `render-server/` (Node) on Render | Four gateways: `/wms/v1` (warehouse), `/mfg/v1` (manufacturing), `/report/v1` (large summary reports), `/erp/v1` (everything else). Also the scheduler (approvals, outbox, AI agents, webhooks). |
| Edge functions | `supabase/functions` | Paystack and AI helpers (owner deploys). |

## Request path (every `/erp/v1` call)
1. The browser sends the Supabase access token. 2. `wms/auth.js` verifies it with Supabase, loads the profile (role, branch, company, active), refuses deactivated or locked users, and loads the person's switched-off modules (`erp_access_deny`). 3. `erp/index.js` refuses a switched-off module, then routes to a service. 4. The service re-checks the role, validates every input, runs one database transaction, writes an audit row (`erp_audit`), and answers in plain words on failure (`WmsError`).

## Single sources of truth
- **Stock:** `records coll='moves'`, written only through the database function `wms_post_move` (12 arguments; row lock, no negative stock unless allowed, idempotency key).
- **Accounting:** `records coll='journals'`, written only through `erp/ledger.js` (`ledger.post`: balanced lines, accounts must exist, period must be open).
- **Document numbers:** `erp_next_number` (one counter per company, branch, key and period; never moves backwards).
- **Approvals:** `erp/approvals.js` (maker–checker; the maker can never approve their own request).
- **Audit:** `erp_audit` (append only; written inside the same transaction as the change).
The older generic table `records(coll,id,data,…)` stays as history and as the store for module data that has no typed table yet. Server services keep their module data in `records` too, scoped by `company_id`.

## Server services (`render-server/erp/`)
`index.js` (routes, `makeErp`), `audit.js`, `approvals.js`, `identity.js`, `documents.js`, `inventory.js`, `products.js`, `procurement.js`, `accounting.js` + `accounting2.js`, `ledger.js`, `sales.js`, `pos.js`, `crm.js`, `hr.js`, `projects.js`, `helpdesk.js`, `logistics.js`, `reports.js`, `admin.js`, `notify.js`, `ai.js`. Warehouse and manufacturing keep their own routers (`wms/`, `mfg/`).

## Modules and their status
See `ASO_SERVER_MIGRATION_REGISTER.md` (authoritative, 19 modules).

## POS
See `ASO_POS_OFFLINE_ARCHITECTURE.md` and `ASO_POS_SYNC_GATEWAY.md`.

## Cut-over
Each module has two screens during the move: the server screens and the older browser tools. Administration → Cut-over hides the older tools for a module, and migration 022 makes the database refuse direct browser writes to that module's own record types. Shared record types (invoices, payments, journals, moves, sales, partners, accounts, returns) stay open until the tills use the gateway everywhere and the older screens are retired.

## Not done / limits
- The server does not itself check that a person finished two-step sign-in; it is asked at sign-in in the app.
- Non-POS screens need a connection to the server; the older browser tools still work offline for modules not yet cut over.
- Live behaviour under real load, real phones and printers is unproven.
