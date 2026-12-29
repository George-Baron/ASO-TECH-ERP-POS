# ASO-TECH database architecture

Postgres on Supabase. All changes are additive; every migration from 001 has a `_down` file. Verified locally by `render-server/test/wms_migrations.sh` (build, run twice, roll back 022 to 001, rebuild).

## Layers
1. **Base** (`supabase_setup.sql`, `supabase_batch3.sql`, `supabase_phase3.sql`, `supabase_roles.sql`, `supabase_grants.sql`, `supabase_ecommerce.sql`, `supabase_modules2.sql`, `supabase_recruit.sql`, `supabase_approvals.sql`, `supabase_version.sql`): `profiles`, generic `records(coll, id, data jsonb, u, branch_id, company_id)`, webhooks, API keys, AI tables, e-commerce, roles and policies.
2. **Warehouse** (`supabase_wms_001` to `013`): `wms_*` tables (31) for locations, receiving, picking, packing, replenishment, counting, command centre, branch types, indexes, growth (summary tables `gr_*`).
3. **Manufacturing** (`supabase_mfg_001` to `005`): `mfg_*` tables (38) for engineering, planning, execution, quality, intelligence.
4. **Enterprise foundation** (`supabase_wms_014` to `022`): see below.

## Enterprise migrations
| No. | File | Adds |
|---|---|---|
| 014 | `foundation` | `erp_company`, `erp_audit`, `erp_sequence` + `erp_next_number`, `erp_idempotency` |
| 015 | `approvals` | `erp_approval_policy`, `_step`, `_request`, `_action`, `erp_delegation`, `erp_notification` |
| 016 | `identity` | `erp_login_event`, `erp_user_lock` |
| 017 | `documents` | `erp_document` (file metadata) |
| 018 | `company_scope` | `company_id` on `records`, set by the database; read and update policies |
| 019 | `inventory` | `erp_stock_reservation`, `erp_stock_adjustment` |
| 020 | `products` | `erp_price_history` (lots, conversions and units live in `records`) |
| 021 | `admin` | `erp_access_deny`, `erp_cutover`, `erp_contact`, `erp_outbox` |
| 022 | `cutover_lock` | `erp_coll_module`, `erp_coll_locked`, restrictive policies on `records` |

## Typed tables vs `records`
Warehouse and manufacturing use typed tables. Procurement, accounting, sales, POS, CRM, HR, projects, helpdesk and logistics keep their documents as JSON in `records` (collection name = record type), scoped by `company_id` and `branch_id`, written only by the server services. A typed-table conversion of these is a later optimisation, not a requirement for correctness. The ledgers (moves, journals) are the two collections with strict write paths.

## Integrity rules enforced in the database
- `wms_post_move` locks the stock row, refuses negative stock unless allowed, and is idempotent per key.
- `erp_next_number` locks the counter row; the Administration screen can only move a counter forward.
- Unique `(coll, id)` on `records`; unique idempotency keys.
- Server-only tables (`erp_*`) have row-level security on and no grants to `anon` or `authenticated`.

## Indexing and growth
Migration 012 (indexes) and 013 (growth): summary tables `gr_*` for reports, history window for devices, and a 1,000,000-sale load test (`docs/HIGH_VOLUME_LOAD.md`).

## Not verified
The state of the real Supabase database (which migrations were applied; real policies on `records`) cannot be seen from the build environment. Use the check in Settings → Check database setup and the live RLS probe.
