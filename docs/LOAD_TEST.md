# Load test results

Method: `tests/load_test.py` fills the app in a headless Chromium with generated products and stock movements (plus one invoice and one journal for every three movements), saves, reloads, and times the main screens. Warehouse server: a Postgres database with 100,000 products and 1,000,000 movements.
Numbers come from a cloud test machine, not a phone or your PCs, so treat them as relative. **A product barely costs anything; what costs is the number of stock movements kept on one device.** A sale is about 3 movements.

## Browser app (after the fixes below). Times in seconds unless marked ms.
| Products / movements | Start-up | Save everything | Memory | Barcode lookup | Add a sale (stock recount) | Stock tab | Overview tab | Inventory dashboard |
|---|---|---|---|---|---|---|---|---|
| 10,000 / 100,000 | 0.3 | 0.17 | 29 MB | 0.001 ms | 15 ms | 0.26 | 0.20 | 0.10 |
| 66,000 / 500,000 | 1.2 | 0.47 | 151 MB | 0.001 ms | 105 ms | 1.4 | 1.2 | 0.7 |
| 100,000 / 1,000,000 | 2.4 | 1.0 | 295 MB | 0.001 ms | 200 ms | 2.5 | 1.7 | 1.3 |
| 100,000 / 2,000,000 | 5.0 | 2.2 | 590 MB | 0.001 ms | 190 ms | 3.6 | 1.7 | 1.9 |
| 150,000 / 3,000,000 | 9.1 | 3.4 | 885 MB | 0.001 ms | 313 ms | 9.5 | 5.1 | 3.0 |
POS search, product list and product search stay under 0.04 s at every size. Ledger check (a full audit) takes 3 s at 1 million and 10 s at 3 million movements. Memory after using the reports reached 0.8 GB at 1 million and 2.3 GB at 3 million.

## What I found and fixed
1. **Stock tab froze with a big receipt.** The put-away suggestion rebuilt a stock map for every waiting line: 17 s with only 2,000 waiting products, now 0.09 s. The waiting list also shows 100 lines at a time ("Put away all" still handles every line).
2. **Saving failed silently at about 2 million movements.** The browser refused one huge write and the app fell back to an old copy. Large saves are now written in batches and the index is switched last. If a device ever cannot save, it now shows a warning to download a backup. Below about 600 chunks (about 1 million rows) the save is still one all-or-nothing write; above that it is batched, so a power cut in the middle of a very large save could leave a mix of old and new data on that device (the cloud copy is unaffected).
3. **Every sale recounted all movements** (0.7 s at 1 million, 1.6 s at 2 million). The stock index is now updated incrementally, with a test proving it equals a full recount (including after rollbacks, replaced lists, other branches and the all-branches view).
4. **Warehouse server:** every stock check and posting scanned all movements (110 ms and 180 ms at 1 million). Migration 012 adds one index: 3 ms and 4 to 10 ms.

## What this means for your volumes
- **Products: 100,000 to 150,000 are fine.** Scanning and searching are instant.
- **Movements on a device:** comfortable up to about 500,000 on a phone or tablet, about 1 million on a normal PC, usable up to about 2 million on a strong PC (slow reports, 5 s start-up). Beyond that, do not keep it all on one device.
- 100,000 sales a day is about 300,000 movements a day. **A 30-day window would be about 9 million, which no device can hold.** If that volume is one shop, set the device history window to 2 or 3 days (about 1 million) and run older reports from Supabase. If it is spread over many branches, each device only holds its own branch, so it is fine. Please confirm which it is.
- Reports that read everything (Inventory dashboard, ledger check, dashboard tab) get slow above 1 million movements, which is expected; they should be run on a PC.

## Not tested
Supabase itself under 100,000 sales a day (plan size, connection limits), Render with several copies at once, phones and tablets (the numbers above are from a desktop-class machine), cloud sync speed with millions of rows, the online store, accounting reports on millions of journals, and the manufacturing screens.
