# Stock overview (Inventory, Overview tab)

A read-only reference screen. It never changes stock.

**By product:** SKU, product, category, on hand, reserved (open delivery orders), available, incoming (open purchase orders, not yet received), quarantine, value at cost, status flags, and where the stock is (location and quantity).
**By location and lot:** one row per branch, location, product and lot or serial, with expiry date, quantity, value and status.

**Filters:** search (product, SKU, barcode, lot, location), branch (for users who can see all branches), location, category, status (Low, Out of stock, Negative, Over max, Quarantine, Damaged, Expired, Expiring soon, No flags).
**Export CSV:** exports every row of the current view, not just the 300 shown. Text that starts with = + - or @ is neutralised so it cannot run as a spreadsheet formula. Value columns appear only for people allowed to see cost.
**Check balances:** lists negative balances (location and lot), lot-tracked stock with no lot number, movements at an unknown location, movements booked to another branch than their location, and movements for an unknown product. For stock-versus-books use Inventory dashboard, Ledger check.

Limits: reserved and incoming are per product for the chosen branch, not per location. Locations have no zone or aisle field, so it shows the location name and type. Large lists show 300 rows at a time. Tested in the browser with test data only (tests/stock_overview_test.py, part of the release gate).

## Stock card (period) view
Pick a From and To date. For each product it shows opening stock, then what moved by kind (purchases, sold or delivered, customer returns, returned to supplier, transfers net, adjustments including damage and expiry, quality scrap, reversals, opening entries, other) and closing stock.
Example: purchase 25, sold 5, damage 5, expired 2, transfer out 1, customer return 2 gives closing 14 (a return to the supplier instead of the customer return would give 10).

**Checks per product:** closing equals the sum of all movements to that date; when the end date is today, closing equals the stock shown by place and the lot balances; negative closing stock is flagged. A product with a problem is listed first with the reason.
**Totals:** closing value at cost against the inventory account (1200) in the books to the same date, and the difference. Costs that changed since purchase make a small difference normal; a large one should be reviewed with the Ledger check.
**Movements with no valid date** are counted, left out, and flagged, since they cannot be placed in a period.
**Limits:** damage and expiry are not separate kinds in the app, they are adjustments, so they share one column. Transfers show net: moves between places in the same branch cancel out, a transfer to another branch shows as minus. The books figure is per branch or all branches, not per product. CSV export includes every row; negative numbers stay numbers.
Fix made along the way: the Overview CSV export turned negative numbers into text; numbers now export as numbers.
