// Authentication middleware. The browser's Supabase access token is verified by Supabase itself (/auth/v1/user);
// role, branch and active come from the profiles table, never from the token or the request.
import { WmsError } from './errors.js';
// Two-step sign-in, enforced on the server. Switched on with REQUIRE_MFA=1. A person who has a verified authenticator
// (auth.mfa_factors) must present a token whose claim aal is aal2, i.e. one issued after the second step.
// The token itself was already accepted by Supabase, so its claims can be read here. Staff with no authenticator are not blocked
// (they are told to set one up on the Security page); to require everyone, enrol everyone first.
export function mfaGate(pool, on) {
  if (!on) return null;
  return async function (uid, token) {
    let n = 0; try { n = (await pool.query(`select count(*)::int n from auth.mfa_factors where user_id::text = $1 and status = 'verified'`, [String(uid)])).rows[0].n; } catch (e) { if (e.code === '42P01' || e.code === '3F000') return; throw e; }
    if (!n) return;
    let aal = ''; try { aal = JSON.parse(Buffer.from(token.split('.')[1] || '', 'base64url').toString('utf8')).aal || ''; } catch { aal = ''; }
    if (aal !== 'aal2') throw new WmsError('WMS_MFA_REQUIRED', 'Finish the second sign-in step (your authenticator code), then try again', 401);
  };
}
export function makeAuth({ supabaseUrl, anonKey, repo, fetchImpl = fetch, verify, module, mfa }) {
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
    if (mfa) await mfa(uid, m[1]);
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
