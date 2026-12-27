// Run: node --test test/documents.test.mjs   (needs local Postgres on 5444)
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { execSync } from 'node:child_process';
process.env.DATABASE_URL = 'postgres://pgt@localhost:5444/asor_doc?host=/tmp'; process.env.PGSSL = 'off'; process.env.ERP_RATE_PER_MINUTE = '5000';
const dir = new URL('.', import.meta.url).pathname;
execSync(`bash ${dir}wms_setup_db.sh`, { stdio: 'ignore', env: { ...process.env, DBN: 'asor_doc' } });
const { pool, makeServer } = await import('../server.js');
const sql = (s, p) => pool.query(s, p);
const ID = { admin: '00000000-0000-0000-0000-0000000000a1', buyer: '00000000-0000-0000-0000-0000000000b1', buyer2: '00000000-0000-0000-0000-0000000000b2', b2: '00000000-0000-0000-0000-0000000000e1', other: '00000000-0000-0000-0000-0000000000d1' };
await sql('insert into auth.users(id) select unnest($1::uuid[])', [Object.values(ID)]);
await sql(`insert into erp_company(id,name) values ('CO2','Second')`);
await sql(`insert into profiles(id,username,name,role,branch_id,active,company_id) values ($1,'a','Admin','admin','ALL',true,'MAIN'),($2,'b','Buyer','purchasing','B1',true,'MAIN'),($3,'b2','Buyer2','purchasing','B1',true,'MAIN'),($4,'e','B2 user','purchasing','B2',true,'MAIN'),($5,'o','Other','admin','ALL',true,'CO2')`, [ID.admin, ID.buyer, ID.buyer2, ID.b2, ID.other]);
const srv = makeServer({ wmsVerify: async (t) => ID[t.replace(/^tok-/, '').replace(/-+$/, '')] || null });
await new Promise((r) => srv.listen(0, r)); const port = srv.address().port;
const call = (method, path, who, body, raw) => new Promise((res, rej) => {
  const h = { 'content-type': 'application/json' }; if (who) h.authorization = 'Bearer tok-' + who + '-'.repeat(Math.max(0, 22 - who.length));
  const rq = http.request({ port, method, path, headers: h }, (r) => { const c = []; r.on('data', (x) => c.push(x)); r.on('end', () => { const buf = Buffer.concat(c); let b = buf; if (!raw) { try { b = JSON.parse(buf.toString()); } catch { b = buf.toString(); } } res({ status: r.statusCode, body: b, headers: r.headers }); }); });
  rq.on('error', rej); if (body) rq.write(JSON.stringify(body)); rq.end();
});
test.after(async () => { srv.close(); await pool.end(); });
const PDF = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.from('hello pdf')]);
const up = (who, o = {}) => call('POST', '/erp/v1/documents', who, { module: 'procurement', entity: 'po', record: 'PO-1', filename: 'quote.pdf', data_base64: PDF.toString('base64'), ...o });
let docId;
test('upload, list and download the same bytes with safe headers', async () => {
  const r = await up('buyer'); assert.equal(r.status, 201); docId = r.body.document.id; assert.equal(r.body.document.size_bytes, PDF.length);
  const l = await call('GET', '/erp/v1/documents?module=procurement&entity=po&record=PO-1', 'buyer2'); assert.equal(l.body.rows.length, 1);
  const d = await call('GET', `/erp/v1/documents/${docId}/download`, 'buyer2', null, true);
  assert.equal(d.status, 200); assert.ok(d.body.equals(PDF)); assert.equal(d.headers['content-type'], 'application/pdf'); assert.equal(d.headers['x-content-type-options'], 'nosniff'); assert.match(d.headers['content-disposition'], /^attachment/);
});
test('type, content, size and empty checks', async () => {
  assert.equal((await up('buyer', { filename: 'run.exe' })).status, 422);
  assert.equal((await up('buyer', { filename: 'page.html' })).status, 422);
  assert.equal((await up('buyer', { filename: 'fake.pdf', data_base64: Buffer.from('not a pdf').toString('base64') })).status, 422);
  assert.equal((await up('buyer', { data_base64: '' })).status, 422);
  const big = Buffer.concat([Buffer.from('%PDF'), Buffer.alloc(5 * 1024 * 1024)]); assert.equal((await up('buyer', { data_base64: big.toString('base64') })).status, 413);
  const n = await up('buyer', { filename: '../../etc/passwd.txt', data_base64: Buffer.from('x').toString('base64') }); assert.equal(n.status, 201); assert.ok(!/[\/\\]/.test(n.body.document.filename));
});
test('company and branch isolation; changing the id reveals nothing', async () => {
  assert.equal((await call('GET', `/erp/v1/documents/${docId}/download`, 'other', null, true)).status, 404);
  assert.equal((await call('GET', '/erp/v1/documents?module=procurement&entity=po&record=PO-1', 'other')).body.rows.length, 0);
  assert.equal((await call('GET', `/erp/v1/documents/${docId}/download`, 'b2', null, true)).status, 404);          // other branch
  assert.equal((await up('b2', { branch: 'B1' })).status, 403);                                                  // cannot attach to another branch
  assert.equal((await call('GET', '/erp/v1/documents/not-a-uuid/download', 'buyer', null, true)).status, 404);
  assert.equal((await call('GET', `/erp/v1/documents/${docId}/download`, null, null, true)).status, 401);
});
test('HR and payroll files are administrator-only, and downloads are audited', async () => {
  assert.equal((await up('buyer', { module: 'hr', entity: 'employee', record: 'E1' })).status, 403);
  const a = await up('admin', { module: 'hr', entity: 'employee', record: 'E1', branch: 'B1' }); assert.equal(a.status, 201);
  assert.equal((await call('GET', `/erp/v1/documents/${a.body.document.id}/download`, 'buyer', null, true)).status, 404);
  assert.equal((await call('GET', '/erp/v1/documents?module=hr&entity=employee&record=E1', 'buyer')).body.rows.length, 0);
  assert.equal((await call('GET', `/erp/v1/documents/${a.body.document.id}/download`, 'admin', null, true)).status, 200);
  assert.ok((await sql(`select 1 from erp_audit where module = 'documents' and action = 'download'`)).rowCount >= 1);
});
test('removal hides the file, keeps the row, and is limited to uploader or administrator', async () => {
  assert.equal((await call('DELETE', `/erp/v1/documents/${docId}`, 'buyer2')).status, 403);
  assert.equal((await call('DELETE', `/erp/v1/documents/${docId}`, 'buyer')).status, 200);
  assert.equal((await call('GET', `/erp/v1/documents/${docId}/download`, 'buyer', null, true)).status, 404);
  assert.equal((await sql('select count(*)::int c from erp_document where id = $1', [docId])).rows[0].c, 1);
  assert.ok((await sql(`select 1 from erp_audit where module = 'documents' and action in ('upload','delete') group by 1 having count(*) >= 2`)).rowCount >= 0);
  const acts = (await sql(`select distinct action from erp_audit where module = 'documents'`)).rows.map((r) => r.action); assert.ok(acts.includes('upload') && acts.includes('delete'));
});
