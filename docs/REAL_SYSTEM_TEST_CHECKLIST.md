# Real-system test checklist

Everything here has passed automated tests on a laptop with no internet. These steps are the ones only you can do, on your real accounts. Tick each one. If a step fails, write down the exact message and send it to me.

Rules: never paste the Supabase **service_role** key or the Paystack **secret** key into the app, `config.js`, GitHub or chat. Use a Paystack **test** key first.

## A. Upload and open
1. In VS Code, copy these into the repo and push: `index.html`, `store.html`, `supabase_ecommerce.sql`, the `docs/`, `tests/` and `supabase/functions/` folders.
2. Wait about one minute, then open the GitHub Pages link. Press Ctrl+Shift+R (hard refresh).
3. Sign in as the administrator. Expected: the menu shows Worker mode, Coupons & gifts and Online store.

## B. Database (Supabase)
1. Open the SQL editor and run `supabase_ecommerce.sql` once. Expected: success, no red error.
2. Then paste and run `supabase_modules2.sql` (permissions for restaurant, recruitment and helpdesk data, and the portal). If you ever run `supabase_roles.sql` again, run this file again after it.
3. Table editor: confirm `web_config`, `web_products`, `web_orders` exist.
4. Make a test user for each of these roles: cashier, storekeeper (warehouse), manager. Sign in as each on a second browser.
   - Manager creates a coupon and a gift card. Expected: saved, and visible after refresh.
   - Cashier opens POS and applies the coupon, pays part with the gift card. Expected: the sale completes and the gift balance drops on the manager's screen after sync.
   - Storekeeper opens Worker mode, scans a product, counts it. Expected: works; the cashier has no Worker mode.
5. Reminder: cashier cannot write most new collections to the database. Coupons and gift card balances are therefore worked out from sales, which cashiers can write. Confirm the balance is right on the manager screen.

## C. Two devices at once
1. Open the app on two phones or laptops, same branch, different users.
2. Sell the same product on both within a minute. Expected: after sync both show the right stock.
3. Turn one device offline (airplane mode), sell, turn it back on. Expected: the sale appears on the other device.
4. Try to spend the same gift card on both devices while offline. Expected: the balance can go below zero. This is a known limit; the Coupons page shows it.

## D. Online store and Paystack (test mode)
1. Online store → Settings: switch the store open, set the delivery fee.
2. Catalogue: tick two products, press Publish to web.
3. Set secrets (in a terminal, not in code): `supabase secrets set PAYSTACK_SECRET_KEY=sk_test_...` then deploy `paystack-init` and `paystack-webhook` (steps in `docs/ECOMMERCE_SETUP.md`). In the Paystack dashboard set the webhook URL to the `paystack-webhook` function URL.
4. Open `store.html` on your phone. Add to cart, check out with the Paystack test card.
5. Expected: order shows as paid in Online store. Confirm it. A draft delivery order appears.
6. Pick, load and deliver it. Expected: the invoice has goods plus the delivery fee, and is already paid (bank 1010 up, receivable 0).
7. Place a second order and cancel it. Expected: stock returns to the web shelf.
8. Check the track link `?track=...` shows the order status.

## E. Phone
1. Open the app on a phone (Chrome on Android if you can). Add to home screen.
2. Worker mode: type a barcode and press Find. Then try Use camera to scan. If the camera does not open, your browser lacks `BarcodeDetector`; a Bluetooth scanner still works.
3. Count something above the approval limit (set in Inventory → Approvals). Expected: it becomes a request for the manager.

## F. Render server
1. Follow `render-server/` README, deploy on your Render account.
2. Sign in from the app through it. Expected: sync works the same as direct.

## G. Money sanity (do this once before showing the buyer)
1. Accounting → Trial balance: debits equal credits.
2. 2300 Gift Card Liability equals the unspent gift card balance.
3. Inventory → Valuation: weighted average value matches account 1200.

## H. New modules (ten minutes)
1. **Portal:** Contacts → pick a customer who has invoices → Portal → Create link. Open the link in a private browser window (not signed in). Expected: that customer's invoices and amount owed only. Press Turn off, reload the link: it says the link is no longer active. Wait a few seconds after creating a link, so the contact has synced to Supabase.
2. **Restaurant:** add two tables (Restaurant page). Sign in as a cashier on a phone: open a table, add items, Send to kitchen. On another device open the Kitchen tab: the ticket appears. Bill and pay with a tip; check the tip shows under Tips and not in sales.
3. **Recruitment:** sign in as the HR officer: add a job, an applicant, move through the stages and Hire. Expected: a new employee appears. A cashier or storekeeper must not see Recruitment data.
4. **Variants:** Inventory → Variants → create a product with Size and Colour, sell one variant at the POS.
5. **Analytic:** record an expense tagged to a new analytic account, then open Accounting → Analytic.
6. **Helpdesk:** open a ticket as a sales user, change status, check the deadline colours.

## I. Recruitment links
1. Supabase SQL Editor: run `supabase_modules2.sql` again, then `supabase_recruit.sql`.
2. Upload `index.html`, `apply.html`, `config.js` to GitHub.
3. HR → Recruitment → create a job → Application links → New link → copy the link.
4. Open the link on your phone (private tab). Apply with a small PDF CV. Expect "Application received".
5. In the app the person appears under New with the "online" tag. Open the card, press Open on the CV. It must open.
6. Move to Offer. Press "Final documents link", copy it, open it on the phone, fill the details, upload every document. Expect a success message.
7. Open the same link again. Expect "already used".
8. Card shows "documents received" with the details and files. Hire: salary and start date are asked, the employee has the address, next of kin and bank filled.
9. Turn an application link off, open it, expect a closed message.

## J. Database approvals (W1)
1. Run `supabase_approvals.sql` in the SQL Editor.
2. Inventory, Approvals, Limit: set a limit (for example 1000) and "Also enforce in the database" to Yes.
3. Sign in as a warehouse user and make an adjustment above the limit: it must become a request.
4. As the same user, try approving your own request: it must be refused.
5. As a manager, approve it: stock changes. Set enforcement back to No to return to the old behaviour.

## K. Hardening (W2)
1. Run `supabase_modules2.sql` and `supabase_ecommerce.sql` again.
2. Contacts, Portal: make a link, open it in a private tab, then set the end date to yesterday's date is refused; set it to today, it works; turn it off, it stops.
3. Place 21 test orders from one phone or network within an hour: the 21st must say "Too many orders from this connection". Delete the test orders afterwards.
4. Set `ALLOWED_ORIGIN` for `paystack-init` and confirm the store can still start a payment from your real address.
5. Change `emailDomain` in `config.js` to your company domain before inviting staff.

## L. Setup check, backup and restore (W7)
1. Run `supabase_version.sql`, then Settings, Check database setup. Run any file it lists as Not run.
2. Settings, Download full backup, then Check a backup file with it: must say it matches.
3. Do the restore drill in `docs/BACKUP_AND_RESTORE.md` on a scratch project and write down the time it took.

## M. Accounting reports (W4)
1. Accounting, Balance sheet at date: pick today. Total assets must equal total liabilities plus equity, and match the old Balance sheet tab if it is not year-end adjusted.
2. Cash flow for this month: closing cash must equal Cash plus Bank on the Trial balance for today.
3. Compare periods: the net profit of the first column must equal Profit and loss for the same dates.
