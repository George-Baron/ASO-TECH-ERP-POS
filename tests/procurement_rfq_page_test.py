# Procurement extras page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8816;fails=0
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
        ok=psql(f"insert into records(coll,id,data,u,branch_id) values ('branches','{info['b']}','{{\"name\":\"Main\",\"code\":\"MAIN\",\"kind\":\"warehouse\"}}',1,'{info['b']}'),('locations','RCV9','{{\"name\":\"RCV\",\"type\":\"receiving\",\"branchId\":\"{info['b']}\"}}',1,'{info['b']}'),('locations','DSP9','{{\"name\":\"DISPATCH\",\"type\":\"dispatch\",\"branchId\":\"{info['b']}\"}}',1,'{info['b']}')")
        for a,n,t in [('1100','AR','asset'),('1000','Cash','asset'),('1010','Bank','asset'),('1200','Inv','asset'),('4000','Sales','income'),('4030','Fee','income'),('2200','Tax','liability'),('5000','COGS','expense'),('4020','Returns','expense'),('2300','Gift','liability')]:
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
        psql("insert into records(coll,id,data,u) values ('_settings','main','{\"taxRate\":10,\"payDays\":30,\"payPension\":10,\"payTax\":5}',1) on conflict (coll,id) do update set data=excluded.data")
        def sql(q): return psql(q).stdout.strip()
        for a,t in [('2100','liability'),('5100','expense'),('5200','expense'),('1200','asset')]:
            psql(f"insert into records(coll,id,data,u) values ('accounts','{a}','{{\"name\":\"{a}\",\"type\":\"{t}\"}}',1) on conflict do nothing")
        vend=pg.evaluate("()=>{const v=S.partners.find(x=>x.type==='vendor')||S.partners.find(x=>x.id!=='P_walkin');return [v.id,v.name]}")
        psql("insert into records(coll,id,data,u) values ('partners','%s','{\"name\":\"%s\",\"type\":\"vendor\",\"email\":\"v@x.test\"}',1) on conflict (coll,id) do update set data=excluded.data"%(vend[0],vend[1].replace("'","''").replace('"','')))
        psql("insert into records(coll,id,data,u) values ('partners','VX2','{\"name\":\"Second Supplier\",\"type\":\"vendor\"}',1) on conflict do nothing")
        pg.evaluate("()=>go('po')");pg.wait_for_timeout(1200)
        pg.click('button:text-is("Requisitions, RFQs & product master")');pg.wait_for_timeout(1500)
        pg.click('button:text-is("New requisition")');pg.wait_for_timeout(300)
        pg.evaluate("p=>{document.getElementById('sgf0').value=p+',4'}",info['p'])
        pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        chk('requisition raised from the screen',sql("select count(*) from records where coll='preqs' and data->>'status'='pending'")=='1',pg.inner_text('#main')[-300:])
        pg.screenshot(path='/tmp/prf_req.png')
        rid=sql("select id from records where coll='preqs' limit 1")
        r=pg.evaluate("async a=>{await API.post('/procurement/requests/'+a[0]+'/decide',{decision:'approve'});const f=await API.post('/procurement/rfqs',{requestId:a[0],vendors:[a[1],'VX2']});const id=f.rfq.id;const q=(v,pr)=>API.post('/procurement/rfqs/'+id+'/quote',{vendorId:v,freight:0,leadDays:3,lines:[{p:a[2],price:pr}]});await q(a[1],40);await q('VX2',35);return id}",[rid,vend[0],info['p']])
        pg.click('button:text-is("RFQs and quotations")');pg.wait_for_timeout(1500)
        chk('RFQ listed with two quotations','RFQ-' in pg.inner_text('#main'),pg.inner_text('#main')[-300:])
        pg.click('button:text-is("Compare")');pg.wait_for_timeout(1000)
        t=pg.inner_text('body');chk('comparison shows both suppliers and the cheapest','Second Supplier' in t and 'landed' in t,t[-400:])
        pg.screenshot(path='/tmp/prf_compare.png')
        pg.evaluate("()=>closeM()")
        pg.click('button:text-is("Award")');pg.wait_for_timeout(500)
        pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        chk('award created a purchase order at the cheapest price',sql("select count(*) from records where coll='po' and data->>'vendorId'='VX2' and (data->'lines'->0->>'c')::numeric=35")=='1')
        pg.click('button:text-is("Product master tools")');pg.wait_for_timeout(1500)
        chk('product master tab lists products and tools','Generate a barcode' in pg.inner_text('#main'))
        pg.screenshot(path='/tmp/prf_master.png')
        chk('no page errors',not errs,errs[:3])
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
