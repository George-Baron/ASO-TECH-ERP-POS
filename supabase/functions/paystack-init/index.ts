// Supabase Edge Function: start a Paystack card payment for a web order.
// UNTESTED against live Paystack. The pure helpers are tested in ../_shared/paystack.test.mjs.
// Deploy:   supabase functions deploy paystack-init --no-verify-jwt
// Secrets (set by the owner, never in code):  supabase secrets set PAYSTACK_SECRET_KEY=sk_test_...  SITE_URL=https://your-site
// Called by store.html with {order_no, token}. The amount comes from the database, never from the browser.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { toKobo, payUrlOk } from '../_shared/paystack.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
// Set ALLOWED_ORIGIN (for example https://yourname.github.io) with `supabase secrets set` to accept calls from your store only. Unset keeps the old behaviour (any origin).
const cors = { 'access-control-allow-origin': Deno.env.get('ALLOWED_ORIGIN') || '*', 'access-control-allow-headers': 'authorization, apikey, content-type', 'access-control-allow-methods': 'POST, OPTIONS' };
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...cors, 'content-type': 'application/json' } });

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { headers: cors });
  if (req.method !== 'POST') return J({ error: 'POST only' }, 405);
  const secret = Deno.env.get('PAYSTACK_SECRET_KEY'), site = (Deno.env.get('SITE_URL') || '').replace(/\/$/, '');
  if (!secret || !site) return J({ error: 'Card payment is not set up yet.' }, 503);
  let b: { order_no?: string; token?: string };
  try { b = await req.json(); } catch { return J({ error: 'Bad request' }, 400); }
  if (!/^WEB-\d{6,}$/.test(b.order_no || '') || !/^[0-9a-f]{32}$/.test(b.token || '')) return J({ error: 'Bad request' }, 400);
  const { data: o } = await db.from('web_orders').select('order_no,token,total,email,pay_method,pay_status,status').eq('order_no', b.order_no).eq('token', b.token).maybeSingle();
  if (!o) return J({ error: 'Order not found' }, 404);
  if (o.pay_method !== 'paystack' || o.pay_status === 'paid' || o.status === 'cancelled') return J({ error: 'This order cannot be paid online.' }, 409);
  const reference = `${o.order_no}-${Date.now()}`;
  const r = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      email: o.email || `${o.order_no.toLowerCase()}@orders.invalid`,
      amount: toKobo(o.total), currency: 'NGN', reference,
      callback_url: `${site}/store.html?track=${o.token}`,
      metadata: { order_no: o.order_no },
    }),
  });
  const d = await r.json().catch(() => null);
  const url = d?.data?.authorization_url;
  if (!r.ok || !d?.status || !payUrlOk(url)) return J({ error: 'Payment could not start. Try again or pay on delivery.' }, 502);
  return J({ url });
});
