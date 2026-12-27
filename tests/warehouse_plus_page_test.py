# Warehouse tools page (warehouse_plus.html) against a mocked warehouse server. Run: python3 tests/warehouse_plus_page_test.py  (SHOTS=dir saves screenshots)
import json, os, shutil, tempfile, threading, http.server, functools, base64
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
tmp = tempfile.mkdtemp(); shutil.copy(os.path.join(ROOT, 'warehouse_plus.html'), tmp)
open(os.path.join(tmp, 'config.js'), 'w').write("window.ASO_CONFIG={url:'https://sb.test',key:'" + 'k' * 40 + "',wms:'https://wms.test'};")
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=tmp); H.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:%d/warehouse_plus.html' % srv.server_address[1]
fails = []
def chk(n, c, d=''):
    print(('PASS ' if c else 'FAIL ') + n + ('' if c else '  ' + str(d)))
    if not c: fails.append(n)
shot = lambda n: pg.screenshot(path=os.path.join(os.environ['SHOTS'], n + '.png'), full_page=True) if os.environ.get('SHOTS') else None
EVIL = 'Vac<img src=x onerror=window.__x=1>'
import subprocess
_svg = subprocess.run(['node', '-e', "import('./wms/code128.js').then(m=>process.stdout.write(m.svg(m.gs1Numeric('00061412340000000014'),{text:'(00) 061412340000000014',title:'PALLET'})))"], cwd=os.path.join(ROOT, 'render-server'), capture_output=True, text=True).stdout
SVG = _svg.replace('</svg>', '<script>window.__x=2</script></svg>')   # a real barcode with a script planted in it: must never run
PAL = {'id': 'PL1', 'sscc': '061412340000000014', 'status': 'open', 'weight_kg': None, 'shipment_no': None, 'packages': [], 'contents': []}
S = {'role': 'manager', 'calls': [], 'insp': [{'id': 'QC1', 'no': 'QC-HQ-W-0001', 'product': 'P1', 'pname': EVIL, 'qty': 10, 'lot': 'L1', 'src': 'PO-1', 'status': 'pending', 'date': '2026-12-23'}],
     'cn': [{'id': 'CN1', 'no': 'CN-HQ-W-0001', 'status': 'draft', 'qty': 4, 'net': 360, 'tax': 27, 'total': 387, 'pname': 'Bolt', 'customer': 'Acme', 'invoice_no': 'INV-9'}],
     'shp': [{'id': 'SH1', 'no': 'SHP-HQ-W-0001', 'status': 'dispatched', 'carrier': 'DHL Express', 'tracking': 'AB12345'}], 'pal': [dict(PAL)]}
def wms(route):
    req = route.request; path = req.url.split('/wms/v1')[1].split('?')[0]
    def js(o, code=200): route.fulfill(status=code, content_type='application/json', body=json.dumps(o), headers={'access-control-allow-origin': '*'})
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    if req.headers.get('authorization') != 'Bearer TOK': return js({'error': 'Sign in first'}, 401)
    body = json.loads(req.post_data) if req.post_data else {}; S['calls'].append((req.method, path, body, req.headers.get('idempotency-key')))
    if path == '/me': return js({'id': 'u', 'role': S['role'], 'branch': 'B1', 'name': 'Mgr'})
    if path == '/inspections' and req.method == 'GET': return js(S['insp'])
    if path == '/inspections/decide': S['insp'][0]['status'] = 'done'; return js({'inspection': 'QC-HQ-W-0001', 'accepted': body['accept'], 'rejected': 10 - body['accept']})
    if path == '/pallets' and req.method == 'GET': return js(S['pal'])
    if path == '/pallets': p = dict(PAL, id='PL2', sscc='061412340000000021'); S['pal'].append(p); return js(p)
    if path.startswith('/pallets/') and path.endswith('/add'): S['pal'][0].update(packages=[{'id': 'PK1', 'no': 'PKG-1'}], contents=[{'product': 'P1', 'name': 'Bolt', 'lot': '', 'qty': 30}]); return js(S['pal'][0])
    if path.startswith('/pallets/') and path.endswith('/close'): S['pal'][0]['status'] = 'closed'; S['pal'][0]['weight_kg'] = 10; return js(S['pal'][0])
    if path.startswith('/pallets/PL1'): return js(S['pal'][0])
    if path == '/scan/resolve': return js({'kind': 'package', 'package': {'id': 'PK1', 'no': 'PKG-1'}} if body['code'] == 'PKG-1' else {'kind': 'product', 'product': {'id': 'P1', 'name': 'Bolt'}} if body['code'] == 'BOLT' else {'kind': 'unknown'})
    if path.startswith('/labels/'): return js({'kind': 'x', 'id': 'i', 'text': ['PALLET <b>x</b>', 'Status: open'] if 'pallet' in path else ['Bolt'], 'code': 'c', 'human': '(00) 061412340000000014', 'zpl': '^XA^FO30,25^FDBolt^FS^XZ', 'svg': SVG})
    if path == '/carriers' and req.method == 'GET': return js([{'code': 'DHL', 'name': 'DHL Express', 'tracking_url': 'https://t.example/track?n={tracking}', 'active': True}])
    if path == '/carriers': return js({'code': body['code']})
    if path == '/shipments': return js(S['shp'])
    if path == '/shipments/SH1/tracking': return js({'link': 'https://t.example/track?n=AB12345'})
    if path == '/shipments/SH1/track': S['shp'][0]['tracking'] = body['tracking']; return js({'link': 'x'})
    if path == '/alerts/rule' and req.method == 'GET': return js({'min_severity': 'high', 'enabled': True, 'webhook_set': True})
    if path == '/alerts/rule': return js({'branch': 'B1'})
    if path == '/alerts' and req.method == 'GET': return js([{'id': 'AL1', 'severity': 'high', 'title': 'Adjustment <script>window.__x=3</script> far above normal', 'created_at': '2026-12-23T09:00:00Z', 'ack_at': None, 'delivered_at': '2026-12-23T09:01:00Z'}])
    if path.startswith('/alerts/') and path.endswith('/ack'): return js({'id': 'AL1'})
    if path == '/credit-notes' and req.method == 'GET': return js(S['cn'])
    if path == '/credit-notes/decide': S['cn'][0]['status'] = 'approved' if body['decision'] == 'approve' else 'rejected'; return js({'credit_note': 'CN-HQ-W-0001'})
    return js({'error': 'nope ' + path}, 404)
def sb(route):
    if route.request.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    b = json.loads(route.request.post_data); ok = b['password'] == 'good'
    route.fulfill(status=200 if ok else 400, content_type='application/json', body=json.dumps({'access_token': 'TOK'} if ok else {'error': 'bad'}), headers={'access-control-allow-origin': '*'})
with sync_playwright() as p:
    br = p.chromium.launch(); ctx = br.new_context(viewport={'width': 1000, 'height': 800}, device_scale_factor=2 if os.environ.get('SHOTS') else 1, accept_downloads=True); pg = ctx.new_page(); errs = []
    pg.on('pageerror', lambda e: errs.append(str(e))); ctx.route('https://wms.test/**', wms); ctx.route('https://sb.test/**', sb)
    txt = lambda: pg.evaluate('document.body.innerText'); calls = lambda: S['calls']
    def go(label): pg.click('button:has-text("%s")' % label); pg.wait_for_timeout(250)
    pg.goto(URL); pg.fill('#un', 'mgr'); pg.fill('#pw', 'bad'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('text=Wrong username')
    pg.fill('#pw', 'good'); pg.click('button:has-text("Sign in")'); pg.wait_for_selector('text=Inspections')
    pg.wait_for_selector('text=QC-HQ-W-0001'); chk('pending inspection listed, markup in names shown as text', pg.locator('table img').count() == 0 and pg.evaluate('window.__x') is None and 'Vac<img' in txt())
    shot('wp_inspections')
    answers = iter(['7', 'cracked vials']); pg.on('dialog', lambda d: d.accept(next(answers)) if d.type == 'prompt' else d.accept())
    go('Decide'); pg.wait_for_timeout(300); c = [x for x in calls() if x[1] == '/inspections/decide'][-1]
    chk('decision sent with accept, reason, scrap and a key', c[2] == {'inspection': 'QC1', 'accept': 7, 'reason': 'cracked vials', 'disposition': 'scrap'} and c[3], c)
    chk('decided inspection leaves the list', 'Inspection decided' in txt())
    go('Pallets'); pg.wait_for_selector('text=061412340000000014'); shot('wp_pallets')
    go('New pallet'); pg.wait_for_selector('text=061412340000000021'); go('Open'); pg.wait_for_selector('text=Add a package')
    pg.fill('#pk', 'BOLT'); go('Add'); pg.wait_for_selector('text=not a package'); chk('a non-package code is refused', True)
    pg.fill('#pk', 'PKG-1'); go('Add'); pg.wait_for_selector('text=Package added'); chk('package added, contents shown', 'Bolt' in txt() and 'PKG-1' in txt())
    go('Close the pallet'); pg.wait_for_selector('text=Pallet closed'); chk('closed pallet cannot take more', pg.locator('#pk').count() == 0)
    go('Print pallet label'); pg.wait_for_selector('#lk'); chk('label tab prefilled with the SSCC', pg.input_value('#lc') == '061412340000000014' and pg.input_value('#lk') == 'pallet')
    go('Make the label'); pg.wait_for_selector('#labprint')
    img = pg.get_attribute('#labprint img', 'src'); chk('barcode shown as an image, so script inside it cannot run', img.startswith('data:image/svg+xml;base64,') and pg.evaluate('window.__x') is None and pg.locator('#labprint svg').count() == 0)
    chk('label text escaped', pg.locator('#labprint b').count() == 0 and 'PALLET <b>x</b>' in txt())
    shot('wp_label')
    with pg.expect_download() as dl: go('Download for a Zebra')
    chk('zpl file downloads', open(dl.value.path()).read().startswith('^XA') and dl.value.suggested_filename == 'label.zpl')
    go('Carriers and tracking'); pg.wait_for_selector('text=DHL Express'); chk('carriers and shipment tracking link shown', pg.locator('a[href="https://t.example/track?n=AB12345"]').count() == 1 and pg.get_attribute('a:has-text("Track")', 'rel') == 'noopener noreferrer')
    pg.fill('#cc', 'ups'); pg.fill('#cn', 'UPS'); pg.fill('#cu', 'https://ups.example/{tracking}'); go('Save'); pg.wait_for_selector('text=Carrier saved'); c = [x for x in calls() if x[1] == '/carriers' and x[0] == 'POST'][-1]; chk('carrier sent', c[2]['trackingUrl'] == 'https://ups.example/{tracking}' and c[2]['active'] is True, c)
    shot('wp_carriers')
    go('Alerts'); pg.wait_for_selector('text=far above normal'); chk('alert text shown as text', pg.evaluate('window.__x') is None and 'one is saved' in txt() and 'https://' not in pg.inner_text('#rw'))
    pg.select_option('#rs', 'medium'); go('Save'); pg.wait_for_selector('text=Alert settings saved'); c = [x for x in calls() if x[1] == '/alerts/rule' and x[0] == 'POST'][-1]; chk('rule sent', c[2] == {'minSeverity': 'medium', 'enabled': True, 'webhookUrl': ''}, c)
    shot('wp_alerts'); go('Got it'); pg.wait_for_selector('text=Marked as seen'); chk('acknowledge sent', any(x[1] == '/alerts/AL1/ack' for x in calls()))
    go('Credit notes'); pg.wait_for_selector('text=CN-HQ-W-0001'); chk('credit note amounts shown', '387' in txt() and '360' in txt() and 'Acme' in txt()); shot('wp_credit')
    go('Approve'); pg.wait_for_selector('text=approved and posted'); c = [x for x in calls() if x[1] == '/credit-notes/decide'][-1]; chk('approval sent with a key', c[2] == {'id': 'CN1', 'decision': 'approve'} and c[3], c)
    S['cn'][0]['status'] = 'draft'; S['insp'][0]['status'] = 'pending'; S['role'] = 'warehouse'; pg.reload(); pg.wait_for_selector('text=Warehouse tools'); go('Credit notes'); pg.wait_for_selector('text=CN-HQ-W-0001')
    chk('warehouse staff cannot approve', pg.locator('button:has-text("Approve")').count() == 0)
    go('Inspections'); pg.wait_for_selector('text=Only a manager'); chk('inspections: no decide button for staff', pg.locator('button:has-text("Decide")').count() == 0 and 'waiting for a manager' in txt())
    go('Carriers and tracking'); pg.wait_for_selector('text=Shipments'); chk('no carrier form for staff', pg.locator('#cc').count() == 0)
    chk('no page errors', not errs, errs); br.close()
print('fail=%d' % len(fails)); raise SystemExit(1 if fails else 0)
