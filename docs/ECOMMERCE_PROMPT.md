# Prompt: e-commerce store linked to the ERP sales module and delivery orders

Paste everything below into a new Claude Code session that has the repo open.

---

You are extending ASO-TECH SERVICES, a single-file HTML ERP (`index.html`, global state `S`, IndexedDB, Supabase generic `records` table with RLS, `profiles` table, roles enforced in SQL by `role_may_write(coll)`). Read `README.md`, `docs/CHANGELOG.md`, `supabase_all.sql` and the sales, delivery-order (`dos`), invoice and price-rule code (`plPrice`) first. Never use or expose the Supabase `service_role` key in browser code. No destructive migrations. Never claim something works until you have tested it. Do not fabricate data.

## Goal
An online store (`store.html`, separate static page, same Supabase project) whose orders flow into the ERP: web order -> sales order/quotation -> delivery order -> invoice and payment, using the existing stock, price-rule, tax and accounting logic.

## Requirements
1. **Catalogue.** Public read-only access to sellable products only: not archived or deleted (`arch`/`del` flags), `webShow` true, with price from `plPrice(p, qty, '')`, stock available to sell, category and subcategory (`category`, `sub`), image URL, description. Expose through a Postgres view or `security definer` RPC `store_catalogue()`, readable by the anon role. It must never expose cost, supplier or other internal fields. Add `webShow`, `webImage`, `webDesc`, `webSlug` to the product form and to the bulk-edit form.
2. **Storefront.** Mobile-first, fast with 66,000+ products (server-side paging and search, not loading everything). Category and subcategory browsing, search, product page, cart (kept in localStorage), checkout with name, phone, email, address, delivery area, notes. Show tax-inclusive prices consistently with the ERP.
3. **Orders in.** A `web_orders` table and an RPC `place_order(payload)` (security definer, anon-callable, rate-limited, validates every field, re-prices every line on the server, never trusts client prices, checks stock). It writes the order with status `new` and an unguessable public order token. No other anon write access.
4. **ERP side.** A new "Web orders" page (permission `v:web`, assigned to admin, manager, sales_mgr). Lists new orders. "Confirm" turns an order into a quotation or sales order for a customer, matched or created by phone/email, in the correct branch, and reserves stock. "Create delivery order" produces a normal `dos` record that follows the existing pick, load, deliver, invoice flow. Cancel releases the reservation. Show the web order reference on the quotation, DO and invoice.
5. **Payment.** Pay-on-delivery and Paystack (card/transfer). Paystack: a Supabase Edge Function creates the transaction and a second one receives the webhook, verifies the signature and amount, then marks the order paid. Keys live only in Edge Function secrets. A paid web order posts the payment to the ERP through the normal payment/journal path (a clearing account, not cash).
6. **Customer tracking.** Public order status page via the token: new, confirmed, packed, out for delivery, delivered, cancelled, driven by the linked DO status.
7. **Stock sync.** Available = on hand minus reserved by open web orders. Prevent overselling under concurrent orders (do the check inside the RPC with a row lock).
8. **Security and roles.** RLS on every new table. The anon role can only call the two RPCs. Staff access by the existing roles. A `cashier` or `driver` gets no web-order access. Extend `supabase_roles.sql` and the SQL role tests.
9. **Offline and sync.** The ERP page works with the existing sync; web orders are pulled into IndexedDB like other collections. Handle the same order arriving twice (idempotent by order id).
10. **Tests.** SQL tests (anon cannot read orders or cost, cannot write other tables, price tampering rejected, oversell blocked, double submit idempotent); Playwright tests for storefront checkout and for confirm -> DO -> invoice with balanced journals; existing regression suites must stay identical.
11. **Docs.** Setup steps (SQL to run, Edge Function deploy, Paystack keys, hosting the store), a CHANGELOG entry, and an honest list of what was not tested on a live project.

Work in stages (SQL and RPCs, ERP page, storefront, payments, tracking). After each stage run the tests, compare stock and account balances before and after, and commit locally. Report what you could not verify.
