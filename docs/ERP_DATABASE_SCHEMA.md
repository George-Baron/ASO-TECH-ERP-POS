> **Superseded (2026-12-29).** It lists only the early additive changes. The authoritative document is [ASO_DATABASE_ARCHITECTURE.md](ASO_DATABASE_ARCHITECTURE.md). This file is kept as history and may be out of date.

# Database structure

Nothing was removed or renamed. Changes are additive.

## Existing tables

- `profiles`: one row per login (`id`, `username`, `name`, `role`, `branch_id`, `active`). Roles: admin, manager, purchasing, warehouse, sales, accounts.
- `records`: `(coll, id, data jsonb, u, updated_at, branch_id)`. Every business record lives here, keyed by collection name.

## Collections added in this expansion

| Collection | Purpose |
|---|---|
| `xfers` | Branch transfers |
| `quotes` | Quotations |
| `preqs` | Purchase requests |
| `tasks` | Tasks and approvals work items |
| `opsruns` | Operations engine run history |

They need no SQL change: the generic `records` table and its policies already cover any collection name.

## Functions and policies added by `supabase_batch3.sql`

- `admin_set_password(...)` (security definer, administrators only)
- `my_role()`, `role_may_write(coll)`
- Insert and update policies that apply branch and role rules
- `records_guard` update: journals, stock movements and audit are locked
- `records_no_delete` trigger: blocks deletes

## Design limits

- Business data is JSON in one table. This is simple and flexible but cannot be indexed or aggregated per field. Heavy reports run in the browser.
- Moving complex data (journals, stock movements) to dedicated relational tables is the right step for scale. It needs a migration with rollback, and was not done here.

## Phase 3 and 4 collections (all stored in the generic `records` table)
`boms`, `mos`, `qcs`, `ncrs`, `employees`, `attend`, `leaves`, `payruns` (HR collections readable only by admin and manager), `leads`, `comms`, `companies`, `devices`, `wtasks`, `projects`, `ptime`, `pcosts`, `saved`. New tables: `api_keys`, `webhooks`, `webhook_deliveries`, `ai_runs`, `ai_config`. See `supabase_phase3.sql`.
