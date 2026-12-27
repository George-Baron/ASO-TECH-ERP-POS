# Online store: setup and how it works

## What it is
- `store.html`: the customer page (browse, cart, checkout, order tracking). It talks to Supabase with the public (anon) key only.
- **Online store** page in the ERP: orders, catalogue publishing and store settings.
- `supabase_ecommerce.sql`: tables and functions. The customer's browser can only read published products and call `place_order` and `track_order`. It cannot read orders, customers, costs or any other ERP data.
- `supabase/functions/paystack-init` and `paystack-webhook`: card payment (optional; cash on delivery works without them).

## How an order flows
1. In the ERP: Online store → Catalogue. Tick products, press **Publish to web**. Stock shown online is the web branch's sellable stock, less draft delivery orders, transfers reserved and web orders not yet confirmed.
2. A customer places an order. The database checks the details, prices every line itself, takes the stock off the web shelf in the same step, and refuses if anything is short. A double click or retry cannot create two orders. A phone number can place 5 orders per hour; the whole store is limited by the number you set.
3. In the ERP: Online store → Orders → **Confirm**. This creates a **draft delivery order** for that customer (matched by phone number, or created), linked to the web order. From there the normal flow applies: pick, load, deliver, invoice.
4. **Update statuses from deliveries** moves the web order to packing, on the way, delivered (the customer sees this on the tracking link). **Cancel** on a new order returns its stock to the web shelf.
5. Card orders: the customer pays on Paystack; the webhook marks the order paid only after checking the signature, asking Paystack again, and matching the amount to the order total. A paid order shows a "do not collect payment again" note when confirmed.

## One-time setup (the owner does these)
1. Supabase → SQL Editor: run `supabase_ecommerce.sql` (after the earlier SQL files). Safe to run again.
2. Upload `index.html`, `store.html` and `config.js` to the site. The store address is `https://your-site/store.html`.
3. In the ERP (administrator): Online store → Store settings → set the delivery fee, free-delivery limit, then **open** the store. Press "Use this branch" at the branch that will fill web orders. Then publish the catalogue.
4. Product pictures: set the product's picture to a link starting with `https://`. Pictures stored inside the ERP are not published.
5. Card payments (optional):
   - Install the Supabase CLI and deploy: `supabase functions deploy paystack-init --no-verify-jwt` and `supabase functions deploy paystack-webhook --no-verify-jwt`.
   - Set the secrets yourself, never in code or in chat: `supabase secrets set PAYSTACK_SECRET_KEY=sk_test_... SITE_URL=https://your-site`. Use the **test** key first.
   - In Paystack (Settings → API Keys & Webhooks) set the webhook URL to `https://<project>.supabase.co/functions/v1/paystack-webhook`.
   - Pay a test order with a Paystack test card, check it shows **paid** in the ERP, then switch to the live key.

## Security notes
- Never put the Supabase `service_role` key or the Paystack secret key in `config.js`, `store.html` or the repository. Only the Edge Functions hold them, as secrets.
- All customer text is escaped before it is shown, in the store and in the ERP.
- Customers see their order only through the secret link (32 random characters). The link shows no address, phone or email.

## Not built (be honest with buyers)
- Price rules and promotions are not applied online (the plain selling price is used). Product variants, coupons, customer accounts and reviews are not built.
- The delivery fee is shown on the web order but is not added to the delivery order; add it when invoicing.
- A card payment is recorded on the web order and noted on the delivery order, but no accounting prepayment entry is made.
- The Paystack functions and the live Supabase set-up have not been tested against real accounts. The SQL was tested on PostgreSQL 16 with stand-ins for Supabase's roles (`tests/ecommerce_sql_test.sh`, 44 checks); the store page in a real browser with a simulated Supabase (`tests/storefront_test.py`); the pure payment checks with `node --test`.
