# Branch types: Warehouse and Shop

Rule: the warehouse owns put-away. Every other branch is a shop floor.

- **Warehouse branch:** Receiving Bay, Issuing Bay, Dispatch, storage zones and bins, put-away rules and put-away tasks. Nothing changed for it.
- **Shop branch:** one Shop Floor (plus Issuing Bay and Dispatch for deliveries). Goods arrive straight on the Shop Floor and are sellable at once: purchase receipts, transfers from the warehouse, customer returns, stock released from quality hold, finished goods, recall releases. No put-away list, no put-away tasks, and put-away is refused with a message. Adding storage zones or a receiving bay to a shop is refused.

## Setting it
- Settings, "Branch type (this branch)": Shop or Warehouse (administrator only).
- New branch form has a Branch type choice. A new shop gets no Receiving Bay and no zones; a new warehouse gets the full layout and can copy zones.
- **Existing branches are Shop until you set them.** Set your warehouse branch to Warehouse first, otherwise its put-away screens disappear.
- Stock already sitting in an old shop's Receiving Bay shows as "Old stock left in the Receiving Bay" with one button, Move all to Shop Floor.

## Not covered
- (Closed by migration 011, see below.)
- Nothing is deleted: a shop's old zones and bins stay in its list, they are just unused.
- Tested in the browser with test data only. `index.html` changed on purpose, so `docs/WMS_INDEX_BASELINE.sha256` was updated.

## Warehouse server (migration 011)
Run `supabase_wms_011_branch_types.sql` after 001 to 010 (rollback: `_down`). The server reads the same branch type (`kind` on the branch record, set in Settings):
- Receiving (purchase orders, returns put back in stock, accepted inspection goods) goes to the **Shop Floor** of a shop and to the Receiving Bay of a warehouse. A shop that still has an old Receiving Bay uses the Shop Floor for new stock.
- Put-away is refused for a shop (`WMS_NOT_WAREHOUSE`, 409) and its suggestion returns nothing. A refused request does not use up its idempotency key.
- Creating a zone, aisle, rack, shelf, bin, storage or receiving location in a shop is refused. Shop floor, quarantine, issuing and dispatch can still be created.
- Quality-hold release can go to the Shop Floor.
- The put-away assistant ignores shops.
- Branches with no type are shops, so **set your warehouse branch to Warehouse before running 011 in production**, otherwise its receiving and put-away stop working.
- Tested on the local test database only (`test/wms_branchkind.test.mjs`, 9 tests, plus the migration round trip).
