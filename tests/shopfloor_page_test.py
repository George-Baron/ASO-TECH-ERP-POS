# Shop-floor page (shopfloor.html) against a mocked server. Run: python3 tests/shopfloor_page_test.py
import json, os, shutil, tempfile, threading, http.server, functools
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
tmp = tempfile.mkdtemp(); shutil.copy(os.path.join(ROOT, 'shopfloor.html'), tmp)
open(os.path.join(tmp, 'config.js'), 'w').write("window.ASO_CONFIG={url:'https://sb.test',key:'" + 'k' * 40 + "',wms:'https://wms.test'};")
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=tmp); H.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:%d/shopfloor.html' % srv.server_address[1]
fails = []
shot = lambda n: pg.screenshot(path=os.path.join(os.environ['SHOTS'], n + '.png'), full_page=True) if os.environ.get('SHOTS') else None
def chk(n, c, d=''):
    print(('PASS ' if c else 'FAIL ') + n + ('' if c else '  ' + str(d)))
    if not c: fails.append(n)
S = {'role': 'supervisor', 'calls': [], 'op': 'pending', 'down': []}
PERMS = {'supervisor': ['mfg.view', 'mfg.stock', 'mfg.floor'], 'warehouse': ['mfg.view']}
def odet(): return {'order': {'id': 'O1', 'no': 'MO-HQ-0001', 'product_id': 'FG', 'product_name': 'Widget <img src=x onerror=window.__z=1>', 'qty': 1000, 'received_qty': 0, 'status': 'released'},
    'lines': [], 'ops': [{'seq': 10, 'name': 'Press', 'workcentre': 'WC1', 'status': S['op'], 'good_qty': 0, 'hours': 0, 'outside': False}, {'seq': 20, 'name': 'Plate', 'workcentre': 'WC4', 'status': 'pending', 'good_qty': 0, 'hours': 0, 'outside': True}], 'tx': []}
def mock(route):
    req = route.request; path = req.url.split('/mfg/v1')[1].split('?')[0]
    def js(o, code=200): route.fulfill(status=code, content_type='application/json', body=json.dumps(o), headers={'access-control-allow-origin': '*'})
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    if req.headers.get('authorization') != 'Bearer TOK': return js({'error': 'Sign in first'}, 401)
    body = json.loads(req.post_data) if req.post_data else {}; S['calls'].append((req.method, path, body, req.headers.get('idempotency-key')))
    if path == '/me': return js({'id': 'u', 'role': S['role'], 'branch': 'B1', 'perms': PERMS[S['role']]})
    if path == '/orders': return js([{'id': 'O1', 'no': 'MO-HQ-0001', 'product_id': 'FG', 'product_name': 'Widget', 'qty': 1000, 'due': '2027-01-30', 'status': 'released'}, {'id': 'O2', 'no': 'MO-HQ-0002', 'product_id': 'FG', 'qty': 5, 'due': '2027-01-30', 'status': 'draft'}])
    if path == '/orders/O1': return js(odet())
    if path == '/orders/O1/ops/10/start': S['op'] = 'in_progress'; return js({'ok': True})
    if path == '/orders/O1/ops/10/report': return js({'ok': True})
    if path == '/orders/O1/ops/10/finish': S['op'] = 'done'; return js({'ok': True})
    if path == '/workcentres': return js([{'id': 'W1', 'code': 'WC1', 'name': 'Press'}])
    if path == '/downtime': return js([d for d in S['down']])
    if path == '/downtime/start': S['down'].append({'id': 'D1', 'workcentre_id': 'W1', 'kind': body['kind'], 'reason': body['reason'], 'end_at': None}); return js({'id': 'D1'})
    if path == '/downtime/D1/end': S['down'] = []; return js({'ok': True})
    return js({'error': 'nope'}, 404)
def sb(route):
    if route.request.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    route.fulfill(status=200, content_type='application/json', body=json.dumps({'access_token': 'TOK'}), headers={'access-control-allow-origin': '*'})
with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 800, 'height': 1000}, device_scale_factor=2 if os.environ.get('SHOTS') else 1); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    ctx.route('https://wms.test/**', mock); ctx.route('https://sb.test/**', sb)
    txt = lambda: pg.evaluate('document.body.innerText'); go = lambda l: (pg.click('button:has-text("%s")' % l), pg.wait_for_timeout(300))
    pg.goto(URL); pg.wait_for_selector('#lf'); pg.fill('#un', 'sup'); pg.fill('#pw', 'x'); pg.fill('#br', 'B1'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('text=MO-HQ-0001')
    chk('only released orders are listed', 'MO-HQ-0002' not in txt())
    go('Open'); pg.wait_for_selector('text=Press')
    chk('product name escaped', pg.evaluate('window.__z') is None and pg.locator('img[src="x"]').count() == 0)
    chk('outside operation cannot be worked on the floor', 'Outside work: the office sends and receives this one.' in txt())
    shot('shop_order')
    go('Start'); pg.wait_for_selector('#g10'); chk('start called, report form shown', any(c[1].endswith('/ops/10/start') for c in S['calls']))
    go('Save report'); chk('empty report refused on the page', 'Enter what was made or the hours.' in txt() and not any(c[1].endswith('/report') for c in S['calls']))
    pg.fill('#g10', '1000'); pg.fill('#h10', '42.5'); go('Save report'); r = [c for c in S['calls'] if c[1].endswith('/report')][-1]
    chk('report sends numbers and an idempotency key', r[2]['good'] == 1000 and r[2]['hours'] == 42.5 and r[3], r)
    go('Finish operation'); chk('finished', 'Operation finished.' in txt(), txt()[:300])
    shot('shop_running')
    go('← Orders'); pg.fill('#d_r', 'belt broke'); go('Report a stoppage'); chk('stoppage listed', 'belt broke' in txt(), txt()[:400])
    shot('shop_stoppage')
    go('Back running'); chk('stoppage cleared', 'belt broke' not in txt())
    pg.set_viewport_size({'width': 390, 'height': 800}); chk('no sideways scroll on a phone', pg.evaluate('document.documentElement.scrollWidth <= window.innerWidth + 2'))
    S['role'] = 'warehouse'; go('Sign out'); pg.fill('#un', 'wh'); pg.fill('#pw', 'x'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('text=MO-HQ-0001')
    chk('viewer cannot report stoppages', pg.locator('button:has-text("Report a stoppage")').count() == 0 and 'can look at orders but not report work' in txt())
    go('Sign out'); chk('sign out clears the token', pg.evaluate("sessionStorage.getItem('asoFloorTok')") is None)
    chk('no script errors', not errs, errs); br.close()
print('fail=%d' % len(fails)); raise SystemExit(1 if fails else 0)
