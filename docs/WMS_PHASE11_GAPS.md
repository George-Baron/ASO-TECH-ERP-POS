# WMS: the remaining warehouse gaps (migration 010)

Files: `supabase_wms_010_gaps.sql` (rollback `supabase_wms_010_gaps_down.sql`), server `render-server/wms/gaps_*.js` and `code128.js`, screens `warehouse_plus.html` and the receiving screen in `scan.html`. Run 010 after 001 to 009. Rolling back drops the pallet, carrier, alert and credit-note tables, so export them first if they hold data.

## 1. Serial-number receiving
A serial-tracked item must arrive with exactly as many serial numbers as units. Each serial becomes one unit of stock (and a lot record, as the app already does). Refused: wrong count, blank or repeated serial, a serial that already exists for the product, fractional quantity, open recall. A refusal posts nothing. The phone screen has a box for the serial numbers.

## 2. Inspection receiving
Products flagged as needing a quality check are received into the **quarantine bin** (not the receiving bay) and get an inspection record, one per lot or per serial. A manager or administrator decides (`/inspections/decide`): accepted units move to the receiving bay, rejected units are held in quarantine or scrapped (stock out, written off to account 5100) and a non-conformance record is opened. Rejecting needs a written reason. The branch must have a quarantine location, otherwise receiving that item is refused with a clear message.

## 3. Pallets and SSCC
Pallets are built from closed packages. Each pallet gets an 18-digit SSCC (extension digit, your GS1 company prefix, serial, GS1 mod-10 check digit). **Set `gs1Prefix` (7 to 10 digits) in Settings to your real GS1 company prefix; until then the number starts with 0000000, which is for testing only.** A pallet can be closed, loaded onto a shipment as a whole, unloaded, or cancelled before loading. A package on a closed pallet cannot be loaded alone (enforced by a database trigger). On receiving, a delivery line can carry the pallet's SSCC: the check digit is verified and a pallet number can be received only once.

## 4. Label printing
The server builds labels for bins, products, pallets (GS1-128 with the SSCC) and packages, as an SVG for the browser print window and as ZPL for Zebra-type printers. The Code 128 encoder is checked against a reference library. Text is cleaned so a product name cannot inject printer commands. There is **no direct printer connection**: you print from the browser or send the .zpl file.

## 5. Carriers and tracking links
Managers keep a list of carriers with a tracking link template (https only, `{tracking}` where the number goes). A shipment gets a carrier and a tracking number (letters, digits, dot, dash, underscore), and the page shows a link. **Links only. There is no live connection to any carrier, so statuses are not pulled in.**

## 6. Alerts
Open assistant findings at or above a chosen severity are copied once each into an alert inbox that people can acknowledge. The scheduler (the existing `/jobs/wms-agents` call) collects new alerts and, if the branch has a webhook address, posts a small message (id, branch, severity, title, time) to it. Webhook safety: https only, no sign-in details in the address, no private or local addresses (checked when saved and again after name lookup before sending), no redirects, 5-second limit, 5 tries then stop. If the owner sets `ALERT_WEBHOOK_SECRET` on Render, each message carries an `x-aso-signature` (HMAC-SHA256 of the body). **There is no email or SMS.** The webhook address is write-only (never shown again).

## 7. Credit notes from returns
When goods come back against a delivered, invoiced order, a **draft** credit note is created, priced from the invoice line (price, discount, tax). Nothing is posted until a manager approves, and the approver must be a different person from the one who took the goods back. Approval writes the same records the app's own credit notes use (a customer return against the invoice, so the receivable balance falls) and a balanced journal: sales returns 4020, tax 2200, receivables 1100, and for goods back in stock inventory 1200 against cost of sales 5000. Damaged goods give no stock value back. It refuses to credit more than the invoice, and refuses in a closed accounting period. Rejecting needs a reason and posts nothing.

## Tests
`test/wms_gaps.test.mjs` (14 tests), the phone page test (serials, quality note, pallet number), `tests/warehouse_plus_page_test.py`, the migration round trip (010 applied twice, rolled back to 001, rebuilt), and the existing 100+ WMS tests which still pass against the changed receiving and return functions.

## Not built
Live carrier connections, email or SMS alerts, direct printer drivers, partial-pallet breakdown, putting loose stock (not packages) on pallets, and a supplier quality score from inspections.
