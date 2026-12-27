# Main app <-> Render server connection: real gateway on a test database, real browser. Run from repo root: python3 tests/server_connection_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8799;fails=0
def chk(n,ok,x=''):
    global fails
    print(('PASS ' if ok else 'FAIL ')+n,x if not ok else '')
    if not ok:fails+=1
env=dict(os.environ,PORT=str(PORT))
srv=subprocess.Popen(['node','render-server/test/erp_dev_server.mjs'],cwd=ROOT,env=env,stdout=subprocess.PIPE,text=True)
try:
    t0=time.time();ready=False
    while time.time()-t0<60:
        l=srv.stdout.readline()
        if 'READY' in l:ready=True;break
    chk('test server started',ready)
    TOK=lambda who:'tok-'+who+'-'*(22-len(who))
    with sync_playwright() as p:
        b=p.chromium.launch();pg=b.new_page(viewport={'width':1000,'height':800});errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        state={'flaky':0,'slow':False}
        def r(route):
            u=route.request.url
            if u.endswith('config.js'):return route.fulfill(body="window.ASO_CONFIG={url:'https://sb.test',key:'k',server:'http://127.0.0.1:%d'};"%PORT,content_type='text/javascript')
            if u.startswith('file:') or '127.0.0.1' in u:return route.continue_()
            if 'flaky.test' in u:
                state['flaky']+=1
                if state['flaky']==1:return route.fulfill(status=503,body='{}',content_type='application/json',headers={'access-control-allow-origin':'*'})
                return route.fulfill(body=json.dumps({'ok':True,'n':state['flaky']}),content_type='application/json',headers={'access-control-allow-origin':'*'})
            if 'slow.test' in u:
                time.sleep(1.2);return route.fulfill(body='{}',content_type='application/json',headers={'access-control-allow-origin':'*'})
            route.abort()
        pg.route('**/*',r)
        pg.goto('file://'+os.path.join(ROOT,'index.html'));pg.wait_for_timeout(1200)
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        m=pg.evaluate("async()=>{const m=await API.me();return [m.user.role,m.user.branch,m.user.company,m.company.id,!!m.request_id]}")
        chk('app reaches the server and the server names the user',m==['admin','ALL','MAIN','MAIN',True],m)
        n=pg.evaluate("async()=>{const a=await API.nextNumber('QTE',{prefix:'QTE'},'k-1'),b=await API.nextNumber('QTE',{prefix:'QTE'},'k-1'),c=await API.nextNumber('QTE',{prefix:'QTE'});return [a.number,b.number,b.replayed,c.number]}")
        chk('a transaction goes through the server (numbering, idempotent retry)',n==['QTE-00001','QTE-00001',True,'QTE-00002'],n)
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('cash'))
        e=pg.evaluate("async()=>{try{await API.audit();return 'allowed'}catch(e){return [e.code,e.status,!!e.requestId]}}")
        chk('server refuses a role without permission, with a request id',e==['ERP_FORBIDDEN',403,True],e)
        pg.evaluate("()=>{API.setTokenProvider(async refresh=>'')}")
        e=pg.evaluate("async()=>{try{await API.me();return 'allowed'}catch(e){return [e.code,e.status,API.expired]}}")
        chk('expired or missing session is reported and flagged',e==['SESSION_EXPIRED',401,True],e)
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        pg.evaluate("()=>{window.ASO_CONFIG.server='http://127.0.0.1:9'}")
        e=pg.evaluate("async()=>{const t=Date.now();try{await API.me();return 'ok'}catch(e){return [e.code,Date.now()-t>500]}}")
        chk('unreachable server: GET retried, then a clear NETWORK error',e[0]=='NETWORK' and e[1],e)
        e=pg.evaluate("async()=>{const t=Date.now();try{await API.nextNumber('QTE',{});return 'ok'}catch(e){return [e.code,Date.now()-t<500]}}")
        chk('a change is never retried automatically',e==['NETWORK',True],e)
        pg.evaluate("()=>{window.ASO_CONFIG.server='http://flaky.test'}")
        f=pg.evaluate("async()=>{const j=await API.get('/health');return j.ok}")
        chk('GET survives one 503 from the server',f is True and state['flaky']==2,state)
        pg.evaluate("()=>{window.ASO_CONFIG.server='http://slow.test';API.timeoutMs=300}")
        e=pg.evaluate("async()=>{try{await API.post('/x',{});return 'ok'}catch(e){return e.code}}")
        chk('slow server: timeout error',e=='TIMEOUT',e)
        pg.evaluate("()=>{window.ASO_CONFIG.server='http://127.0.0.1:%d';API.timeoutMs=20000}"%PORT)
        # settings screen
        pg.evaluate(SEED);pg.wait_for_timeout(600)
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        pg.evaluate("()=>{go('set')}");pg.wait_for_timeout(500)
        has=pg.evaluate("()=>!!document.getElementById('srv_chk')")
        chk('Settings shows the Server connection panel',has)
        if has:
            pg.click('#srv_chk');pg.wait_for_timeout(1200)
            t=pg.inner_text('#srv_out');chk('panel shows what the server sees',('Ada Admin' in t) and 'role admin' in t,t)
            pg.screenshot(path='/tmp/server_connection.png',full_page=False)
        chk('no page errors',not errs,errs);b.close()
finally:
    srv.terminate()
print('fail=%d'%fails);sys.exit(1 if fails else 0)
