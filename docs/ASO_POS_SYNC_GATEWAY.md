# ASO-TECH POS sync gateway

`render-server/erp/pos.js`, routes `/erp/v1/pos/{catalogue,sales,exceptions,exceptions/:id/resolve,summary}`. Client code: `js/11-pos-sessions-sync-boot.js` (`gwOn`, `gwHold`, `gwUpload`, `gwStatus`, `gwToggle`, `gwRelease`). Setting `posGateway` (Administration → Settings, or Settings in the app) — **default OFF**.

## What it does
- **Upload:** tills send batches of up to 100 sales. Each sale is one database transaction and is idempotent on its sale number: sending it again returns the same result, never a second sale.
- **Server decides:** it recomputes cost from the product record, posts stock through `wms_post_move` from the branch's shop location, posts the journals through the ledger (sales, discounts, tax, cash/bank/receivable, cost of sales), and creates a server invoice for credit sales. Gift cards, coupons and loyalty values are checked.
- **Refusals** (the till keeps the sale and shows why): product unknown, bad quantity, lines do not balance, underpaid, bad payment type, wrong branch, duplicate number, no shop location, credit customer missing or unknown, accounting period closed.
- **Exceptions** (accepted, but a manager must review): price differs from the catalogue, negative stock, gross differs, gift card unknown/over/differs, coupon unknown, credit limit exceeded. Each can be resolved with a note (Sales → Till uploads).
- **Held-back sync:** while the gateway is ON, a waiting sale's moves, journals and invoice are held out of the generic sync until the server confirms, then the provisional copies are dropped and the server's are pulled. A sale already synced the old way counts as a duplicate.

## Not covered yet
**Till refunds** (`POST /erp/v1/pos/returns`, up to 100): each return is one transaction, idempotent on the return id. The sale must already be on the server (otherwise "upload the sale first"; the till retries). The server recomputes net, tax and cost from the stored sale lines, refuses more than was sold (counting earlier returns), puts the goods back through `wms_post_move` (resellable only; "inspect" posts no stock and opens an exception; "damaged" writes off), posts 4020/2200/settlement/1100 and the cost reversal, makes a store-credit gift card (it keeps the code the till already printed if free), voids a fully returned coupon, and reverses or restores loyalty points. Above the refund limit without a supervisor name it accepts and opens a `refund_unapproved` exception.
**Loyalty points**: when `loyOn` is true in the shared settings the server writes the earn and redeem rows itself from the stored lines (flagging `points_differ` and `points_overdrawn`); the till holds its own point rows until the server confirms and drops them only when the server says it posted points.
**Till catalogue**: with the gateway ON the till pulls prices, tax, barcodes and shop-floor stock every 10 minutes (and on demand: Sales, Till uploads, Refresh prices); the server value wins; the last copy is kept for offline use.
**Optional lock**: Administration, Cut-over, "Till records lock" (migration 023) stops browsers writing sales, points and till exceptions. Turn it on only when every till uses server upload and you have tested it live; reverting is one click. Not yet verified against live Supabase.

## Tests
`render-server/test/pos.test.mjs` (7 server tests) and `tests/pos_gateway_page_test.py` (real browser against the real gateway). Not run with real tills.
