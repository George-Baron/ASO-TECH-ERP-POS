# Report builder (`reports.html`)

A read-only page. Sign in with the same username and password as the main app. It reads records with **your own sign-in**, so the database's row rules decide what you see (a branch-limited user only sees their branch). It never writes anything (tested: no write request is ever sent).

## What you can do
- Pick a record type: sales, purchase orders, products, customers and suppliers, stock movements, journals, bills, invoices, payments, delivery orders, returns, lots, counts, transfers, quotations, tasks. Users, audit trail, settings and sessions are not offered.
- Filter on any field (is, is not, contains, more than, at least, less than, at most, empty, not empty). Numbers compare as numbers and dates as dates.
- "Look inside": one row per item of a list, for example per sale line.
- Group by any field (dates can be grouped by month) with count, total, average, smallest, largest. Bars show the first total.
- Or list records with the columns you choose. Sort and row limit.
- "Show names instead of codes" replaces product, customer, supplier, branch, account and location codes with their names.
- Ready-made: sales by month, top products sold, sales by customer, purchase orders by supplier.
- Download CSV. Cells starting with `= + - @` are prefixed with `'` so spreadsheets cannot run them.
- Save report definitions on this device, export them as text, import them on another device. Imports are checked and cleaned (unknown record types and operators are dropped).

## Limits (honest)
- It loads up to 100,000 records of one type into the browser, then calculates there. Very large histories on a phone will be slow; use a date filter or a computer. Records older than the device history window are still read from Supabase.
- Saved reports live in the browser on that device only (export to move them). They are not shared between staff.
- No joins between two record types (only the name replacement), no scheduled emails, no charts other than bars.
- Field names are the app's internal names (for example `total`, `custId`, `lines.net`).

## Tests
`tests/reports_page_test.py` (in the release gate): wrong password, allowed types only, exact monthly and per-product totals, names instead of codes, filters, CSV neutralising and exact content, script text shown as text, save/export/import and its cleaning, two-page fetch of 1,500 rows, no write ever sent, expired session, no page errors.
