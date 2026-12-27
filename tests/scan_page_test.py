# Mobile scanner page (scan.html) against a mocked warehouse server. Run: python3 tests/scan_page_test.py
import json, os, shutil, tempfile, threading, http.server, functools, re
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
tmp = tempfile.mkdtemp()
shutil.copy(os.path.join(ROOT, 'scan.html'), tmp)
open(os.path.join(tmp, 'config.js'), 'w').write("window.ASO_CONFIG={url:'https://sb.test',key:'" + 'k' * 40 + "',wms:'https://wms.test'};")
H = functools.partial(http.server.SimpleHTTPRequestHandler, directory=tmp)
H.log_message = lambda *a, **k: None
srv = http.server.ThreadingHTTPServer(('127.0.0.1', 0), H); threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = 'http://127.0.0.1:%d/scan.html' % srv.server_address[1]
fails = []
def chk(n, c, d=''):
    print(('PASS ' if c else 'FAIL ') + n + ('' if c else '  ' + str(d)));
    if not c: fails.append(n)
EVIL = '<img src=x onerror="window.__x=1">Bolt'
PRODUCTS = {'PKG-1': {'kind': 'package', 'package': {'id': 'PK1', 'no': 'PKG-1', 'status': 'closed', 'do_no': 'DO-1'}},
            'P1CODE': {'kind': 'product', 'product': {'id': 'P1', 'name': EVIL, 'sku': 'B1', 'track': ''}, 'units': 1},
            'MILK': {'kind': 'product', 'product': {'id': 'P2', 'name': 'Milk', 'sku': 'M', 'track': 'lot'}, 'units': 1, 'lot': 'L9', 'expiry': '2027-05-01'},
            'PHONE': {'kind': 'product', 'product': {'id': 'P3', 'name': 'Phone', 'sku': 'PH', 'track': 'serial'}, 'units': 1},
            'LOC-A': {'kind': 'location', 'location': {'id': 'BIN1', 'name': 'A-01', 'type': 'bin', 'status': 'active'}},
            'LOC-B': {'kind': 'location', 'location': {'id': 'BIN2', 'name': 'A-02', 'type': 'bin', 'status': 'active'}}}
state = {'batches': [], 'offline': False, 'refuse': False, 'logins': 0}
def wms(route):
    req = route.request; path = req.url.split('/wms/v1')[1].split('?')[0]; hdr = req.headers
    def js(o, code=200): route.fulfill(status=code, content_type='application/json', body=json.dumps(o), headers={'access-control-allow-origin': '*'})
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    if path == '/batch' and state['offline']: return route.abort()
    if hdr.get('authorization') != 'Bearer TOKEN123': return js({'error': 'Sign in first', 'code': 'WMS_UNAUTHENTICATED'}, 401)
    body = json.loads(req.post_data) if req.post_data else {}
    if path == '/me': return js({'id': 'u1', 'role': 'warehouse', 'branch': 'B1', 'name': 'Ada'})
    if path == '/inbound/orders': return js([{'id': 'PO1', 'no': 'PO-1', 'items': [{'line': 0, 'p': 'P1', 'name': EVIL, 'sku': 'B1', 'track': '', 'q': 50, 'rec': 0}, {'line': 1, 'p': 'P2', 'name': 'Milk', 'sku': 'M', 'track': 'lot', 'q': 10, 'rec': 0}, {'line': 2, 'p': 'P3', 'name': 'Phone', 'sku': 'PH', 'track': 'serial', 'qc': True, 'q': 5, 'rec': 0}]}])
    if path == '/inbound/waiting': return js([{'product': 'P1', 'pname': 'Bolt', 'lot': '', 'qty': 20, 'loc': 'RB'}])
    if path == '/inbound/suggest/P1': return js({'product': 'P1', 'loc': 'BIN1'})
    if path == '/locations': return js([{'id': 'BIN1', 'name': 'A-01'}, {'id': 'BIN2', 'name': 'A-02'}])
    if path == '/stock':
        q = req.url.split('?')[1] if '?' in req.url else ''
        if 'loc=BIN1' in q: return js([{'product': 'P1', 'pname': EVIL, 'loc': 'BIN1', 'loc_name': 'A-01', 'lot': '', 'qty': 25}])
        if 'product=P1' in q: return js([{'product': 'P1', 'pname': EVIL, 'loc': 'BIN1', 'loc_name': 'A-01', 'lot': '', 'qty': 25}, {'product': 'P1', 'pname': EVIL, 'loc': 'RB', 'loc_name': 'RECEIVING', 'lot': '', 'qty': 20}])
        return js([{'product': 'P1', 'pname': 'Bolt', 'loc': 'RB', 'loc_name': 'RECEIVING', 'lot': '', 'qty': 20}])
    if path == '/picking/orders': return js([{'id': 'D1', 'no': 'DO-1', 'customer': 'Acme', 'lines': 2, 'held': 0, 'wave': None}])
    if path == '/picking/waves': return js([])
    if path == '/picking/reserve': state['reserved'] = body; return js({'do': 'D1', 'holds': 2})
    if path == '/picking/list': return js([{'id': 'R1', 'do_no': 'DO-1', 'product': 'P1', 'pname': 'Bolt', 'loc': 'BIN1', 'loc_name': 'A-02', 'lot': '', 'qty': 10, 'status': 'active'}, {'id': 'R2', 'do_no': 'DO-1', 'product': 'P1', 'pname': 'Bolt', 'loc': 'BIN2', 'loc_name': 'A-10', 'lot': '', 'qty': 5, 'status': 'active'}])
    if path == '/picking/confirm':
        state.setdefault('picks', []).append((body, hdr.get('idempotency-key')))
        if state.get('pickoffline'): return route.abort()
        return js({'reservation': body['reservation'], 'picked': body['qty'], 'short': 10 - body['qty'] if body['reservation'] == 'R1' else 0, 'reallocated': False, 'order_complete': False})
    if path == '/replen/tasks': return js([] if state.get('replDone') == 2 else [{'id': 'T1', 'no': 'RPL-HQ-W-0001', 'product': 'P1', 'pname': 'Bolt', 'from_loc': 'BIN1', 'from_name': 'A-01', 'to_loc': 'BIN2', 'to_name': 'A-02', 'lot': '', 'qty': 20, 'status': 'open'}, {'id': 'T2', 'no': 'RPL-HQ-W-0002', 'product': 'P1', 'pname': 'Bolt', 'from_loc': 'BIN1', 'from_name': 'A-01', 'to_loc': 'BIN2', 'to_name': 'A-02', 'lot': '', 'qty': 5, 'status': 'open'}][state.get('replDone', 0):])
    if path == '/replen/confirm': state.setdefault('repls', []).append((body, hdr.get('idempotency-key'))); state['replDone'] = state.get('replDone', 0) + 1; return js({'task': 'RPL', 'moved': body['qty'], 'short': 0})
    if path == '/xdock/plan': return js([] if state.get('xapplied') else [{'product': 'P1', 'pname': 'Bolt', 'do': 'D1', 'do_no': 'DO-1', 'customer': 'Acme', 'qty': 10}])
    if path == '/xdock/apply': state['xapplied'] = body; return js({'do': 'D1', 'qty': 10})
    if path == '/counts' and req.method == 'GET': return js([{'id': 'C1', 'no': 'CNT-HQ-W-0001', 'bins': 1, 'lines': 2, 'uncounted': 2}])
    if path == '/counts/C1': return js({'id': 'C1', 'no': 'CNT-HQ-W-0001', 'locs': ['BIN1'], 'lines': [{'id': 'L1', 'counted': 7 if state.get('csub') else None}, {'id': 'L2', 'counted': None}]})
    if path == '/counts/C1/submit': state['csub'] = (body, hdr.get('idempotency-key')); return js({'count': 'CNT', 'counted': body['qty']})
    if path == '/counts/C1/close': state['cclose'] = True; return js({'status': 'review'})
    if path == '/returns/receive': state['ret'] = body; return js({'return': 'RET-HQ-W-0001'})
    if path == '/quality/hold': state['qh'] = body; return js({'hold': 'QH-HQ-W-0001'})
    if path == '/packing/orders': return js([{'id': 'D1', 'no': 'DO-1', 'customer': 'Acme', 'picked': 10, 'packed': 0}])
    if path.startswith('/packing/items/'):
        n = state.get('packed', 0); return js([{'product': 'P1', 'pname': 'Bolt', 'lot': '', 'picked': 10, 'packed': n}])
    if path == '/packing/add': state['packed'] = state.get('packed', 0) + body['qty']; state['packadd'] = body; return js({'id': 'PK1', 'no': 'PKG-1', 'status': 'open', 'lines': [{'product': 'P1', 'lot': '', 'qty': state['packed']}]})
    if path == '/packing/close': state['packclose'] = body; return js({'id': 'PK1', 'no': 'PKG-1', 'status': 'closed'})
    if path == '/shipments' and req.method == 'GET': return js([])
    if path == '/shipments' and req.method == 'POST': state['shipnew'] = body; return js({'id': 'S1', 'no': 'SHP-1', 'vehicle': body['vehicle'], 'driver': body['driver'], 'packages': []})
    if path == '/shipments/S1/add': state['shipadd'] = body; return js({'id': 'S1', 'no': 'SHP-1', 'vehicle': 'LND', 'driver': 'Ade', 'packages': [{'id': 'PK1', 'no': 'PKG-1', 'do_no': 'DO-1'}]})
    if path == '/shipments/S1/dispatch': state['dispatch'] = hdr.get('idempotency-key'); return js({'shipment': 'SHP-1', 'orders': [{'do': 'D1', 'no': 'DO-1'}]})
    if path == '/delivery/orders': return js([{'id': 'D1', 'no': 'DO-1', 'customer': 'Acme', 'shipment': 'SHP-1', 'driver': 'Ade'}])
    if path == '/delivery/pod': state['pod'] = body; return js({'do': 'D1'})
    if path == '/scan/resolve': return js(PRODUCTS.get(body.get('code'), {'kind': 'unknown'}))
    if path == '/batch':
        state['batches'].append(body)
        res = [({'id': i['id'], 'ok': False, 'status': 409, 'code': 'WMS_OVER_RECEIPT', 'error': 'At most 5 more can be received'} if state['refuse'] else {'id': i['id'], 'ok': True, 'result': {}}) for i in body['items']]
        return js({'results': res, 'ok': 0 if state['refuse'] else len(res), 'failed': len(res) if state['refuse'] else 0})
    return js({'error': 'nf'}, 404)
def sb(route):
    req = route.request
    if req.method == 'OPTIONS': return route.fulfill(status=204, headers={'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*'})
    b = json.loads(req.post_data); state['logins'] += 1; state['last_email'] = b['email']
    if b['password'] == 'good': route.fulfill(status=200, content_type='application/json', body=json.dumps({'access_token': 'TOKEN123'}), headers={'access-control-allow-origin': '*'})
    else: route.fulfill(status=400, content_type='application/json', body='{"error":"invalid"}', headers={'access-control-allow-origin': '*'})
with sync_playwright() as p:
    b = p.chromium.launch(); ctx = b.new_context(viewport={'width': 390, 'height': 800}); pg = ctx.new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e))); pg.on('dialog', lambda d: d.accept('B1'))
    ctx.route('https://wms.test/**', wms); ctx.route('https://sb.test/**', sb)
    txt = lambda: pg.evaluate('document.body.innerText')
    def scan(code): pg.fill('#sc', code); pg.press('#sc', 'Enter'); pg.wait_for_timeout(250)
    def go(label): pg.click('button:has-text("%s")' % label); pg.wait_for_timeout(250)
    pg.goto(URL); pg.wait_for_selector('#lf')
    pg.fill('#un', 'Ada'); pg.fill('#pw', 'bad'); pg.click('button[type=submit]'); pg.wait_for_timeout(300)
    chk('wrong password shows a message', 'Wrong username or password' in txt(), txt())
    pg.fill('#un', ' Ada '); pg.fill('#pw', 'good'); pg.click('button[type=submit]'); pg.wait_for_selector('text=Receive a delivery')
    chk('username becomes lowercase email on the app domain', state['last_email'] == 'ada@aso-tech.app', state.get('last_email'))
    chk('home shows the signed-in name', 'Ada' in txt())
    # lookup
    go('Look up'); scan('P1CODE'); t = txt()
    chk('lookup product shows stock by bin', 'A-01' in t and 'RECEIVING' in t and '25' in t, t)
    chk('product name with markup is shown as text, not run', pg.evaluate('window.__x') is None and pg.locator('img[src="x"]').count() == 0)
    scan('LOC-A'); chk('lookup bin shows its items', 'Bin A-01' in txt())
    scan('ZZZ'); chk('unknown code says so', 'Code not recognised' in txt())
    go('Menu')
    # receive, with the connection down first
    go('Receive a delivery'); pg.wait_for_selector('text=PO-1'); go('Receive this order')
    scan('MILK'); chk('lot item asks for lot and prefilled expiry', pg.input_value('#lt') == 'L9' and pg.input_value('#ex') == '2027-05-01')
    pg.fill('#qn', '10'); go('Add to this delivery')
    scan('P1CODE'); pg.fill('#qn', '0'); go('Add to this delivery'); chk('zero quantity refused', 'above zero' in txt())
    pg.fill('#qn', '40'); go('Add to this delivery')
    state['offline'] = True; pg.fill('#dn', 'DN-5'); go('Post receipt')
    chk('connection down: receipt waits instead of being lost', '1 waiting to send' in txt(), txt())
    ids1 = json.loads(pg.evaluate("localStorage.getItem('asoScanQ')")); chk('queued with its own id and body', len(ids1) == 1 and ids1[0]['body']['dn'] == 'DN-5' and len(ids1[0]['body']['lines']) == 2 and ids1[0]['body']['lines'][1]['lot'] == 'L9', ids1)
    state['offline'] = False; pg.evaluate("window.dispatchEvent(new Event('online'))"); pg.wait_for_timeout(500)
    chk('back online: sent once and cleared', '1 waiting' not in txt() and json.loads(pg.evaluate("localStorage.getItem('asoScanQ')")) == [], txt())
    sent = [i for bt in state['batches'] for i in bt['items']]; chk('sent item uses the queued id', sent and sent[-1]['id'] == ids1[0]['id'] and sent[-1]['op'] == 'receive')
    chk('batch carries the device id', state['batches'][-1]['device'].startswith('q'))
    # refused
    state['refuse'] = True; go('Receive a delivery'); pg.wait_for_selector('text=PO-1'); go('Receive this order'); scan('P1CODE'); pg.fill('#qn', '99'); go('Add to this delivery'); pg.fill('#dn', 'D'); go('Post receipt'); pg.wait_for_timeout(400)
    chk('refused item is kept with the reason', '1 refused' in txt(), txt()); go('Waiting and refused'); chk('reason visible', 'At most 5 more' in txt())
    state['refuse'] = False; n0 = len(state['batches']); go('Send again'); pg.wait_for_timeout(400); chk('send again works', len(state['batches']) == n0 + 1 and 'Nothing waiting' in txt(), txt())
    go('Menu')
    # serial numbers, quality-check note and pallet number on the receiving screen
    go('Receive a delivery'); pg.wait_for_selector('text=PO-1'); go('Receive this order'); scan('PHONE')
    chk('serial item asks for serial numbers and shows the quality note', pg.locator('#sn').count() == 1 and 'quarantine bin' in txt() and pg.locator('#pl').count() == 1, txt())
    pg.fill('#sn', 'S1\nS2\nS1'); go('Add to this delivery'); chk('repeated serial refused on the phone', 'repeated' in txt(), txt())
    pg.fill('#sn', 'S1\nS2'); pg.fill('#sn', 'S1\nS2'); pg.fill('#pl', '123'); go('Add to this delivery'); chk('short pallet number refused', '18 digits' in txt(), txt())
    pg.fill('#sn', 'S1\nS2'); pg.fill('#pl', '061412340000000014'); go('Add to this delivery'); pg.fill('#dn', 'D7'); n0 = len(state['batches']); go('Post receipt'); pg.wait_for_timeout(500)
    sent = [i for bt in state['batches'][n0:] for i in bt['items']]; ln = sent[-1]['body']['lines'][0] if sent else {}
    chk('serials and pallet number are sent, quantity is the number of serials', ln.get('serials') == ['S1', 'S2'] and ln.get('accept') == 2 and ln.get('sscc') == '061412340000000014', sent)
    # put-away
    go('Put away'); pg.wait_for_selector('#sc'); scan('P1CODE'); t = txt(); chk('suggested bin shown', 'Suggested bin' in t and 'A-01' in t, t)
    scan('LOC-B'); chk('other bin warns', 'Not the suggested bin' in txt()); pg.fill('#qn', '15'); go('Confirm put-away'); pg.wait_for_timeout(300)
    it = state['batches'][-1]['items'][0]; chk('put-away op sent', it['op'] == 'putaway' and it['body'] == {'product': 'P1', 'lot': '', 'qty': 15, 'to': 'BIN2'}, it)
    # move
    go('Move stock'); scan('LOC-A'); chk('shows what is in the bin', 'Bolt' in txt() or '25' in txt()); scan('P1CODE'); scan('LOC-A'); chk('same bin refused', 'different bin' in txt()); scan('LOC-B'); pg.fill('#qn', '5'); go('Confirm move'); pg.wait_for_timeout(300)
    it = state['batches'][-1]['items'][0]; chk('move op sent with from and to', it['op'] == 'move' and it['body']['from'] == 'BIN1' and it['body']['to'] == 'BIN2' and it['body']['qty'] == 5, it)
    # pick
    go('Pick orders'); pg.wait_for_selector('text=DO-1'); go('Pick this order'); pg.wait_for_selector('text=Go to A-02')
    chk('order reserved on first open', state.get('reserved') == {'do': 'D1'}); chk('first line shows bin, item and quantity', 'Go to A-02' in txt() and 'Take 10' in txt() and '2 line(s) left' in txt(), txt())
    scan('LOC-B'); chk('wrong bin refused', 'Wrong bin. Go to A-02' in txt()); scan('LOC-A'); chk('right bin confirmed', 'Bin A-02 confirmed' in txt())
    PRODUCTS['OTHER'] = {'kind': 'product', 'product': {'id': 'P9', 'name': 'Nut', 'sku': 'N', 'track': ''}, 'units': 1}
    scan('OTHER'); chk('wrong item refused', 'Wrong item. Take Bolt' in txt()); scan('P1CODE'); chk('item confirmed', 'Item confirmed' in txt())
    pg.fill('#qn', '11'); go('Confirm pick'); chk('over quantity refused locally', 'from 0 to 10' in txt())
    pg.fill('#qn', '8'); go('Confirm pick'); pg.wait_for_timeout(300)
    k, key = state['picks'][-1]; chk('pick sent with reservation, bin and quantity and a key', k == {'reservation': 'R1', 'loc': 'BIN1', 'qty': 8} and len(key) > 10, k)
    chk('shortage reported to the picker', 'Short by 2' in txt() and 'supervisor' in txt(), txt()); chk('next line is the second bin', 'Go to A-10' in txt() and '1 line(s) left' in txt(), txt())
    state['pickoffline'] = True; scan('LOC-B'); scan('P1CODE'); go('Confirm pick'); pg.wait_for_timeout(300)
    q = json.loads(pg.evaluate("localStorage.getItem('asoScanQ')")); chk('connection lost: pick waits on the phone with the same key', len(q) == 1 and q[0]['op'] == 'pick' and q[0]['id'] == state['picks'][-1][1] and q[0]['body']['qty'] == 5, q)
    chk('picker sees the list finished', 'Everything on this list is picked' in txt(), txt()); state['pickoffline'] = False; go('Done')
    pg.evaluate("window.dispatchEvent(new Event('online'))"); pg.wait_for_timeout(500); chk('queued pick is sent through the batch', state['batches'][-1]['items'][-1]['op'] == 'pick')
    # replenish
    go('Replenish'); pg.wait_for_selector('text=RPL-HQ-W-0001'); chk('task shows source, item, quantity and target', 'Take from A-01' in txt() and 'Bolt' in txt() and 'Move 20 to A-02' in txt(), txt())
    scan('LOC-B'); chk('wrong source bin refused', 'Wrong bin. Go to A-01' in txt()); scan('LOC-A'); chk('source confirmed', 'Source bin confirmed' in txt())
    scan('LOC-A'); chk('wrong target bin refused', 'This goes to A-02' in txt()); scan('LOC-B'); chk('target confirmed', 'Pick bin confirmed' in txt())
    pg.fill('#qn', '21'); go('Confirm move'); chk('over task quantity refused on the phone', 'up to 20' in txt(), txt())
    pg.fill('#qn', '20'); go('Confirm move'); pg.wait_for_timeout(300)
    k, key = state['repls'][-1]; chk('replenish confirm sent with task, bins, quantity and key', k == {'task': 'T1', 'from': 'BIN1', 'to': 'BIN2', 'qty': 20} and len(key) > 10, k)
    chk('next task shown', 'RPL-HQ-W-0002' in txt() and '1 task(s) left' in txt(), txt())
    scan('LOC-A'); scan('LOC-B'); go('Skip this task'); chk('skipping keeps the same single task', 'RPL-HQ-W-0002' in txt())
    # cross-dock
    go('Menu'); go('Cross-dock'); pg.wait_for_selector('text=DO-1'); chk('cross-dock suggestion shown', 'Bolt' in txt() and 'Quantity 10' in txt(), txt())
    go('Hold for this order'); pg.wait_for_timeout(300); chk('cross-dock apply sent', state.get('xapplied') == {'do': 'D1', 'product': 'P1'}); chk('hold confirmed to the user', 'Held 10 of Bolt' in txt(), txt())
    go('Menu')
    # count
    go('Count stock'); pg.wait_for_selector('text=CNT-HQ-W-0001'); go('Count this'); pg.wait_for_selector('#sc')
    scan('LOC-B'); chk('bin outside the count refused', 'not part of this count' in txt(), txt()); scan('LOC-A'); chk('bin accepted', 'Bin: A-01' in txt(), txt())
    scan('P1CODE'); chk('count screen does not reveal the expected quantity', 'expected' not in txt().lower(), txt()); pg.fill('#qn', ''); go('Save count'); chk('empty quantity refused', 'Enter the quantity you counted' in txt(), txt())
    pg.fill('#qn', '7'); go('Save count'); pg.wait_for_timeout(300); cb, key = state['csub']; chk('count sent with bin, product, quantity and key', cb == {'count': 'C1', 'loc': 'BIN1', 'product': 'P1', 'lot': '', 'qty': 7} and len(key) > 10, cb)
    chk('progress updated', 'Saved 7' in txt() and '1 line(s) not counted' in txt(), txt())
    go('Done with this bin'); go('Finish counting'); pg.wait_for_timeout(300); chk('finish sends close and goes home', bool(state.get('cclose')) and 'reviews the differences' in txt(), (state.get('cclose'), txt()))
    # return
    go('Customer return'); scan('P1CODE'); pg.fill('#qn', '2'); go('Receive the return'); chk('reason required', 'why the goods came back' in txt(), txt())
    pg.fill('#qn', '2'); pg.fill('#rs', 'wrong size'); pg.select_option('#ds', 'quarantine'); go('Receive the return'); pg.wait_for_timeout(300)
    chk('return sent with reason and disposition', state['ret'] == {'product': 'P1', 'qty': 2, 'reason': 'wrong size', 'disposition': 'quarantine'} and 'RET-HQ-W-0001' in txt(), state.get('ret'))
    # quality hold
    go('Quality hold'); scan('LOC-A'); scan('P1CODE'); pg.fill('#qn', '3'); pg.fill('#rs', 'damp'); go('Move to quarantine'); pg.wait_for_timeout(300)
    chk('hold sent', state['qh'] == {'product': 'P1', 'lot': '', 'from': 'BIN1', 'qty': 3, 'reason': 'damp'} and 'QH-HQ-W-0001' in txt(), state.get('qh'))
    # pack
    go('Pack'); pg.wait_for_selector('text=DO-1'); go('Pack this order'); pg.wait_for_selector('#sc')
    scan('P1CODE'); pg.fill('#qn', '11'); go('Add to package'); chk('packing more than left refused on the phone', 'from 1 to 10' in txt(), txt())
    pg.fill('#qn', '10'); go('Add to package'); pg.wait_for_timeout(300)
    chk('pack add sent with order, product and quantity', state['packadd']['do'] == 'D1' and state['packadd']['qty'] == 10 and state['packadd']['product'] == 'P1', state.get('packadd'))
    chk('open package number and progress shown', 'PKG-1' in txt() and '10 / 10' in txt(), txt()); pg.fill('#wt', '4.5'); go('Close package'); pg.wait_for_timeout(300)
    chk('close sends weight', state['packclose'] == {'package': 'PK1', 'weight': 4.5}, state.get('packclose')); chk('closed package number shown for labelling', 'Package PKG-1 closed' in txt() and 'Everything is packed' in txt(), txt()); go('Done')
    # dispatch
    go('Dispatch'); pg.wait_for_selector('#vh'); pg.fill('#vh', 'LND-12'); pg.fill('#dr', 'Ade'); go('Start a new shipment'); pg.wait_for_selector('#sc')
    chk('shipment started with vehicle and driver', state['shipnew'] == {'vehicle': 'LND-12', 'driver': 'Ade'}); scan('P1CODE'); chk('a product scan is not accepted as a package', 'not a package label' in txt())
    scan('PKG-1'); chk('package scan adds it to the shipment', state['shipadd'] == {'package': 'PK1'} and 'PKG-1' in txt() and 'DO-1' in txt(), txt())
    go('Dispatch: the vehicle is leaving'); pg.wait_for_timeout(400)
    chk('dispatch sent with a key and reported', state.get('dispatch') and 'Dispatched SHP-1 with 1 order' in txt(), txt())
    # proof of delivery
    go('Proof of delivery'); pg.wait_for_selector('text=DO-1'); go('Record delivery'); go('Confirm delivery received'); chk('receiver name required', 'Enter the name' in txt()); pg.fill('#rc', 'Bola'); pg.fill('#nt', 'Gate 2'); go('Confirm delivery received'); pg.wait_for_timeout(300)
    chk('proof of delivery sent', state['pod'] == {'do': 'D1', 'receiver': 'Bola', 'note': 'Gate 2'}, state.get('pod'))
    # sign out
    go('Menu'); go('Sign out'); chk('sign out clears the token', pg.evaluate("sessionStorage.getItem('asoScanTok')") is None and pg.locator('#lf').count() == 1)
    pg.reload(); chk('reload stays signed out', pg.locator('#lf').count() == 1)
    chk('no script errors', not errs, errs)
    b.close()
shutil.rmtree(tmp); print('fail=%d' % len(fails)); raise SystemExit(1 if fails else 0)
