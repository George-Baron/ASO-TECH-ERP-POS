# ASO-TECH API reference

Index and rules for every API. The per-route tables (who may call, request, response, errors) are kept in `docs/ERP_API_CONTRACT.md` for `/erp/v1`, `docs/WMS_ARCHITECTURE.md` for `/wms/v1`, the `MFG_PHASE*.md` files for `/mfg/v1`, and `docs/SERVER_REPORTS.md` for `/report/v1`. The route tables in the contract are updated in the same change as the code.

## Common rules (all gateways)
- Base address: `server` (or `wms`) in `config.js`, the Render server. Browser client: `js/00-api.js` (`API.get`, `API.post`; paths start with `/`; default version `erp/v1`).
- `Authorization: Bearer <Supabase access token>`. The server verifies it with Supabase and takes user, role, company, branch and switched-off modules from `profiles` and `erp_access_deny`. Nothing about identity or permissions is taken from the request body.
- `X-Request-Id` (8 to 64 letters, digits, `_`, `-`) is optional; it is returned on every response and written to the audit log.
- `Idempotency-Key` on changes: same key and same body returns the first answer (`replayed: true`); same key with a different body is 409 `ERP_IDEMPOTENCY_MISMATCH`. Money-moving routes also de-duplicate on their own document numbers.
- Errors: `{ "error": "<plain words>", "code": "<CODE>", "request_id": "…" }`. Codes are stable (for example `ERP_FORBIDDEN`, `ERP_NOT_FOUND`, `ADM_SELF`, `ACC_PERIOD_CLOSED`, `POS_UNDERPAID`, `AI_FORBIDDEN`).
- Status codes: 400/422 bad input, 401 no or bad token, 403 role or module not allowed, 404 not found, 409 conflict (already done, wrong state), 423 account locked, 429 rate limited (`Retry-After`), 501 needs a server setting (for example `ADM_NO_SERVICE_KEY`), 503 unavailable.
- Rate limit: 240 requests a minute per user per server instance (`ERP_RATE_PER_MINUTE`); 20 a minute per address on sign-in reports.
- CORS: only `WMS_ALLOWED_ORIGIN`.

## `/erp/v1` modules
| Path prefix | Module | Roles (summary) |
|---|---|---|
| `/health`, `/me`, `/staff`, `/cutover` | session, staff list, cut-over flags | any signed-in user |
| `/audit` | audit log | admin, manager, auditor |
| `/numbering` | document numbers | operational roles |
| `/approvals`, `/notifications` | approval engine, in-app notices | by policy; everyone for own notices |
| `/auth` | sign-in history and locks | own history: everyone; all: admin |
| `/documents` | file metadata and download | by record |
| `/inventory`, `/products` | stock availability, reservations, adjustments, valuation, lots, FEFO, units, product master, price history | inventory, warehouse, purchasing, manager, admin |
| `/procurement` | requests, orders, approval, bills with three-way match, vendor returns | purchasing, accounts, manager |
| `/accounting` | chart, journals, reversal, periods, payments, trial balance, P&L, balance sheet, year-end, budgets, fixed assets, bank reconciliation | accounts, manager, admin |
| `/sales` | quotations, delivery orders, invoices, returns, credit notes, price rules, coupons, gift cards, recurring invoices | sales, accounts, manager |
| `/pos` | till upload gateway | cashier, supervisor, sales, manager |
| `/crm` | leads, pipeline, customers, contacts | sales, manager |
| `/hr` | employees, attendance, leave, payroll | hr, manager, admin |
| `/projects`, `/helpdesk`, `/logistics` | projects and tasks, tickets and SLA, vehicles, trips, fuel | by module |
| `/insights` | reports: key figures, ageing, sales by product/customer/branch, cash | admin, manager, accounts (sales reports also sales) |
| `/admin` | users, access, branches, numbering, settings, cut-over, outbox | admin only |
| `/ai` | agents, runs, suggestions | read: admin, manager, auditor; change: admin; decide: admin, manager |

## Other gateways
`/wms/v1` (about 108 routes: locations, receiving, put-away, picking, packing, replenishment, counting, command centre, stock), `/mfg/v1` (about 99 routes: engineering, planning, execution, quality, costing, intelligence), `/report/v1` (summary-table reports for very large histories; needs migration 013), plus the Supabase Edge Functions `api`, `webhook-dispatch`, `paystack-init`, `paystack-webhook`, `ai-agent` (see `ERP_API_AND_WEBHOOKS.md`).

## Versioning
The version is in the path (`erp/v1`). Additive changes keep the version. A breaking change would add `erp/v2` and keep `v1` until the app no longer calls it.
