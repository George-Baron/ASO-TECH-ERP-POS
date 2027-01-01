# Purchasing (server) page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8818;fails=0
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
        psql(f"update records set data = data || '{{\"kind\":\"shop\"}}' where coll='branches' and id='{info['b']}'")
        psql(f"insert into records(coll,id,data,u,branch_id) values ('locations','SHF','{{\"name\":\"Shop floor\",\"type\":\"shop\",\"branchId\":\"{info['b']}\"}}',1,'{info['b']}') on conflict do nothing")
        psql(f"update records set data = data || '{{\"mk\":50,\"price\":15,\"barcode\":\"BC-RC-1\",\"packs\":[{{\"n\":12,\"mk\":30,\"price\":156}}]}}' where coll='products' and id='{info['p']}'")
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        pg.evaluate("()=>{S.branches.find(b=>b.id===cur()).kind='shop'}")
        pg.evaluate("()=>go('po')");pg.wait_for_timeout(1000)
        pg.click('button:text-is("New purchase order")');pg.wait_for_timeout(300)
        t=pg.inner_text('#pn_d');chk('Deliver to offers the shop floor by name','Shop floor' in t,t)
        pg.select_option('#pn_v',info['v']);pg.select_option('.psv_p',info['p']);pg.fill('.psv_q','10');pg.fill('.psv_c','10')
        pg.click('button:text-is("Save as draft")');pg.wait_for_timeout(1500)
        pg.click('#psv_body >> text=Open');pg.wait_for_timeout(800)
        t=pg.inner_text('body');chk('order shows where it goes','Goes to' in t and 'Shop floor' in t,t[:300])
        pg.click('button:text-is("Confirm order")');pg.wait_for_timeout(1500)
        pg.click('#psv_body >> text=Open');pg.wait_for_timeout(800)
        pg.click('button:text-is("Receive goods")');pg.wait_for_timeout(1000)
        t=pg.inner_text('body');chk('receiving sheet shows barcode, cost and markup columns','BC-RC-1' in t and 'Markup' in t and 'Packs' in t,t[:500])
        pg.fill('#rc_scan','BC-RC-1');pg.keyboard.press('Enter');pg.wait_for_timeout(300)
        pg.fill('[data-k=accept]','8');pg.fill('[data-k=cost]','12');pg.fill('[data-k=mk]','60');pg.fill('[data-k=pk]','35');pg.fill('#rc_dn','DN-9')
        pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.inner_text('body');chk('selling price worked out by the server from the markup','19.2' in t and '194.4' in t,t[:600])
        pg.fill('[data-k=costWhy]','Supplier price rose');pg.screenshot(path='/tmp/rc_sheet.png')
        pg.click('button:text-is("Received")');pg.wait_for_timeout(1500)
        t=pg.inner_text('body');chk('sheet is waiting for the manager','Waiting for manager review' in t,t[:300])
        n=psql("select count(*) from records where coll='moves'").stdout.strip();chk('nothing posted before review',n=='0',n)
        pg.click('button:text-is("Close")');pg.wait_for_timeout(300)
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('mgr'))
        pg.evaluate("()=>go('po')");pg.wait_for_timeout(800);pg.click('#psv_tabs >> text=Requisitions');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Receiving sheets")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Open")');pg.wait_for_timeout(900);pg.screenshot(path='/tmp/rc_review.png')
        pg.click('button:text-is("Validate and post")');pg.wait_for_timeout(600);pg.click('button:text-is("Post receipt")');pg.wait_for_timeout(2000)
        q1=psql("select coalesce(sum((data->>'q')::numeric),0) from records where coll='moves' and data->>'loc'='SHF'").stdout.strip()
        chk('stock landed on the shop floor',q1=='8',q1)
        pr=psql(f"select data->>'price' from records where coll='products' and id='{info['p']}'").stdout.strip();chk('new selling price is live',pr=='19.2',pr)
        chk('no page errors',not errs,errs[:3])
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
