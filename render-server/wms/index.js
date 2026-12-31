// Wires the WMS API. server.js calls mountWms(pool, env, readBody) once.
import { makeRepo } from './repository.js';
import { makeAuth, mfaGate } from './auth.js';
import { makeServices } from './services.js';
import { makeRouter } from './router.js';
import { makeGapsRepo } from './gaps_repository.js';
import { makeGapsServices } from './gaps_services.js';
export function mountWms({ pool, env, readBody, verify, fetchImpl }) {
  const repo = { ...makeRepo(pool), ...makeGapsRepo(pool) };
  const authenticate = makeAuth({ supabaseUrl: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY, repo, verify, fetchImpl, module: 'wms', mfa: mfaGate(pool, env.REQUIRE_MFA === '1') });
  return makeRouter({ authenticate, services: { ...makeServices(repo), ...makeGapsServices(repo) }, readBody });
}

// Used by the scheduler: collects new alerts for a branch and delivers them to the branch's webhook, if one is set.
export function makeAlertCycle({ pool, env, createHmac, fetchImpl, resolve }) {
  const svc = makeGapsServices({ ...makeRepo(pool), ...makeGapsRepo(pool) }, {
    fetchImpl, resolve, signer: env.ALERT_WEBHOOK_SECRET ? (body) => createHmac('sha256', env.ALERT_WEBHOOK_SECRET).update(body).digest('hex') : undefined });
  return (branch) => svc.alertCycle(branch);
}
