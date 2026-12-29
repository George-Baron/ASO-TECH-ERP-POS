// Authentication middleware. The browser's Supabase access token is verified by Supabase itself (/auth/v1/user);
// role, branch and active come from the profiles table, never from the token or the request.
import { WmsError } from './errors.js';
export function makeAuth({ supabaseUrl, anonKey, repo, fetchImpl = fetch, verify, module }) {
  const check = verify || (async (token) => {
    if (!supabaseUrl || !anonKey) throw new WmsError('WMS_CONFIG', 'SUPABASE_URL and SUPABASE_ANON_KEY are not set on the server', 503);
    const r = await fetchImpl(supabaseUrl.replace(/\/$/, '') + '/auth/v1/user', { headers: { authorization: 'Bearer ' + token, apikey: anonKey } });
    if (!r.ok) return null;
    const u = await r.json(); return u && u.id ? u.id : null;
  });
  return async function authenticate(req) {
    const m = /^Bearer\s+([\w.-]{20,4000})$/.exec(req.headers.authorization || '');
    if (!m) throw new WmsError('WMS_UNAUTHENTICATED', 'Sign in first', 401);
    const uid = await check(m[1]);
    if (!uid) throw new WmsError('WMS_UNAUTHENTICATED', 'Your session is not valid', 401);
    const p = await repo.profile(uid);
    if (!p || !p.active) throw new WmsError('WMS_FORBIDDEN', 'This account is not active', 403);
    if (repo.lockOf) { const l = await repo.lockOf(uid); if (l) throw new WmsError('WMS_LOCKED', 'This account is locked until ' + new Date(l.locked_until).toISOString() + '. Ask an administrator to unlock it.', 423); }
    const denied = repo.deniedOf ? await repo.deniedOf(uid) : [];
    if (module && denied.includes(module)) throw new WmsError('WMS_FORBIDDEN', 'An administrator has switched off your access to this module', 403);
    let branch = p.branch_id || '';
    if (branch === 'ALL') {                      // head office: choose the branch per request, and it must be a real one
      const want = String(req.headers['x-branch'] || '').slice(0, 60);
      branch = want && want !== 'ALL' && await repo.branchExists(want) ? want : 'ALL';
    }
    return { id: uid, role: p.role, branch, name: p.name || '', denied };
  };
}
