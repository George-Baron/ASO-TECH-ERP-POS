# Report builder page (reports.html) against a mocked Supabase. Run: python3 tests/reports_page_test.py   (SHOTS=dir saves screenshots)
import json, os, re, shutil, tempfile, threading, http.server, functools
from urllib.parse import urlparse, parse_qs
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
tmp = tempfile.mkdtemp(); shutil.copy(os.path.join(ROOT, 'reports.html'), tmp)
open(os.path.join(tmp, 'config.js'), 'w').write("window.ASO_CONFIG={url:'https://sb.test',key:'" + 'k' * 40 + "'};")
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=tmp); H.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:%d/reports.html' % srv.server_address[1]
fails = []
def chk(n, c, d=''):
    print(('PASS ' if c else 'FAIL ') + n + ('' if c else '  ' + str(d)))
    if not c: fails.append(n)
shot = lambda n: pg.screenshot(path=os.path.join(os.environ['SHOTS'], n + '.png'), full_page=True) if os.environ.get('SHOTS') else None
def sale(i, date, total, cust, lines, extra=None):
    d = {'no': 'POS-%d' % i, 'date': date, 'total': total, 'custId': cust, 'branchId': 'B1', 'method': 'cash', 'lines': lines}; d.update(extra or {})
    return {'id': 'S%d' % i, 'branch_id': 'B1', 'data': d}
DATA = {
 'sales': [sale(1, '2026-11-03', 1000, 'C1', [{'p': 'P1', 'q': 2, 'net': 600}, {'p': 'P2', 'q': 1, 'net': 400}]),
           sale(2, '2026-11-20', 500.5, 'C2', [{'p': 'P1', 'q': 1, 'net': 300.5}, {'p': 'P2', 'q': 1, 'net': 200}], {'note': '=HYPERLINK("http://x")'}),
           sale(3, '2026-12-01', 250, 'C1', [{'p': 'P2', 'q': 5, 'net': 250}], {'note': '<img src=x onerror=window.__x=1>'})],
 'products': [{'id': 'P1', 'branch_id': None, 'data': {'name': 'Rice 50kg'}}, {'id': 'P2', 'branch_id': None, 'data': {'name': 'Beans <b>bold</b>'}}],
 'partners': [{'id': 'C1', 'branch_id': None, 'data': {'name': 'Ada Stores'}}, {'id': 'C2', 'branch_id': None, 'data': {'name': 'Walk-in Customer'}}],
 'moves': [{'id': 'M%05d' % i, 'branch_id': 'B1', 'data': {'p': 'P1', 'q': 1, 'type': 'sale', 'date': '2026-12-01'}} for i in range(1500)]}
S = {'writes': [], 'urls': [], 'authed': True}
def sb(route):
    req = route.request; u = urlparse(req.url); H_ = {'access-control-allow-origin': '*'}
    js = lambda o, c=200: route.fulfill(status=c, content_type='application/json', body=json.dumps(o), headers=H_)
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    if u.path == '/auth/v1/token':
        b = json.loads(req.post_data); return js({'access_token': 'TOK'}) if b['password'] == 'good' and b['email'] == 'mgr@aso-tech.app' else js({'error': 'bad'}, 400)
    if req.method != 'GET': S['writes'].append((req.method, u.path)); return js({}, 405)
    if req.headers.get('authorization') != 'Bearer TOK': return js({'message': 'JWT'}, 401)
    q = parse_qs(u.query); coll = q['coll'][0].replace('eq.', ''); off = int(q['offset'][0]); lim = int(q['limit'][0]); S['urls'].append((coll, off))
    return js(DATA.get(coll, [])[off:off + lim])
with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 1100, 'height': 900}, device_scale_factor=2 if os.environ.get('SHOTS') else 1, accept_downloads=True); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept('Dec check'))
    ctx.route('https://sb.test/**', sb)
    txt = lambda: pg.evaluate('document.body.innerText')
    pg.goto(URL); pg.wait_for_selector('#lf'); pg.fill('#un', 'mgr'); pg.fill('#pw', 'bad'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('text=Wrong username or password')
    chk('wrong password refused', True)
    pg.fill('#un', 'mgr'); pg.fill('#pw', 'good'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('text=Read only')
    chk('no users, audit or settings offered', not any(w in pg.inner_text('#q_coll').lower() for w in ['users', 'audit', 'settings', 'sessions']))
    pg.click('button:has-text("Load data")'); pg.wait_for_selector('text=3 record(s) loaded')
    pg.select_option('#q_pre', label='Sales by month'); pg.wait_for_selector('text=Result')
    t = txt()
    chk('sales by month: November total 1,500.5 from 2 sales, December 250', '2026-11' in t and '1500.5' in t and '2026-12' in t and '250' in t)
    shot('rb_month')
    pg.select_option('#q_pre', label='Top products sold'); pg.wait_for_selector('text=Rice 50kg')
    t = txt()
    chk('top products show names, not codes', 'Rice 50kg' in t and 'Beans <b>bold</b>' in t and 'P1' not in pg.inner_text('table'))
    rows = pg.evaluate("[...document.querySelectorAll('tbody tr')].map(r=>[...r.cells].map(c=>c.innerText))")
    chk('exact product totals (Rice 3 units 900.5, Beans 7 units 850)', ['Rice 50kg', '3', '900.5'] in rows and ['Beans <b>bold</b>', '7', '850'] in rows, rows)
    chk('product name with markup shown as text', pg.locator('tbody b').count() == 0 and pg.evaluate('window.__x') is None)
    shot('rb_products')
    # plain list with a filter and the formula / script text cells
    pg.select_option('#q_grp', ''); pg.select_option('#q_ex', '')
    pg.click('button:has-text("+ Add a filter")'); pg.select_option('[data-k=f]', 'total'); pg.select_option('[data-k=op]', '>='); pg.fill('[data-k=v]', '300'); pg.dispatch_event('[data-k=v]', 'change')
    pg.select_option('#q_cols', ['no', 'total', 'note']); pg.click('button:has-text("Run report")'); pg.wait_for_selector('text=POS-2')
    t = txt(); chk('filter keeps only totals at least 300', 'POS-1' in t and 'POS-2' in t and 'POS-3' not in t)
    with pg.expect_download() as dl: pg.click('button:has-text("Download CSV")')
    csv = open(dl.value.path(), encoding='utf-8').read()
    chk('csv neutralises =HYPERLINK', "'=HYPERLINK" in csv and ',=HYPERLINK' not in csv and '\n=' not in csv, csv)
    chk('csv header and row exact', csv.lstrip('\ufeff').splitlines()[0] == 'no,total,note' and 'POS-1,1000,' in csv, csv)
    pg.fill('[data-k=v]', '0'); pg.dispatch_event('[data-k=v]', 'change'); pg.select_option('#q_cols', ['no', 'note']); pg.click('button:has-text("Run report")'); pg.wait_for_selector('text=POS-3')
    chk('script text in a record is shown as text and not run', pg.evaluate('window.__x') is None and pg.locator('img[src="x"]').count() == 0 and '<img src=x' in txt())
    shot('rb_list')
    # save, reload, import
    pg.click('button:has-text("Save this report")'); pg.wait_for_selector('text=Saved on this device')
    chk('saved report offered', 'Dec check' in pg.inner_text('#q_sav'))
    pg.click('button:has-text("Export saved reports")'); ex = pg.input_value('#iot'); chk('export holds the report', 'Dec check' in ex)
    pg.click('button:has-text("Import")'); pg.fill('#iot', '[{"name":"Bad","q":{"coll":"users","filters":[],"aggs":[]}},{"name":"Good","q":{"coll":"po","filters":[{"f":"x","op":"DROP","v":1}],"aggs":[{"fn":"evil","f":"a"}],"group":"supId","limit":99999}}]'); pg.click('button:has-text("Add them")'); pg.wait_for_selector('text=1 report(s) added')
    sv = pg.evaluate("JSON.parse(localStorage.getItem('asoSavedReports'))"); good = [s for s in sv if s['name'] == 'Good'][0]['q']
    chk('import refuses a type that is not allowed and cleans odd values', all(s['name'] != 'Bad' for s in sv) and good['filters'][0]['op'] == '=' and good['aggs'][0]['fn'] == 'count' and good['limit'] == 5000, good)
    pg.click('button:has-text("Import")'); pg.fill('#iot', 'not json'); pg.click('button:has-text("Add them")'); pg.wait_for_selector('text=not a list of saved reports')
    # paging
    pg.select_option('#q_coll', 'moves'); pg.click('button:has-text("Load data")'); pg.wait_for_selector('text=1500 record(s) loaded')
    chk('all 1,500 rows fetched in 2 pages', ('moves', 0) in S['urls'] and ('moves', 1000) in S['urls'])
    chk('nothing was ever written', S['writes'] == [], S['writes'])
    # engine unit checks
    ev = lambda js: pg.evaluate(js)
    chk('text compare of dates and numbers', ev("__rb.test('2026-12-01','>=','2026-11-30')&&__rb.test('10','>','9')&&!__rb.test('5','>','9')&&__rb.test('','empty','')&&__rb.test('Ada Stores','contains','ada')"))
    chk('csv cell quoting', ev("__rb.csvCell('a,b')")=='"a,b"' and ev("__rb.csvCell('+1')")=="'+1" and ev("__rb.csvCell('-5')")=="'-5" and ev("__rb.csvCell('@x')")=="'@x")
    # session expiry
    S['authed'] = False; pg.evaluate("sessionStorage.setItem('asoRepTok','OLD')"); pg.reload(); pg.wait_for_selector('button:has-text("Load data")')
    pg.click('button:has-text("Load data")'); pg.wait_for_selector('#lf'); chk('expired session sends you back to sign in', True)
    chk('no page errors', not errs, errs)
    br.close()
print('fail=%d' % len(fails)); raise SystemExit(1 if fails else 0)
