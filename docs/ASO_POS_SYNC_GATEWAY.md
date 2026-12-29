# ASO-TECH POS sync gateway

`render-server/erp/pos.js`, routes `/erp/v1/pos/{catalogue,sales,exceptions,exceptions/:id/resolve,summary}`. Client code: `js/11-pos-sessions-sync-boot.js` (`gwOn`, `gwHold`, `gwUpload`, `gwStatus`, `gwToggle`, `gwRelease`). Setting `posGateway` (Administration → Settings, or Settings in the app) — **default OFF**.

## What it does
- **Upload:** tills send batches of up to 100 sales. Each sale is one database transaction and is idempotent on its sale number: sending it again returns the same result, never a second sale.
- **Server decides:** it recomputes cost from the product record, posts stock through `wms_post_move` from the branch's shop location, posts the journals through the ledger (sales, discounts, tax, cash/bank/receivable, cost of sales), and creates a server invoice for credit sales. Gift cards, coupons and loyalty values are checked.
- **Refusals** (the till keeps the sale and shows why): product unknown, bad quantity, lines do not balance, underpaid, bad payment type, wrong branch, duplicate number, no shop location, credit customer missing or unknown, accounting period closed.
- **Exceptions** (accepted, but a manager must review): price differs from the catalogue, negative stock, gross differs, gift card unknown/over/differs, coupon unknown, credit limit exceeded. Each can be resolved with a note (Sales → Till uploads).
- **Held-back sync:** while the gateway is ON, a waiting sale's moves, journals and invoice are held out of the generic sync until the server confirms, then the provisional copies are dropped and the server's are pulled. A sale already synced the old way counts as a duplicate.

## Not covered yet
Refunds of till sales, loyalty point earning through the gateway, tills reading the server catalogue, and locking the POS record types in the database (do that only after live tests; see `ASO_RLS_VERIFICATION_REPORT.md`).

## Tests
`render-server/test/pos.test.mjs` (7 server tests) and `tests/pos_gateway_page_test.py` (real browser against the real gateway). Not run with real tills.
