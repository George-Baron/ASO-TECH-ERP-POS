# Settings "Sign-in history and locks" panel against a real gateway. Run from repo root: python3 tests/identity_panel_test.py
import os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8797;fails=0
def chk(n,ok,x=''):
    global fails
    print(('PASS ' if ok else 'FAIL ')+n,x if not ok else '')
    if not ok:fails+=1
srv=subprocess.Popen(['node','render-server/test/erp_dev_server.mjs'],cwd=ROOT,env=dict(os.environ,PORT=str(PORT)),stdout=subprocess.PIPE,text=True)
try:
    t0=time.time();ready=False
    while time.time()-t0<60:
        if 'READY' in srv.stdout.readline():ready=True;break
    chk('test server started',ready)
    TOK=lambda w:'tok-'+w+'-'*(22-len(w))
    with sync_playwright() as p:
        b=p.chromium.launch();pg=b.new_page(viewport={'width':1100,'height':900});errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        def r(route):
            u=route.request.url
            if u.endswith('config.js'):return route.fulfill(body="window.ASO_CONFIG={url:'https://sb.test',key:'k',server:'http://127.0.0.1:%d'};"%PORT,content_type='text/javascript')
            if u.startswith('file:') or '127.0.0.1' in u:return route.continue_()
            route.abort()
        pg.route('**/*',r)
        pg.goto('file://'+os.path.join(ROOT,'index.html'));pg.wait_for_timeout(1200)
        pg.evaluate(SEED);pg.wait_for_timeout(600)
        tok=lambda w:pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK(w))
        tok('cash');pg.evaluate("()=>API.loginOk()");
        for i in range(5):pg.evaluate("()=>API.loginFailed('c')")
        pg.wait_for_timeout(500)
        e=pg.evaluate("async()=>{try{await API.me();return 'ok'}catch(e){return [e.code,e.status]}}")
        chk('five reported failures lock the account on the server',e==['ERP_LOCKED',423],e)
        tok('admin');pg.evaluate("()=>go('set')");pg.wait_for_timeout(500)
        pg.click('text=Show recent sign-ins and locks');pg.wait_for_timeout(1000)
        t=pg.inner_text('#id_out');chk('panel lists the locked user and recent events',('Locked now' in t) and 'Cash' in t and 'failed' in t,t[:300])
        pg.screenshot(path='/tmp/identity_panel.png',full_page=True)
        pg.click('button:text-is("Unlock")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#id_out');chk('administrator unlocks from the panel','No one is locked' in t,t[:200])
        tok('cash');e=pg.evaluate("async()=>{try{return (await API.me()).user.role}catch(e){return e.code}}");chk('user can use the server again',e=='sales',e)
        chk('no page errors',not errs,errs);b.close()
finally:
    srv.terminate()
print('fail=%d'%fails);sys.exit(1 if fails else 0)
