// Supabase Edge Function: delivers queued webhooks. Call it every minute (Supabase cron / pg_cron + pg_net, or any scheduler)
// with header  x-cron-secret: <CRON_SECRET>.  UNTESTED against a live project; signing logic is tested in ../_shared/lib.test.mjs.
// Deploy:  supabase functions deploy webhook-dispatch --no-verify-jwt ;  supabase secrets set CRON_SECRET=<long random text>
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { safeEqual, signWebhook } from '../_shared/lib.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });

Deno.serve(async (req) => {
  if (!safeEqual(req.headers.get('x-cron-secret') || '', Deno.env.get('CRON_SECRET') || '\u0000')) return new Response('forbidden', { status: 403 });
  const { data: jobs, error } = await db.rpc('claim_webhook_deliveries', { n: 20 });
  if (error) return new Response(error.message, { status: 500 });
  let sent = 0, failed = 0;
  await Promise.all((jobs || []).map(async (j: any) => {
    const body = JSON.stringify(j.payload);
    let ok = false, code = 0, err = '';
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 10000);
      const r = await fetch(j.url, { method: 'POST', signal: ctl.signal, redirect: 'manual', headers: {
        'content-type': 'application/json', 'x-asot-event': j.event, 'x-asot-delivery': String(j.id),
        'x-asot-signature': await signWebhook(j.secret, body) }, body });
      clearTimeout(t); code = r.status; ok = r.status >= 200 && r.status < 300; if (!ok) err = 'HTTP ' + r.status;
    } catch (e) { err = String(e).slice(0, 200); }
    await db.rpc('finish_webhook_delivery', { p_id: j.id, p_ok: ok, p_code: code, p_err: err });
    ok ? sent++ : failed++;
  }));
  return new Response(JSON.stringify({ sent, failed }), { headers: { 'content-type': 'application/json' } });
});
