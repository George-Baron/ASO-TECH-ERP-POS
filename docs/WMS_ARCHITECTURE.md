# ASO-TECH WMS: architecture and Phase 1 (foundation)

Approved decisions (Dec 19, 2026)
1. Warehouse operations (receive, put-away, reserve, pick, pack, dispatch, count, adjust, return) are posted only by the server, module by module, behind database flags. POS sales keep posting on the till and reconcile when synced.
2. `moves` (stored in `records`, coll `moves`) stays the single stock ledger. New `wms_` tables hold only what the ledger cannot: flags, idempotency keys, audit, and later reservations, scans, packages, ASN and commands. There is no second stock table.
3. The WMS API lives on the Render server (`/wms/v1/*`). It connects to the database directly, so every rule is checked in the server and again in the database function.
4. New WMS code lives in separate files. Old screens in `index.html` move only when a phase touches them.

## What Phase 1 added
| Piece | File |
|---|---|
| Database foundation | `supabase_wms_001_foundation.sql` (rollback: `..._down.sql`) |
| Posting function `wms_post_move` | same file; executable only by the server connection |
| Browser guard `wms_ledger_guard` | same file; does nothing until flag `ledger` is ON |
| API router, auth, services, repository, barcode | `render-server/wms/*.js` |
| Tests | `render-server/test/wms.test.mjs` (13 tests, real local Postgres) |

Layers: router (HTTP) -> auth middleware (Supabase token verified by Supabase; role, branch, active read from `profiles`) -> services (permission, flag, audit, idempotency) -> repository (the only SQL) -> `wms_post_move` (locks, rules, ledger row, audit, in one transaction).

## Rules enforced inside the database function
Idempotency key (a retry returns the first result), non-zero quantity, known move type, existing and live location, bins only (no zone/aisle/rack/shelf), same branch, existing product, per product+bin+lot lock so two people cannot take the same last unit, no negative stock. Failed attempts are written to `wms_audit` by the server; successful ones inside the same transaction.

## API (all need `Authorization: Bearer <Supabase access token>` except health)
- `GET /wms/v1/health`
- `GET /wms/v1/flags`, `POST /wms/v1/flags/<module>` `{enabled}` (admin only)
- `POST /wms/v1/moves` with header `Idempotency-Key` and body `{type, product, loc, qty, ref?, lot?, cost?}`
- `GET /wms/v1/stock?product=&loc=`, `GET /wms/v1/stock/reconcile`, `GET /wms/v1/available/<product>`
- `POST /wms/v1/scan` `{code}` (GS1-128, EAN/UPC check digits, plain text), `GET /wms/v1/audit` (admin, manager)
Errors: `{error, code}` with codes such as `WMS_NEGATIVE` (409), `WMS_CONTAINER` (422), `WMS_FORBIDDEN` (403).

## Server settings (Render)
`DATABASE_URL` (already a secret), `SUPABASE_URL` and `SUPABASE_ANON_KEY` (public values), optional `WMS_ALLOWED_ORIGIN` (your site address). Never put the service_role key anywhere. Use an always-on paid plan for live use, because a sleeping server makes the first scan slow.

## Switching on, and off
Apply `supabase_wms_001_foundation.sql` after files 01-10. All flags start OFF and the app behaves exactly as before. Turning `ledger` ON stops browsers inserting receipt, transfer, adjust, pick, delivery, load, return and vreturn moves; the old screens for these must be switched to the API first (a later phase does this screen by screen). To go back: set the flag OFF (instant), or run the down file (ledger rows already written remain).

## Phase 2: warehouse and location management
Files: `supabase_wms_002_locations.sql` (+ down), tests `render-server/test/wms_locations.test.mjs` (10 tests). Run 002 after 001 and never re-run 001 afterwards (it would replace the posting function with the older one).
- Locations stay in the existing `locations` records, so every old screen keeps reading them.
- Server functions `wms_location_save` and `wms_location_retire` enforce: name 1-60 chars, known type, parent must be a zone/aisle/rack/shelf in the same branch, a level may only sit deeper than its parent, no loops, no duplicate name under one parent (any letter case), unique barcode, capacity not below current stock, type frozen once stock history exists. Retire (soft delete) is refused while stock is present, live children exist, or the location is a system one (receiving, dispatch, issuing, quarantine, shop).
- Blocking: a blocked bin accepts no stock in but can still be emptied. Capacity: posting that would exceed it is refused (units, whole location).
- Who: structure (create, edit, retire) needs `settings.edit` (administrator, as in the app today); block/unblock needs `putaway.edit` (manager, warehouse).
- Head office users (profile branch `ALL`) send an `x-branch` header with the branch id; the server checks it is a real branch. Branch users are fixed to their own branch.
- Endpoints: `GET /wms/v1/locations` (with on-hand and item count), `POST /wms/v1/locations`, `POST /wms/v1/locations/<id>`, `POST .../<id>/block` `{blocked, reason}`, `POST .../<id>/retire`, `GET /wms/v1/locations/by-code/<barcode, id or name>`.
- Flag `locations`: when ON, browsers can no longer create or edit zones, racks and bins directly (system locations and unchanged re-syncs stay allowed). Turn it ON only after the location screen uses the API.

## Phase 3: inbound
Files: `supabase_wms_003_inbound.sql` (+ down), `render-server/test/wms_inbound.test.mjs` (11 tests). Run after 002.
- Dock doors (`wms_dock`), advance ship notices (`wms_asn` with lines) tied to a confirmed or partly received purchase order. A notice cannot expect more than the order still allows (including the over-delivery tolerance and other open notices).
- Appointments: a notice gets a door and a time window (at most 12 hours). Two live notices cannot overlap on one door; back-to-back is fine; cancelling frees the slot. Notice states: expected, arrived, receiving, closed, cancelled.
- Receiving (`POST /wms/v1/inbound/receive`, header `Idempotency-Key`): one database transaction that does what the app's Receive form does: checks order status, delivery-note rule, tolerance, reject reasons, lot and expiry, open recalls and closed periods; puts stock into the RECEIVING BAY; updates the order lines and status; updates the product's average cost; creates the lot record; posts Dr 1200 / Cr 2110; writes a goods received note numbered `GRN-<branch code>-W-0001` (the `W` keeps server numbers apart from the browser's numbers). Any refusal leaves no partial change. Two clerks receiving the same last quantity: one wins (order row lock).
- Put-away (`POST /wms/v1/inbound/putaway`): moves stock from the receiving bay to a bin as two ledger rows in one transaction; refuses blocked bins, full bins, non-storage targets and moves larger than stock. `GET /wms/v1/inbound/suggest/<product>` suggests a bin: product rule, category rule, a bin already holding it, then an empty bin, skipping blocked or full ones. `GET /wms/v1/inbound/waiting` lists what is still in the receiving bay.
- Endpoints: `GET/POST /wms/v1/docks`, `GET/POST /wms/v1/asn`, `GET /wms/v1/asn/<id>`, `POST /wms/v1/asn/<id>/schedule|arrive|cancel`, `GET /wms/v1/inbound/orders`.
- Who: creating a notice needs `po.create` (purchasing, manager, admin); docks, scheduling, arrival, receiving need `po.receive`; put-away needs `putaway.edit`.
- Not yet over the API (refused with `WMS_UNSUPPORTED`): serial-tracked products and products that need a quality check; they are received in the app until Phase 9. Receiving into a closed accounting period is refused.

## Phase 4: mobile scanning
Files: `scan.html` (phone page), `supabase_wms_004_mobile.sql` (+ down), tests `render-server/test/wms_mobile.test.mjs` (7) and `tests/scan_page_test.py` (browser, mocked server). Run 004 after 003. Put the Render server address in `config.js` as `wms`.
- Sign in: the same username and password as the app (`username@aso-tech.app`, or `emailDomain` from config.js). The access token is kept for the browser session only. Head-office users are asked for a branch id once.
- Flows: Receive a delivery (pick an order, scan items, quantity, lot and expiry for lot items, delivery note), Put away (scan an item from the receiving bay, see the suggested bin, scan the bin; a different bin shows a warning), Move stock (scan bin, item, destination bin), Look up (scan a product or bin to see stock). Camera scanning uses the phone's BarcodeDetector where available; hardware scanners that type into the box and press Enter work everywhere.
- Server: `POST /wms/v1/scan/resolve` matches a code to a product (main barcode, extra barcodes with units per scan, pack barcodes, SKU, GS1 GTIN with lot and expiry) or a bin (barcode, id or name); two products with the same code are reported as ambiguous, never guessed. `POST /wms/v1/batch` replays up to 50 queued operations; each carries its own id used as the idempotency key, so sending a queue twice changes nothing and one bad item does not stop the others. Every scan is written to `wms_scan_log`; devices are listed in `wms_device`.
- Connection: only a confirmed operation is queued. If the connection drops, it waits on the phone and is sent when the phone is back online (and every 15 seconds). A refused item stays on the phone with the reason, with "Send again" and "Discard".
- Limits: scanning itself needs a connection (codes are resolved by the server); pallet (SSCC) labels are recognised but not supported until handling units exist; the queue is kept in the phone's browser storage, so clearing the browser data loses unsent items; no counting yet (Phase 8).

## Phase 5: reservation and picking
Files: `supabase_wms_005_picking.sql` (+ down), tests `render-server/test/wms_picking.test.mjs` (13) and the Pick screen in `scan.html`. Run 005 after 004.
- Reservation: `POST /wms/v1/picking/reserve {do}` holds specific bins and lots for one draft delivery order, all or nothing. Tracked products are taken earliest expiry first (expired lots skipped); others from the bin with most free stock. Only live, active storage bins count; blocked bins, the receiving bay and the issuing bay do not. Holds are serialised per branch, so two orders can never hold the same stock.
- A hold only counts while its order is still a draft. Cancelling or changing the order status in the app releases its hold automatically. `GET /wms/v1/available/<product>` now returns on hand, reserved and available (free to promise).
- Waves: `POST /wms/v1/picking/waves {dos:[...]}` reserves up to 50 orders in one transaction (any shortage cancels the whole wave) and numbers it `WAVE-<branch>-W-0001`. `GET /picking/waves`, `GET /picking/orders` (draft orders with customer, held quantity, wave), `GET /picking/list?do=` or `?wave=` (lines sorted by bin name).
- Pick confirm: `POST /wms/v1/picking/confirm {reservation, loc, qty}`: the bin must be the reserved bin; stock moves bin to ISSUING BAY as two `pick` ledger rows (cost 0, like the app); when every line is picked the order becomes `picked` with its `picks` list filled exactly as the app does, so loading and delivery work unchanged. A short pick tries other bins for the missing part; if none, the order stays unpicked and the picker is told. `POST /picking/release {do}` frees the holds and reports any stock left in the issuing bay (move it back with Move stock). If the order's lines were edited after the hold, completion is refused (`WMS_DO_CHANGED`): release and reserve again.
- Flag `picking`: when ON, browsers cannot mark an order picked or turn a picked, loaded or delivered order back into a draft. Turn it ON together with `ledger` (otherwise a browser can still post its own `pick` moves for held stock).
- Phone: Pick orders on `scan.html`: choose an order (reserved on opening) or a wave, go to the bin, scan the bin, scan the item, confirm the quantity. Wrong bin or wrong item is refused on the phone. If the connection drops at confirm, the pick waits on the phone with the same key.
- Limits: allocation is one rule (earliest expiry, then most free stock), no zone or route optimisation or batch consolidation of identical items; no serial numbers; the app's own Confirm picked button still allocates without seeing holds until the `ledger` and `picking` flags are ON; not tested on live Supabase.

## Phase 6: packing, dispatch and proof of delivery
Files: `supabase_wms_006_packing.sql` (+ down), tests `render-server/test/wms_packing.test.mjs` (12) and the Pack, Dispatch and Proof of delivery screens in `scan.html`. Run 006 after 005.
- Packing (`/wms/v1/packing/*`): a picked order is packed into numbered packages `PKG-<branch code>-W-0001`. You can pack only what was picked (per product and lot), never more, across all packages of the order. A package is open (items can be added or removed), then closed (optional weight up to 5000 kg and dimensions), or cancelled (its quantities become packable again). Retrying an add changes nothing.
- Shipments (`/wms/v1/shipments`): a shipment `SHP-<branch code>-W-0001` has a vehicle, driver and carrier and carries closed packages (a package can be on one shipment only). Scanning a package number on the phone resolves to the package.
- Dispatch (`POST /shipments/<id>/dispatch`): refused unless every order on the shipment is fully packed (packed equals picked), has no open package, and has all its packages on this shipment. Then stock moves ISSUING BAY to DISPATCH as `load` ledger rows (same as the app's Load check), each order becomes `loaded` with its `picks` kept, packages become loaded. One transaction, one key, so a retry changes nothing.
- Proof of delivery (`/delivery/orders`, `POST /delivery/pod`): records who received the goods, when and a note, once per order, on loaded orders only. It does not deliver the order: the app's Deliver button still creates the invoice and accounting entries and posts the `delivery` stock moves. For that reason `delivery` is no longer in the default list of move types the `ledger` flag blocks for browsers (migration 006 removes it if present).
- Flag `packing`: when ON browsers cannot mark an order loaded or move a loaded or delivered order back.
- Who: packing needs `do.pick`; shipments and dispatch need `do.load`; proof of delivery needs `do.deliver` (manager and warehouse).
- Limits: no carrier integration or tracking numbers, no printed label (the package number is shown to write or print), no partial dispatch of one order across shipments, no signature capture or photo, proof of delivery has no location stamp. Packing, dispatch and proof of delivery need a connection on the phone (only picks and moves queue offline). Not tested on live Supabase or a real phone.

## Phase 7: cross-dock and replenishment
- Cross-dock: `GET /xdock/plan` lists draft orders whose whole product line fits free stock in the receiving bay; `POST /xdock/apply` holds that stock (all or nothing). The normal pick screen then picks it from the receiving bay to the issuing bay; reserving the same order skips lines already held.
- Replenishment: rules (`/replen/rules`) say a pick bin should hold between min and max. `POST /replen/generate` creates move tasks from free bulk stock (first expiry first out, within bin capacity). Open tasks count as stock on the way, so generating twice does nothing new, and they protect the source stock from reservation and put-away.
- `POST /replen/confirm` needs the scanned source and target bins to match the task; a partial quantity closes the task and the next generate covers the rest.
- Permissions: cross-dock `do.pick`; replenishment `putaway.edit`.

## Phase 8: counting, returns and quality
- Counts: `POST /counts` snapshots the chosen bins; counters submit quantities (blind by default: expected is hidden from warehouse staff); `close` needs every line counted; a manager or admin can send lines back for recount, then `post` with a reason. Each difference becomes an `adjust` move referencing the count number. Posted counts cannot be posted again.
- Returns: `POST /returns/receive` takes goods into the receiving bay (restock), quarantine or damaged with a reason; with a delivery order the total returned is capped by what was ordered.
- Quality: `POST /quality/hold` moves free stock to quarantine; `POST /quality/decide` releases it, scraps it (`adjust`) or returns it to the supplier (`vreturn`). Quarantine and damaged stock is never counted as available.

## Phase 9: command centre and assistants
- `command.html` shows live numbers from `GET /command` and the open findings. Seven rule-based assistants (replenish, shortage, expiry, putaway, xdock, count, anomaly) write findings. They are ordinary SQL rules; nothing is sent outside your database.
- Levels per branch: off, observe, suggest, auto. `auto` exists only for replenish and xdock. Accepting a suggestion calls the same service a person would use, under the accepting person's role. Automatic actions are logged in `wms_audit` under `agent:<name>`.
- `POST /jobs/wms-agents` with `x-cron-secret` refreshes findings for all branches.

## Known limits after Phase 1
- No screens use the API yet; the existing warehouse screens still post in the browser while the flag is OFF.
- Head-office users must send `x-branch`; there is no multi-branch view in the API yet.
- Reservations return 0 reserved until Phase 5; the available figure is on hand.
- Tested on a local Postgres only, with a stubbed Supabase login. Not tested on the live project or on Render.
