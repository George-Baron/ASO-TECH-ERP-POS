-- ASO-TECH SERVICES: online store tables and order functions.
-- Run AFTER supabase_setup.sql, supabase_batch3.sql, supabase_phase3.sql and supabase_roles.sql.
-- Supabase dashboard -> SQL Editor -> New query -> paste everything -> Run. Safe to run more than once. Deletes nothing.
--
-- What the public (anon) role can do after this file:
--   * read visible products (name, price, stock, picture) from web_products. Never cost, supplier or anything else.
--   * call place_order(...) and track_order(...). Nothing else. It cannot read or change any other table.
-- Orders are priced and stock-checked INSIDE place_order. Prices sent by the browser are ignored.

create table if not exists public.web_config (
  id int primary key default 1 check (id = 1),
  enabled boolean not null default false,          -- the store stays closed until the owner turns it on
  delivery_fee numeric not null default 0 check (delivery_fee >= 0),
  free_over numeric not null default 0 check (free_over >= 0),   -- 0 = never free
  max_per_hour int not null default 300 check (max_per_hour > 0)
);
insert into public.web_config (id) values (1) on conflict do nothing;

-- Published catalogue. The ERP fills this ("Publish to web" on the Web orders page). Stock here is what the web can still sell.
create table if not exists public.web_products (
  id text primary key,
  sku text not null default '',
  name text not null,
  category text not null default '',
  subcategory text not null default '',
  price numeric not null check (price >= 0),
  stock numeric not null default 0 check (stock >= 0),
  descr text not null default '',
  img text not null default '',
  visible boolean not null default true,
  updated_at timestamptz not null default now()
);
create index if not exists web_products_cat on public.web_products (category) where visible;
create index if not exists web_products_name on public.web_products (lower(name)) where visible;

create sequence if not exists public.web_order_seq;
create table if not exists public.web_orders (
  id uuid primary key default gen_random_uuid(),
  order_no text not null unique,
  token text not null unique,
  client_key text unique,                           -- makes a double submit harmless
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  status text not null default 'new' check (status in ('new','confirmed','packed','out','delivered','cancelled')),
  customer_name text not null,
  phone text not null,
  email text not null default '',
  address text not null,
  city text not null default '',
  note text not null default '',
  items jsonb not null,                             -- [{p,name,q,price}] priced by the server
  subtotal numeric not null,
  delivery_fee numeric not null default 0,
  total numeric not null,
  pay_method text not null check (pay_method in ('cod','paystack')),
  pay_status text not null default 'unpaid' check (pay_status in ('unpaid','paid','failed')),
  pay_ref text not null default '',
  erp_do text not null default '',
  erp_cust text not null default ''
);
create index if not exists web_orders_created on public.web_orders (created_at desc);
create index if not exists web_orders_phone on public.web_orders (phone, created_at desc);

-- Who may work with web orders: the same people as the ERP "v:web" permission.
create or replace function public.web_staff() returns boolean language sql stable security definer set search_path = public as
$$ select coalesce(public.my_role() in ('admin','manager','sales_mgr'), false) $$;
create or replace function public.web_publisher() returns boolean language sql stable security definer set search_path = public as
$$ select coalesce(public.my_role() in ('admin','manager','sales_mgr','inventory'), false) $$;
grant execute on function public.web_staff() to authenticated;
grant execute on function public.web_publisher() to authenticated;

alter table public.web_config enable row level security;
alter table public.web_products enable row level security;
alter table public.web_orders enable row level security;
drop policy if exists wc_read on public.web_config;   create policy wc_read on public.web_config for select to authenticated using (public.web_staff());
drop policy if exists wc_write on public.web_config;  create policy wc_write on public.web_config for update to authenticated using (public.my_role() in ('admin','manager')) with check (public.my_role() in ('admin','manager'));
drop policy if exists wp_public on public.web_products; create policy wp_public on public.web_products for select to anon, authenticated using (visible or public.web_publisher());
drop policy if exists wp_ins on public.web_products;  create policy wp_ins on public.web_products for insert to authenticated with check (public.web_publisher());
drop policy if exists wp_upd on public.web_products;  create policy wp_upd on public.web_products for update to authenticated using (public.web_publisher()) with check (public.web_publisher());
drop policy if exists wo_read on public.web_orders;   create policy wo_read on public.web_orders for select to authenticated using (public.web_staff());
-- no insert/update/delete policy on web_orders: orders are created only by place_order and changed only by web_set_status / mark_paid.

revoke all on public.web_config, public.web_products, public.web_orders from anon, authenticated;
grant select on public.web_products to anon;
grant select, insert, update on public.web_products to authenticated;
grant select on public.web_orders to authenticated;
grant select, update on public.web_config to authenticated;

-- Hardening (W2): remember the caller's address so one address cannot flood the shop. Added only if missing.
alter table public.web_orders add column if not exists ip text;
create index if not exists web_orders_ip_time on public.web_orders (ip, created_at);

-- Place an order. Anonymous callers allowed. Everything is checked here.
create or replace function public.place_order(payload jsonb) returns jsonb
  language plpgsql security definer set search_path = public as
$$
declare
  cfg public.web_config; ck text; nm text; ph text; em text; ad text; ct text; nt text; pm text;
  ex public.web_orders; it jsonb; agg jsonb := '{}'::jsonb; k text; q int; r record;
  lines jsonb := '[]'::jsonb; sub numeric := 0; fee numeric := 0; tok text; ono text; v_price numeric; v_name text; v_ip text;
begin
  select * into cfg from public.web_config where id = 1;
  if not found or not cfg.enabled then raise exception 'The store is closed right now.'; end if;
  if jsonb_typeof(payload) is distinct from 'object' then raise exception 'Invalid order.'; end if;
  ck := btrim(coalesce(payload->>'client_key',''));  nm := btrim(coalesce(payload->>'name',''));
  ph := btrim(coalesce(payload->>'phone',''));       em := btrim(coalesce(payload->>'email',''));
  ad := btrim(coalesce(payload->>'address',''));     ct := btrim(coalesce(payload->>'city',''));
  nt := btrim(coalesce(payload->>'note',''));        pm := coalesce(payload->>'pay_method','cod');
  if length(ck) < 8 or length(ck) > 64 then raise exception 'Invalid order reference.'; end if;
  -- a repeat of the same submit returns the same order and does nothing else
  select * into ex from public.web_orders where client_key = ck;
  if found then return jsonb_build_object('order_no', ex.order_no, 'token', ex.token, 'total', ex.total, 'pay_method', ex.pay_method, 'repeat', true); end if;
  if length(nm) < 2 or length(nm) > 80 then raise exception 'Enter your name.'; end if;
  if ph !~ '^[+0-9][0-9 ()+-]{6,19}$' then raise exception 'Enter a valid phone number.'; end if;
  if em <> '' and (length(em) > 120 or em !~ '^[^@ ]+@[^@ ]+\.[^@ ]+$') then raise exception 'Enter a valid email or leave it empty.'; end if;
  if length(ad) < 5 or length(ad) > 300 then raise exception 'Enter the delivery address.'; end if;
  if length(ct) > 60 or length(nt) > 300 then raise exception 'Text is too long.'; end if;
  if pm not in ('cod','paystack') then raise exception 'Choose a payment method.'; end if;
  if (select count(*) from public.web_orders where phone = ph and created_at > now() - interval '1 hour') >= 5 then raise exception 'Too many orders from this phone. Try again later.'; end if;
  -- the first address in X-Forwarded-For is the shopper's; it can be missing (then no address limit applies)
  begin v_ip := nullif(btrim(split_part(coalesce(current_setting('request.headers', true)::jsonb ->> 'x-forwarded-for', ''), ',', 1)), ''); exception when others then v_ip := null; end;
  if v_ip is not null and length(v_ip) > 64 then v_ip := left(v_ip, 64); end if;
  if v_ip is not null and (select count(*) from public.web_orders where ip = v_ip and created_at > now() - interval '1 hour') >= 20 then raise exception 'Too many orders from this connection. Try again later.'; end if;
  if (select count(*) from public.web_orders where created_at > now() - interval '1 hour') >= cfg.max_per_hour then raise exception 'The store is busy. Try again in a few minutes.'; end if;
  if jsonb_typeof(payload->'items') is distinct from 'array' or jsonb_array_length(payload->'items') < 1 or jsonb_array_length(payload->'items') > 50 then raise exception 'Your cart is empty or too large.'; end if;
  for it in select * from jsonb_array_elements(payload->'items') loop
    if jsonb_typeof(it) <> 'object' or coalesce(it->>'p','') = '' or length(it->>'p') > 80 or coalesce(it->>'q','') !~ '^[0-9]{1,3}$' then raise exception 'Invalid item.'; end if;
    q := (it->>'q')::int; if q < 1 then raise exception 'Invalid quantity.'; end if;
    k := it->>'p'; agg := jsonb_set(agg, array[k], to_jsonb(coalesce((agg->>k)::int, 0) + q));
    if (agg->>k)::int > 999 then raise exception 'Invalid quantity.'; end if;
  end loop;
  -- take stock in a fixed order so two orders cannot deadlock; the row update is the lock
  for r in select key as p, value::int as q from jsonb_each_text(agg) order by key loop
    update public.web_products set stock = stock - r.q, updated_at = now() where id = r.p and visible and stock >= r.q returning price, name into v_price, v_name;
    if not found then
      raise exception 'Sorry, % is not available in that quantity.', coalesce((select name from public.web_products where id = r.p), 'an item');
    end if;
  end loop;
  for r in select key as p, value::int as q from jsonb_each_text(agg) order by key loop
    lines := lines || jsonb_build_array(jsonb_build_object('p', r.p, 'q', r.q,
      'name', (select name from public.web_products where id = r.p), 'price', (select price from public.web_products where id = r.p)));
    sub := sub + r.q * (select price from public.web_products where id = r.p);
  end loop;
  fee := case when cfg.free_over > 0 and sub >= cfg.free_over then 0 else cfg.delivery_fee end;
  tok := replace(gen_random_uuid()::text, '-', '');  ono := 'WEB-' || lpad(nextval('public.web_order_seq')::text, 6, '0');
  insert into public.web_orders (order_no, token, client_key, customer_name, phone, email, address, city, note, items, subtotal, delivery_fee, total, pay_method, ip)
  values (ono, tok, ck, nm, ph, em, ad, ct, nt, lines, round(sub, 2), fee, round(sub + fee, 2), pm, v_ip);
  return jsonb_build_object('order_no', ono, 'token', tok, 'total', round(sub + fee, 2), 'pay_method', pm, 'repeat', false);
end $$;
revoke all on function public.place_order(jsonb) from public;
grant execute on function public.place_order(jsonb) to anon, authenticated;

-- Customer status page: needs the secret token from the order confirmation. Returns no address, phone or email.
create or replace function public.track_order(tok text) returns jsonb
  language sql stable security definer set search_path = public as
$$
  select jsonb_build_object('order_no', order_no, 'status', status, 'pay_status', pay_status, 'pay_method', pay_method, 'total', total,
    'created_at', created_at, 'first_name', split_part(customer_name, ' ', 1),
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i->>'name', 'q', i->'q')), '[]'::jsonb) from jsonb_array_elements(items) i))
  from public.web_orders where length(coalesce(tok,'')) = 32 and token = tok
$$;
revoke all on function public.track_order(text) from public;
grant execute on function public.track_order(text) to anon, authenticated;

-- Staff: move an order along. Forward only. Cancelling a new order puts its stock back on the web shelf.
create or replace function public.web_set_status(oid uuid, st text, do_no text default null, cust text default null) returns void
  language plpgsql security definer set search_path = public as
$$
declare o public.web_orders; ok boolean; l jsonb;
begin
  if not public.web_staff() then raise exception 'Not allowed.'; end if;
  select * into o from public.web_orders where id = oid for update;
  if not found then raise exception 'Order not found.'; end if;
  ok := (o.status = 'new' and st in ('confirmed','cancelled')) or (o.status = 'confirmed' and st in ('packed','out','delivered','cancelled'))
     or (o.status = 'packed' and st in ('out','delivered','cancelled')) or (o.status = 'out' and st = 'delivered');
  if not ok then raise exception 'An order that is % cannot become %.', o.status, st; end if;
  if st = 'cancelled' and o.status = 'new' then
    for l in select * from jsonb_array_elements(o.items) loop
      update public.web_products set stock = stock + (l->>'q')::numeric, updated_at = now() where id = l->>'p';
    end loop;
  end if;
  update public.web_orders set status = st, updated_at = now(), erp_do = coalesce(do_no, erp_do), erp_cust = coalesce(cust, erp_cust) where id = oid;
end $$;
revoke all on function public.web_set_status(uuid, text, text, text) from public, anon;
grant execute on function public.web_set_status(uuid, text, text, text) to authenticated;

-- Payment confirmation. Called ONLY by the Paystack webhook Edge Function with the service role. Checks the amount.
create or replace function public.mark_paid(ono text, ref text, kobo bigint) returns text
  language plpgsql security definer set search_path = public as
$$
declare o public.web_orders;
begin
  select * into o from public.web_orders where order_no = ono for update;
  if not found then return 'no such order'; end if;
  if o.pay_method <> 'paystack' then return 'not a card order'; end if;
  if o.pay_status = 'paid' then return 'already paid'; end if;
  if kobo <> round(o.total * 100)::bigint then
    update public.web_orders set pay_status = 'failed', pay_ref = left(coalesce(ref,''), 80), updated_at = now() where id = o.id;
    return 'amount mismatch';
  end if;
  update public.web_orders set pay_status = 'paid', pay_ref = left(coalesce(ref,''), 80), updated_at = now() where id = o.id;
  return 'ok';
end $$;
revoke all on function public.mark_paid(text, text, bigint) from public, anon, authenticated;
do $$ begin if exists (select 1 from pg_roles where rolname = 'service_role') then grant execute on function public.mark_paid(text, text, bigint) to service_role; end if; end $$;

-- Orders waiting for stock are visible to the ERP so it can subtract them when it publishes stock.
create or replace function public.web_open_qty() returns table (p text, q numeric)
  language sql stable security definer set search_path = public as
$$ select i->>'p', sum((i->>'q')::numeric) from public.web_orders o, jsonb_array_elements(o.items) i where o.status = 'new' and public.web_publisher() group by 1 $$;
revoke all on function public.web_open_qty() from public, anon;
grant execute on function public.web_open_qty() to authenticated;
