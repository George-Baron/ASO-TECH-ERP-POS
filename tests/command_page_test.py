# Command centre page (command.html) against a mocked warehouse server. Run: python3 tests/command_page_test.py
import json, os, shutil, tempfile, threading, http.server, functools
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
tmp = tempfile.mkdtemp(); shutil.copy(os.path.join(ROOT, 'command.html'), tmp)
open(os.path.join(tmp, 'config.js'), 'w').write("window.ASO_CONFIG={url:'https://sb.test',key:'" + 'k' * 40 + "',wms:'https://wms.test'};")
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=tmp); H.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:%d/command.html' % srv.server_address[1]
fails = []
def chk(n, c, d=''):
    print(('PASS ' if c else 'FAIL ') + n + ('' if c else '  ' + str(d)))
    if not c: fails.append(n)
S = {'role': 'manager', 'level': 'suggest', 'findings': [
    {'id': 'F1', 'agent': 'expiry', 'severity': 'high', 'title': 'Milk <img src=x onerror=window.__x=1> lot A expired', 'action': {'kind': 'hold'}},
    {'id': 'F2', 'agent': 'shortage', 'severity': 'high', 'title': 'Order DO-1 cannot be filled', 'action': None}], 'calls': []}
def wms(route):
    req = route.request; path = req.url.split('/wms/v1')[1].split('?')[0]
    def js(o, code=200): route.fulfill(status=code, content_type='application/json', body=json.dumps(o), headers={'access-control-allow-origin': '*'})
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    if req.headers.get('authorization') != 'Bearer TOK': return js({'error': 'Sign in first'}, 401)
    body = json.loads(req.post_data) if req.post_data else {}; S['calls'].append((req.method, path, body, req.headers.get('idempotency-key')))
    if path == '/me': return js({'id': 'u', 'role': S['role'], 'branch': 'B1', 'name': 'Mgr'})
    if path == '/command': return js({k: 1 for k in ['stock_value','orders_waiting','orders_picked','orders_loaded','asn_open','receiving_units','open_replen_tasks','open_counts','quarantine_units','returns_7d','open_packages','open_shipments']} | {'findings_high': len(S['findings']), 'stock_value': 1234567})
    if path == '/agents/findings': return js(S['findings'])
    if path == '/agents' and req.method == 'GET': return js([{'agent': a, 'level': S['level'] if a == 'expiry' else 'observe', 'threshold': 50000, 'may_act': a in ('replenish', 'xdock')} for a in ['replenish','shortage','expiry','putaway','xdock','count','anomaly']])
    if path == '/agents/level':
        if S['role'] != 'manager': return js({'error': 'Only a manager or administrator can do this'}, 403)
        S['level'] = body['level']; return js({})
    if path == '/agents/run': return js({'expiry': {'new': 2, 'level': 'suggest'}, 'count': {'new': 1, 'level': 'observe'}})
    if path.endswith('/accept'): S['findings'] = [f for f in S['findings'] if f['id'] != path.split('/')[3]]; return js({'status': 'done'})
    if path.endswith('/dismiss'): S['findings'] = [f for f in S['findings'] if f['id'] != path.split('/')[3]]; return js({'status': 'dismissed'})
    return js({'error': 'nope'}, 404)
def sb(route):
    req = route.request
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    b = json.loads(req.post_data)
    if b['password'] == 'good': route.fulfill(status=200, content_type='application/json', body=json.dumps({'access_token': 'TOK'}), headers={'access-control-allow-origin': '*'})
    else: route.fulfill(status=400, content_type='application/json', body='{}', headers={'access-control-allow-origin': '*'})
with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 1100, 'height': 900}); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept('known'))
    ctx.route('https://wms.test/**', wms); ctx.route('https://sb.test/**', sb)
    txt = lambda: pg.evaluate('document.body.innerText'); go = lambda l: (pg.click('button:has-text("%s")' % l), pg.wait_for_timeout(300))
    pg.goto(URL); pg.wait_for_selector('#lf'); pg.fill('#un', 'mgr'); pg.fill('#pw', 'bad'); pg.fill('#br', 'B1'); pg.click('button:has-text("Sign in")'); pg.wait_for_timeout(300)
    chk('wrong password message', 'Wrong username or password' in txt(), txt())
    pg.fill('#pw', 'good'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('text=Findings (2)')
    t = txt(); chk('numbers shown', '1,234,567' in t and 'Orders waiting' in t and 'Urgent findings' in t, t)
    chk('says the assistants are rules, not a language model', 'not a language model' in t)
    chk('finding text is shown as text, not run', pg.evaluate('window.__x') is None and pg.locator('img[src="x"]').count() == 0)
    chk('accept offered only where there is an action at suggest level', pg.locator('button:has-text("Accept")').count() == 1, pg.locator('button:has-text("Accept")').count())
    chk('auto is only offered to replenishment and cross-dock', pg.locator('#lv-replenish option[value=auto]').count() == 1 and pg.locator('#lv-expiry option[value=auto]').count() == 0)
    go('Accept'); c = [x for x in S['calls'] if x[1].endswith('/accept')][0]; chk('accept sent with a key', c[0] == 'POST' and c[3] and len(c[3]) > 10, c)
    chk('finding gone and message shown', 'Findings (1)' in txt() and 'Done.' in txt(), txt())
    go('Dismiss'); d = [x for x in S['calls'] if x[1].endswith('/dismiss')][0]; chk('dismiss sends the reason', d[2] == {'note': 'known'}, d); chk('empty state', 'Nothing needs attention' in txt(), txt())
    pg.select_option('#lv-expiry', 'observe'); pg.wait_for_timeout(300); chk('level change saved', S['level'] == 'observe' and 'Level saved' in txt(), txt())
    go('Check now'); chk('check now reports new findings', 'New findings: 3' in txt(), txt())
    S['role'] = 'warehouse'; S['calls'].clear(); pg.select_option('#lv-expiry', 'suggest'); pg.wait_for_timeout(300); chk('refused level change shows the reason', 'Only a manager' in txt(), txt())
    go('Sign out'); chk('sign out clears the token', pg.evaluate("sessionStorage.getItem('asoCmdTok')") is None and pg.locator('#lf').count() == 1)
    chk('no script errors', not errs, errs); br.close()
shutil.rmtree(tmp); print('fail=%d' % len(fails)); raise SystemExit(1 if fails else 0)
