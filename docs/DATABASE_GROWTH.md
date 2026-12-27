# Database growth (migration 013)

Goal: 10 or more shops, each up to 100,000 sales a day, without the database slowing down or the reports timing out.

## What it adds
`records` stays the source of truth and the app is unchanged. Migration 013 adds derived tables that can always be rebuilt from it:

| Table | Holds | Why |
|---|---|---|
| `gr_moves`, `gr_sales`, `gr_journal_lines` | typed columns (day, branch, product, qty, cost, total, account, debit, credit) | split into one partition per month; range scans touch only the months asked for |
| `gr_daily` | one row per day, branch, kind and key | reports read thousands of rows instead of millions |
| `gr_archive` schema | old months detached from the live tables | live tables stay small; nothing is deleted |

## Switching it on (in this order, when the shop is quiet)
1. Run `supabase_wms_013_growth.sql` in the Supabase SQL editor.
2. Copy existing data: run `select gr_backfill(5000);` again and again until it returns 0. About 7,000 rows a second was measured locally; a Supabase plan may be slower. Safe to stop and continue.
3. Run `select gr_enable();` (starts the live feed, then catches up anything missed).
4. Build the summary once: `select gr_refresh_all();`
5. Every night run `select gr_refresh_summary();` (last 2 days) and once a month `select gr_ensure_partitions();`. Supabase can schedule these with pg_cron (Database, Extensions). The Render server will do it for you in step 3 of the build.

If the typed copy ever fails for one record it is written to `gr_log` and the sale still goes through. `select gr_health();` shows sizes, counts, partitions and failures.

## Archive
`select gr_archive_month('2026-01-01');` moves January's partitions out of the live tables. Refused for the current month and the last two full months. `gr_daily` keeps the summary, so old totals stay correct. `select gr_restore_month('2026-01-01');` brings it back, including any late edits. `records` is never touched, so nothing is lost.

## Size guide (measured at 1 million sales, see HIGH_VOLUME_LOAD.md)
- One sale with one item, one stock movement and one two-line journal is 3 records in `records` (824 MB per 1M sales) and 4 typed rows (498 MB per 1M sales, indexes included). Together about 1.3 GB per 1,000,000 sales.
- 10 shops x 100,000 sales a day is 1,000,000 sales a day: about 1.3 GB a day, 40 GB a month, if each sale has one item. A basket of three items is roughly 2.5 times that, so plan for 100 GB a month.
- Plan on the Supabase Large compute or above, a disk of at least 500 GB with auto-grow, and connection pooling. Keep three months live in the typed tables and archive the rest.
- The records table is still written first, so it keeps growing. Before month 3, decide with your buyer's engineers whether to move older `records` to cold storage; this migration deliberately does not delete anything.

## Measured here (local Postgres)
- Backfill: 100,000 moves in 14.7 s.
- Month summary for 100,000 moves: 0.15 s. A report read from the summary: 0.03 s.
- Not measured: Supabase under load, 5 million rows a day, many writers at once.
