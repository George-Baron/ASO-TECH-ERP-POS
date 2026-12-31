// Wires the manufacturing API. Reuses the WMS sign-in check (Supabase token + profiles).
import { makeMfgRepo } from './repository.js';
import { makeAuth, mfaGate } from '../wms/auth.js';
import { makeRepo as makeWmsRepo } from '../wms/repository.js';
import { makeMfgServices } from './services.js';
import { makeMfgRouter } from './router.js';
export function mountMfg({ pool, env, readBody, verify, fetchImpl }) {
  const authenticate = makeAuth({ supabaseUrl: env.SUPABASE_URL, anonKey: env.SUPABASE_ANON_KEY, repo: makeWmsRepo(pool), verify, fetchImpl, module: 'mfg', mfa: mfaGate(pool, env.REQUIRE_MFA === '1') });
  return makeMfgRouter({ authenticate, services: makeMfgServices(makeMfgRepo(pool)), readBody });
}
