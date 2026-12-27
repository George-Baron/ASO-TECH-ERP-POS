// Supabase Edge Function: Paystack tells us a payment succeeded.
// UNTESTED against live Paystack. The pure helpers are tested in ../_shared/paystack.test.mjs; the SQL (mark_paid) is tested in tests/ecommerce_sql_test.sh.
// Deploy:   supabase functions deploy paystack-webhook --no-verify-jwt
// In the Paystack dashboard (Settings -> API Keys & Webhooks) set the webhook URL to  https://<project>.supabase.co/functions/v1/paystack-webhook
// Secret:   supabase secrets set PAYSTACK_SECRET_KEY=sk_test_...
// Safety:   (1) signature checked, (2) the transaction is asked again from Paystack, (3) mark_paid compares the amount with the order total.
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { validSignature, successFrom } from '../_shared/paystack.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (req.method !== 'POST') return new Response('POST only', { status: 405 });
  const secret = Deno.env.get('PAYSTACK_SECRET_KEY');
  if (!secret) return new Response('not configured', { status: 503 });
  const raw = await req.text();
  if (!(await validSignature(secret, raw, req.headers.get('x-paystack-signature')))) return new Response('bad signature', { status: 401 });
  let ev; try { ev = JSON.parse(raw); } catch { return new Response('ok'); }
  const s = successFrom(ev);
  if (!s) return new Response('ignored');            // other events are acknowledged and ignored
  const v = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(s.ref)}`, { headers: { authorization: `Bearer ${secret}` } });
  const vd = await v.json().catch(() => null);
  if (!v.ok || vd?.data?.status !== 'success' || vd.data.amount !== s.kobo || vd.data.reference !== s.ref) return new Response('not verified', { status: 502 });  // Paystack will retry
  const { data, error } = await db.rpc('mark_paid', { ono: s.order_no, ref: s.ref, kobo: s.kobo });
  if (error) return new Response('db error', { status: 500 });   // retry later
  return new Response(String(data));
});
