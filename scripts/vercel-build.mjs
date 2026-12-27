// Vercel build: copies ONLY the website files into dist/ (never server code, SQL, tests or docs), then writes config.js from Vercel variables.
// If ASO_SUPABASE_URL and ASO_SUPABASE_ANON_KEY are not set, the committed config.js is published as it is.
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync, existsSync } from 'node:fs';
const OUT = 'dist';
rmSync(OUT, { recursive: true, force: true }); mkdirSync(OUT);
for (const f of readdirSync('.')) if (/\.(html|js)$/.test(f) && !/^(vercel|eslint|playwright)\./.test(f)) cpSync(f, `${OUT}/${f}`);
cpSync('js', `${OUT}/js`, { recursive: true });
for (const d of ['icons', 'img', 'assets']) if (existsSync(d)) cpSync(d, `${OUT}/${d}`, { recursive: true });
for (const f of ['manifest.json', 'manifest.webmanifest', 'favicon.ico']) if (existsSync(f)) cpSync(f, `${OUT}/${f}`);

const { ASO_SUPABASE_URL: url, ASO_SUPABASE_ANON_KEY: key, ASO_SERVER_URL: server = '' } = process.env;
if (!url && !key) { console.log('vercel-build: no ASO_* variables set, publishing config.js as committed'); process.exit(0); }
if (!url || !key) { console.error('vercel-build: set BOTH ASO_SUPABASE_URL and ASO_SUPABASE_ANON_KEY'); process.exit(1); }
if (!/^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/.test(url.trim())) { console.error('vercel-build: ASO_SUPABASE_URL must look like https://<project>.supabase.co'); process.exit(1); }
let role = ''; try { role = JSON.parse(Buffer.from(key.split('.')[1], 'base64url').toString()).role; } catch { /* not a JWT */ }
if (role === 'service_role' || /service_role/i.test(key)) { console.error('vercel-build: REFUSED. That is the service_role key. Use the anon (public) key only.'); process.exit(1); }
if (server && !/^https:\/\/[^\s'"]+$/.test(server.trim())) { console.error('vercel-build: ASO_SERVER_URL must start with https://'); process.exit(1); }
const q = (s) => JSON.stringify(String(s).trim().replace(/\/$/, ''));
writeFileSync(`${OUT}/config.js`, `// Generated at build time from Vercel environment variables. Anon key only.\nwindow.ASO_CONFIG = {\n  url: ${q(url)},\n  key: ${q(key)},\n  server: ${q(server)},\n  wms: ${q(server)}\n};\n`);
console.log('vercel-build: wrote config.js for', new URL(url).host, server ? '+ server ' + new URL(server).host : '(no server set)');
