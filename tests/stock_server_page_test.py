# Stock (server) page: real gateway on a test database, real browser. Run from repo root: python3 tests/stock_server_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8797;fails=0
def chk(n,ok,x=''):
    global fails
    print(('PASS ' if ok else 'FAIL ')+n,x if not ok else '')
    if not ok:fails+=1
def psql(s):
    return subprocess.run(['runuser','-u','pgt','--','psql','-h','/tmp','-p','5444','-d','asor_erp_ui','-qAt','-c',s],capture_output=True,text=True)
srv=subprocess.Popen(['node','render-server/test/erp_dev_server.mjs'],cwd=ROOT,env=dict(os.environ,PORT=str(PORT)),stdout=subprocess.PIPE,text=True)
try:
    t0=time.time();ready=False
    while time.time()-t0<60:
        if 'READY' in srv.stdout.readline():ready=True;break
    chk('test server started',ready)
    TOK=lambda w:'tok-'+w+'-'*(22-len(w))
    with sync_playwright() as p:
        b=p.chromium.launch();pg=b.new_page(viewport={'width':1100,'height':800});errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        def r(route):
            u=route.request.url
            if u.endswith('config.js'):return route.fulfill(body="window.ASO_CONFIG={url:'https://sb.test',key:'k',server:'http://127.0.0.1:%d'};"%PORT,content_type='text/javascript')
            if u.startswith('file:') or '127.0.0.1' in u:return route.continue_()
            route.abort()
        pg.route('**/*',r)
        pg.goto('file://'+os.path.join(ROOT,'index.html'));pg.wait_for_timeout(1200)
        pg.evaluate(SEED);pg.wait_for_timeout(600)
        info=pg.evaluate("()=>{const b=cur(),l=S.locations.find(x=>x.branchId===b&&x.type==='bin')||S.locations.find(x=>x.branchId===b),p=S.products[0];return {b,l:l.id,ln:l.name,p:p.id,pn:p.name,sku:p.sku}}")
        q=lambda s:s.replace("'","''")
        ok=psql(f"insert into records(coll,id,data,u,branch_id) values ('branches','{info['b']}','{{\"name\":\"Main\",\"kind\":\"warehouse\"}}',1,'{info['b']}'),('locations','{info['l']}','{{\"name\":\"{q(info['ln'])}\",\"type\":\"bin\",\"branchId\":\"{info['b']}\"}}',1,'{info['b']}'),('products','{info['p']}','{{\"name\":\"{q(info['pn'])}\",\"sku\":\"{q(info['sku'])}\",\"cost\":10,\"reorder\":150}}',1,'{info['b']}')")
        chk('test records inserted',ok.returncode==0,ok.stderr)
        ok=psql(f"select public.wms_post_move('t1','test','admin','{info['b']}','{info['p']}','{info['l']}',100,'receipt','R1',10,'',false)")
        chk('opening stock posted',ok.returncode==0,ok.stderr)
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        chk('No separate server entry in the menu',pg.evaluate("()=>!NAV.some(n=>/server/i.test(n[1]))"))
        pg.evaluate("()=>go('stock')");pg.wait_for_timeout(600)
        pg.fill('#ssk_q',info['sku']);pg.click('#ssk_body button:has-text("Check")');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('ssk_av').innerText")
        chk('availability comes from the server (100 on hand)','100' in t and info['pn'] in t,t)
        pg.screenshot(path='/tmp/sstock_avail.png')
        pg.click('#ssk_tabs >> text=Valuation');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('ssk_body').innerText")
        chk('valuation total is 1,000','1,000' in t,t[:300])
        pg.click('#ssk_tabs >> text=Adjustments');pg.wait_for_timeout(600)
        pg.click('button:text-is("New adjustment")');pg.wait_for_timeout(300)
        pg.select_option('#sa_p',info['p']);pg.select_option('#sa_l',info['l']);pg.fill('#sa_q','-5');pg.fill('#sa_r','Damaged in handling');pg.click('button:text-is("Send")');pg.wait_for_timeout(1500)
        t=pg.evaluate("()=>document.getElementById('ssk_body').innerText")
        chk('adjustment is posted and listed',('Damaged in handling' in t) and 'applied' in t.lower(),t[:300])
        pg.click('#ssk_tabs >> text=Availability');pg.fill('#ssk_q',info['sku']);pg.click('#ssk_body button:has-text("Check")');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('ssk_av').innerText")
        chk('available falls to 95 after the adjustment','95' in t,t)
        pg.click('#ssk_tabs >> text=Reorder');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('ssk_body').innerText")
        chk('reorder report lists the product (95 vs level 150)',info['pn'] in t,t[:300])
        pg.click('#ssk_tabs >> text=Data checks');pg.wait_for_timeout(1500)
        t=pg.evaluate("()=>document.getElementById('ssk_body').innerText")
        chk('data checks pass','All checks passed' in t,t[:400])
        pg.screenshot(path='/tmp/sstock_checks.png')
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('cash'))
        pg.click('#ssk_tabs >> text=Valuation');pg.wait_for_timeout(1000)
        t=pg.evaluate("()=>document.getElementById('ssk_body').innerText")
        chk('sales role is refused stock values by the server','cannot see stock values' in t,t[:200])
        chk('no script errors',not errs,errs)
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
