# High-volume load test (1,000,000 sales)

Script: `render-server/test/hv_load.sh` (about 15 minutes, local Postgres, not in the release gate).
Data: 1,000,000 sales, 1,000,000 stock movements, 1,000,000 journals with 2 lines each, 10 shops, spread over 30 days (about 33,000 sales per shop per day).

| Step | Time |
|---|---|
| Create the 3,000,000 records | 83 s |
| Copy all of them into the typed monthly tables (backfill) | 594 s (about 5,000 records a second) |
| Build the whole daily summary | 1.5 s |
| Sales by day, 30 days, all shops | 0.22 s |
| Sales by day, one shop | 0.19 s |
| Trial balance, 30 days | 0.22 s |
| Top 20 products, 30 days, from 1,000,000 movements | 0.20 s |
| One product's history, 30 days | 0.04 s |
| Same sales-by-day read straight from `records` (the old way) | 0.70 s |
| 20,000 live sales inserted with the feed on | 2.5 s (about 7,900 a second) |
| 20,000 live sales inserted with the feed off | 0.5 s |
| Nightly job after the test | 10 s |

Correctness: the sales report equals the raw records exactly (1,000,000 sales, 54,499,610 total), and the ledger debits equal the raw journals exactly.

Size: `records` 824 MB, typed tables 498 MB, summary 64 kB (120 rows).

## What this means
- Reports stay under a quarter of a second at this size. Reading `records` directly was still only 0.7 s here, so the summary is not a dramatic win until the data is many times bigger; its real value is that cost stays flat as history grows, and that archived months still report.
- The live feed makes each insert about five times slower (26 microseconds to 127). At 100,000 sales a day per shop that is far below the limit. The limit to watch is Supabase connections and disk, not this trigger.
- First-time copy of old data is the slow step: about 10 minutes per 3,000,000 records. Run it once, outside trading hours.
- The archive step correctly refused: every month in this test is recent (the last two full months cannot be archived).

## Not tested (be honest with the buyer)
- Supabase hosted plans, network latency, many shops writing at the same moment.
- A single day of 1,000,000 sales (this is 1,000,000 over 30 days; throughput numbers above suggest it is fine, but it was not run).
- Baskets with many items per sale, and phones syncing after days offline.
- The browser with this volume on the device: use the history window (keep 1 to 30 days) as described in `HIGH_VOLUME_SYNC.md`.
