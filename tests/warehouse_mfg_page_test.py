# Warehouse and Manufacturing pages: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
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
        pg.on('dialog',lambda d:d.accept('Test reason'))
        def r(route):
            u=route.request.url
            if u.endswith('config.js'):return route.fulfill(body="window.ASO_CONFIG={url:'https://sb.test',key:'k',server:'http://127.0.0.1:%d'};"%PORT,content_type='text/javascript')
            if u.startswith('file:') or '127.0.0.1' in u:return route.continue_()
            route.abort()
        pg.route('**/*',r)
        pg.goto('file://'+os.path.join(ROOT,'index.html'));pg.wait_for_timeout(1200)
        pg.evaluate(SEED);pg.wait_for_timeout(600)
        info=pg.evaluate("()=>{const b=cur(),p=S.products[0],v=S.partners.find(x=>x.type!=='customer'&&x.id!=='P_walkin')||S.partners[0];return {b,p:p.id,pn:p.name,v:v.id,vn:v.name}}")
        q=lambda s:s.replace("'","''")
        ok=psql(f"insert into records(coll,id,data,u,branch_id) values ('branches','{info['b']}','{{\"name\":\"Main\",\"code\":\"MAIN\",\"kind\":\"warehouse\"}}',1,'{info['b']}'),('products','{info['p']}','{{\"name\":\"{q(info['pn'])}\",\"sku\":\"S1\",\"cost\":10}}',1,'{info['b']}'),('partners','{info['v']}','{{\"name\":\"{q(info['vn'])}\",\"type\":\"vendor\"}}',1,NULL),('accounts','2110','{{\"name\":\"GRNI\"}}',1,NULL),('accounts','5200','{{\"name\":\"Var\"}}',1,NULL),('accounts','1300','{{\"name\":\"VAT\"}}',1,NULL),('accounts','2100','{{\"name\":\"AP\"}}',1,NULL),('accounts','1200','{{\"name\":\"Inv\"}}',1,NULL)")
        chk('test records inserted',ok.returncode==0,ok.stderr)
        ids=pg.evaluate("()=>S.products.slice(0,15).map(p=>[p.id,p.name])")
        vals=",".join("('products','%s','{\"name\":\"%s\",\"sku\":\"X\",\"cost\":5}',1,'%s')"%(i,n.replace("'","''").replace('"',''),info['b']) for i,n in ids if i!=info['p'])
        psql("insert into records(coll,id,data,u,branch_id) values "+vals+" on conflict do nothing")
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        chk('Warehouse and Manufacturing each appear once in the menu',pg.evaluate("()=>NAV.filter(n=>n[1]==='Warehouse').length===1&&NAV.filter(n=>n[1]==='Manufacturing').length===1"))
        pg.evaluate("()=>go('wms')");pg.wait_for_timeout(1500)
        chk('Warehouse heading and status',pg.inner_text('#main').count('Warehouse')>0 and 'Warehouse status' in pg.inner_text('#main'),pg.inner_text('#main')[:300])
        pg.screenshot(path='/tmp/wh_overview.png')
        pg.click('button:text-is("Locations")');pg.wait_for_timeout(800)
        pg.click('button:text-is("New location")');pg.wait_for_timeout(300)
        pg.fill('#sgf0','BIN-A1');pg.select_option('#sgf1','bin');pg.click('.modal button:text-is("Save"), #modal button:text-is("Save")') if False else pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('new location saved and listed','BIN-A1' in t,t[:400])
        pg.screenshot(path='/tmp/wh_locations.png')
        for tab in ['Receiving','Picking','Packing & shipping','Counts','Replenishment','Quality','Returns & credit notes','Stock','Alerts & assistants']:
            pg.click(f'button:text-is("{tab}")');pg.wait_for_timeout(700)
            t=pg.inner_text('#main');chk('warehouse tab '+tab+' loads without an error','Not found' not in t and 'Server error' not in t and 'refused' not in t.lower(),t[:300])
        pg.click('button:text-is("Replenishment")');pg.wait_for_timeout(500)
        pg.click('button:text-is("Make tasks now")');pg.wait_for_timeout(1200)
        chk('replenishment run answers',('Tasks made' in pg.inner_text('#main')) or ('Nothing' in pg.inner_text('#main')),pg.inner_text('#main')[:300])
        pg.screenshot(path='/tmp/wh_replen.png')
        pg.click('button:text-is("Tasks & other tools")');pg.wait_for_timeout(600)
        chk('older warehouse tools still reachable',len(pg.inner_text('#main'))>200)
        pg.evaluate("()=>go('mfg')");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('Manufacturing overview loads','Factory today' in t,t[:300])
        pg.screenshot(path='/tmp/mf_overview.png')
        for tab in ['Recipes & routings','Planning','Shop floor','Quality','Maintenance','Reports']:
            pg.click(f'button:text-is("{tab}")');pg.wait_for_timeout(800)
            t=pg.inner_text('#main');chk('manufacturing tab '+tab+' loads without an error','Not found' not in t and 'Server error' not in t and 'Choose a branch' not in t,t[:300])
        pg.click('button:text-is("Recipes & routings")');pg.wait_for_timeout(500)
        pg.click('button:text-is("New bill of materials")');pg.wait_for_timeout(300)
        pg.fill('#sgf1','Test recipe');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('bill of materials created and listed','Test recipe' in t,t[:400])
        pg.screenshot(path='/tmp/mf_recipes.png')
        pg.click('button:text-is("Components")');pg.wait_for_timeout(300)
        n=pg.evaluate("()=>document.querySelectorAll('#sgf0 option').length");pg.select_option('#sgf0',index=n-1);pg.fill('#sgf1','2');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        pg.click('button:text-is("Submit")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('recipe submitted','submitted' in t,t[-400:])
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('mgr'));pg.click('button:text-is("Recipes & routings")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Approve")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('a different person approved the recipe','approved' in t,t[-400:])
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        pg.screenshot(path='/tmp/mf_recipes.png')
        pg.click('button:text-is("Planning")');pg.wait_for_timeout(500)
        pg.click('button:text-is("Run material planning")');pg.wait_for_timeout(300);pg.click('button:text-is("Save")');pg.wait_for_timeout(1800)
        t=pg.inner_text('#main');chk('material planning run answers','Planning run finished' in t or 'Material planning runs' in t,t[:300])
        pg.screenshot(path='/tmp/mf_planning.png')
        pg.click('button:text-is("Production orders")');pg.wait_for_timeout(500)
        pg.click('button:text-is("New production order")');pg.wait_for_timeout(300);pg.fill('#sgf1','5');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('production order created from the approved recipe','Order created' in t and 'MO-' in t or 'Release' in t,t[-500:])
        pg.screenshot(path='/tmp/mf_orders.png')
        chk('no script errors',not errs,errs)
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
