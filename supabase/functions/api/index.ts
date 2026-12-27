// Supabase Edge Function: read/write REST API over the records table, protected by hashed API keys.
// UNTESTED against a live project. The pure logic (key checks, blocked collections) is tested in ../_shared/lib.test.mjs.
// Deploy:  supabase functions deploy api --no-verify-jwt
// Use:     GET  https://<project>.supabase.co/functions/v1/api/<collection>?limit=100&since=<ms>
//          GET  .../api/<collection>/<id>
//          PUT  .../api/<collection>/<id>   body: JSON object   (key must have can_write; never for journals/moves)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.4';
import { allowed, bearer, sha256Hex } from '../_shared/lib.js';

const db = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
const J = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'content-type': 'application/json' } });

Deno.serve(async (req) => {
  const raw = bearer(req.headers.get('authorization'));
  if (!raw) return J({ error: 'Missing or malformed API key' }, 401);
  const { data: key } = await db.from('api_keys').select('*').eq('key_hash', await sha256Hex(raw)).maybeSingle();
  if (!key || !key.active) return J({ error: 'Invalid API key' }, 401);
  const parts = new URL(req.url).pathname.split('/').filter(Boolean);
  const i = parts.indexOf('api');
  const coll = parts[i + 1], id = parts[i + 2];
  if (!coll) return J({ collections: key.collections, can_write: key.can_write });
  if (!allowed(key, coll, req.method === 'GET' ? 'GET' : 'WRITE')) return J({ error: 'This key may not do that on ' + coll }, 403);
  db.from('api_keys').update({ last_used: new Date().toISOString() }).eq('id', key.id).then(() => {});
  const url = new URL(req.url);
  if (req.method === 'GET') {
    if (id) {
      const { data, error } = await db.from('records').select('id,data,u').eq('coll', coll).eq('id', id).maybeSingle();
      return error ? J({ error: error.message }, 500) : data ? J(data) : J({ error: 'Not found' }, 404);
    }
    const limit = Math.min(Math.max(+(url.searchParams.get('limit') || 100), 1), 500), since = +(url.searchParams.get('since') || 0);
    const { data, error } = await db.from('records').select('id,data,u').eq('coll', coll).gt('u', since).order('u').limit(limit);
    return error ? J({ error: error.message }, 500) : J({ rows: data, next_since: data?.length ? data[data.length - 1].u : since });
  }
  if (req.method === 'PUT' || req.method === 'POST') {
    if (!id) return J({ error: 'Use PUT /api/<collection>/<id>' }, 400);
    let body: unknown;
    try { body = await req.json(); } catch { return J({ error: 'Body must be JSON' }, 400); }
    if (!body || typeof body !== 'object' || Array.isArray(body)) return J({ error: 'Body must be a JSON object' }, 400);
    const u = Date.now();
    const { error } = await db.from('records').upsert({ coll, id, data: { ...(body as object), id, u }, u }, { onConflict: 'coll,id' });
    return error ? J({ error: error.message }, 400) : J({ ok: true, id, u });
  }
  return J({ error: 'Method not allowed' }, 405);
});
