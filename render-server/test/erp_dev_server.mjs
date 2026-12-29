// Starts a real gateway on a local test database for the browser test. Prints READY when listening. Not used in production.
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_erp_ui?host=/tmp'; process.env.PGSSL = 'off';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_erp_ui' } });
for (let i = 1; i <= 5; i++) { const f = execSync(`ls ${dir}../../supabase_mfg_00${i}_*.sql | grep -v down`).toString().trim(); execSync(`psql -h /tmp -p 5444 -U pgt -d asor_erp_ui -v ON_ERROR_STOP=1 -q -X -f ${f}`, { stdio: 'ignore' }); }
const { pool, makeServer } = await import('../server.js');
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', cash: '00000000-0000-0000-0000-0000000000c1', mgr: '00000000-0000-0000-0000-0000000000a2', buyer: '00000000-0000-0000-0000-0000000000b1' };
await pool.query('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await pool.query(`insert into profiles(id,username,name,role,branch_id,active) values ($1,'a','Ada Admin','admin','ALL',true),($2,'c','Cash','sales','B1',true),($3,'m','Mia Manager','manager','B1',true),($4,'b','Ben Buyer','purchasing','B1',true)`, [ID.admin, ID.cash, ID.mgr, ID.buyer]);
const fakeFetch = async (url, o = {}) => { if (String(url).includes('/auth/v1/admin/users') && o.method === 'POST') { const id = '00000000-0000-0000-0000-00000' + String(Date.now()).slice(-6) + '1'; await pool.query('insert into auth.users(id) values ($1) on conflict do nothing', [id]); return { ok: true, json: async () => ({ id }) }; } return { ok: true, json: async () => ({}) }; };
const srv = makeServer({ erpFetch: fakeFetch, erpEnv: { SUPABASE_URL: 'https://sb.test', SUPABASE_SERVICE_KEY: 'svc-test' }, wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
srv.listen(Number(process.env.PORT || 8799), '127.0.0.1', () => console.log('READY'));
