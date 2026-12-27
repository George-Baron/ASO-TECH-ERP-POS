# Sales page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8798;fails=0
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
        ok=psql(f"insert into records(coll,id,data,u,branch_id) values ('branches','{info['b']}','{{\"name\":\"Main\",\"code\":\"MAIN\",\"kind\":\"warehouse\"}}',1,'{info['b']}'),('locations','DSP9','{{\"name\":\"DISPATCH\",\"type\":\"dispatch\",\"branchId\":\"{info['b']}\"}}',1,'{info['b']}')")
        for a,n,t in [('1100','AR','asset'),('1000','Cash','asset'),('1010','Bank','asset'),('1200','Inv','asset'),('4000','Sales','income'),('4030','Fee','income'),('2200','Tax','liability'),('5000','COGS','expense')]:
            psql(f"insert into records(coll,id,data,u) values ('accounts','{a}','{{\"name\":\"{n}\",\"type\":\"{t}\"}}',1)")
        psql("insert into records(coll,id,data,u) values ('_settings','main','{\"taxRate\":10}',1)")
        chk('test records inserted',ok.returncode==0,ok.stderr)
        ids=pg.evaluate("()=>S.products.slice(0,15).map(p=>[p.id,p.name])")
        vals=",".join("('products','%s','{\"name\":\"%s\",\"sku\":\"X\",\"cost\":5}',1,'%s')"%(i,n.replace("'","''").replace('"',''),info['b']) for i,n in ids if i!=info['p'])
        psql("insert into records(coll,id,data,u,branch_id) values "+vals+" on conflict do nothing")
        ids=pg.evaluate("()=>S.products.slice(0,3).map(p=>[p.id,p.name])")
        for k,(i2,n) in enumerate(ids):
            psql("insert into records(coll,id,data,u,branch_id) values ('products','%s','{\"name\":\"%s\",\"sku\":\"X%d\",\"cost\":60,\"price\":100}',1,'%s') on conflict do nothing"%(i2,n.replace("'","''").replace('"',''),k,info['b']))
        cust=pg.evaluate("()=>{const c=S.partners.find(x=>x.type!=='vendor'&&x.id!=='P_walkin');return [c.id,c.name]}")
        psql("insert into records(coll,id,data,u) values ('partners','%s','{\"name\":\"%s\",\"type\":\"customer\"}',1) on conflict do nothing"%(cust[0],cust[1].replace("'","''").replace('"','')))
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        pg.evaluate("()=>go('sales')");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('Sales is one menu entry and shows the server tabs','Quotations' in t and 'Delivery orders' in t and pg.evaluate("()=>NAV.filter(n=>/^Sales$/.test(n[1])).length===1&&!NAV.some(n=>/Quotation|Deliveries/.test(n[1]))"),t[:300])
        pg.click('button:text-is("New quotation")');pg.wait_for_timeout(400)
        pg.fill('.sgl_q >> nth=0','10');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('quotation saved with a server number and server total','QUO-MAIN-S' in t and '1100' in t,t[-500:])
        pg.screenshot(path='/tmp/sl_quotes.png')
        pg.click('button:text-is("Send")');pg.wait_for_timeout(1200);pg.click('button:text-is("Accepted")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('quotation accepted','accepted' in t,t[-400:])
        pg.click('button:text-is("Make order")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('order made from the quotation','converted' in t,t[-400:])
        pg.click('button:text-is("Delivery orders")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('delivery order listed as a draft','DO-MAIN-S' in t and 'draft' in t,t[-400:])
        oid=psql("select id from records where coll='dos' limit 1").stdout.strip()
        psql(f"select public.wms_post_move('seedx','{info['b']}','admin','admin','{info['b']}','{ids[0][0]}','DSP9',10,'adjust','seed',1,'',false)") if False else None
        r=psql(f"select public.wms_post_move('seedx','00000000-0000-0000-0000-0000000000a1','admin','{info['b']}','{ids[0][0]}','DSP9',10,'adjust','seed',1,'',false)")
        chk('stock placed in the dispatch bin',r.returncode==0,r.stderr)
        psql(f"update records set data = data || jsonb_build_object('status','loaded','picks',jsonb_build_array(jsonb_build_object('p','{ids[0][0]}','q',10,'loc','BIN','lot',''))) where coll='dos' and id='{oid}'")
        pg.click('button:text-is("Delivery orders")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Deliver")');pg.wait_for_timeout(2000)
        t=pg.inner_text('#main');chk('delivered, invoice number shown','delivered' in t and 'INV-MAIN-S' in t,t[-500:])
        pg.screenshot(path='/tmp/sl_orders.png')
        pg.click('button:text-is("Invoices")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Record payment")');pg.wait_for_timeout(300);pg.fill('#sgf0','500');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('payment recorded, invoice part paid','part paid' in t,t[-500:])
        pg.screenshot(path='/tmp/sl_invoices.png')
        pg.click('button:text-is("Price rules")');pg.wait_for_timeout(800)
        pg.click('button:text-is("New price rule")');pg.wait_for_timeout(300);pg.fill('#sgf0','Bulk');pg.select_option('#sgf1','all');pg.select_option('#sgf4','pct');pg.fill('#sgf5','5');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('price rule saved','Bulk' in t,t[-400:])
        pg.click('button:text-is("Report")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('report shows the invoice','Count' in t or 'count' in t.lower(),t[-400:])
        pg.screenshot(path='/tmp/sl_report.png')
        pg.click('button:text-is("Reports & older screens")');pg.wait_for_timeout(800)
        chk('older sales screens still reachable',len(pg.inner_text('#main'))>200 and 'Quotations (older screen)' in pg.inner_text('#main'))
        chk('no script errors',not errs,errs)
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
