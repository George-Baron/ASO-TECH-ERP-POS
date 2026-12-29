# ASO-TECH historical data migration

## Policy
Nothing is deleted or rewritten. The generic `records` table stays as the permanent history of everything the browser wrote before a module moved to the server. Server services read and write the same table for module documents, so existing data is visible immediately without a copy.

## What carries over automatically
- Products, partners, invoices, bills, payments, returns, journals, stock moves and the other documents already in `records` are read by the server services as they are.
- Migration 018 adds `company_id` to existing rows (set by the database; default company `MAIN`).
- Stock balances come from `moves`; accounting balances come from `journals`. Both ledgers are unchanged.

## What is new and starts empty
Reservations, adjustment requests, approvals, audit, sign-in history, access limits, cut-over flags, contact details, outbox, plus module records the older app never had (vehicles, trips, tickets with SLA, payroll runs on the server).

## Reconciliation you should run before cutting a module over
1. **Stock:** Inventory (server) → the checks tab (reconcile): compares the movement ledger with product balances and lists differences.
2. **Accounting:** Trial balance must balance (debits equal credits). Compare it with the old screen on the same date.
3. **Receivables and payables:** Reports → Who owes us / Who we owe must equal the receivables control account (1100) and the payables accounts (2100 and the related payable accounts) in the trial balance for the same date. A difference means an old invoice or bill without its journal.
4. **Sales:** Reports → Sales by branch for a past month against the old Sales report.
Write each result and date in the table below.

## Known gaps
- No import of journals from an external system (Accounting extras are open: foreign exchange, analytic accounts, tax returns, old-journal import).
- Payroll journals posted by the old browser screen before the fix went to account 2300, which the gift-card liability also uses; payroll now uses 2310 and 2320. An accountant should review any old payroll journals.
- Moving typed data out of `records` is not needed for correctness and is not planned.

| Date | Check | Old | New | Difference | Signed off by |
|---|---|---|---|---|---|
| (to be filled on the live data) | | | | | |
