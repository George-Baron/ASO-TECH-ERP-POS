# Accounting extras page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8805;fails=0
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
        for a,n,t in [('1300','VAT in','asset'),('2310','PAYE','liability'),('2320','Pension','liability'),('2210','Tax payable','liability'),('5100','Rent','expense'),('3000','Equity','equity')]:
            psql(f"insert into records(coll,id,data,u) values ('accounts','{a}','{{\"name\":\"{n}\",\"type\":\"{t}\"}}',1) on conflict do nothing")
        bb=info['b']
        def fill(i,v):
            pg.evaluate("([i,v])=>{const e=document.getElementById('sgf'+i);e.value=v}",[i,v])
        def save(): pg.click('#modal button:text-is("Save"), .modal button:text-is("Save")') if False else pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1200)
        pg.evaluate("()=>go('acct')");pg.wait_for_timeout(1500)
        pg.click('button:text-is("Currency, tax & import")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('the extras tab opens inside Accounting (one menu entry)','Post an entry in a foreign currency' in t and pg.evaluate("()=>NAV.filter(n=>n[1]==='Accounting').length===1"),t[:300])
        pg.click('button:text-is("Set a rate")');pg.wait_for_timeout(300)
        fill(0,'USD');fill(2,'1500');fill(3,'2026-01-01');save()
        t=pg.inner_text('#main');chk('a rate is saved and listed','USD' in t and '1,500' in t.replace('1500','1,500'),t[:300])
        pg.screenshot(path='/tmp/acx_currency.png')
        pg.click('button:text-is("Post an entry in a foreign currency")');pg.wait_for_timeout(300)
        fill(0,'USD');fill(1,'2026-02-02');fill(2,'Dollar rent');fill(3,'FXUI');fill(4,'5100,100,0\n1010,0,100');save()
        n=sql("select data->'lines'->0->>'dr' from records where coll='journals' and data->>'ref'='FXUI'");chk('the foreign entry was posted at the saved rate (100 x 1500)',n=='150000',n)
        pg.click('button:text-is("Analytic accounts")');pg.wait_for_timeout(1500)
        pg.click('button:text-is("New analytic account")');pg.wait_for_timeout(300);fill(0,'PRJ1');fill(1,'Project one');save()
        t=pg.inner_text('#main');chk('analytic account is listed','PRJ1' in t,t[:300])
        pg.screenshot(path='/tmp/acx_analytic.png')
        psql("insert into records(coll,id,data,u,branch_id) values ('journals','TJ1','{\"branchId\":\"%s\",\"date\":\"%s\",\"lines\":[{\"acc\":\"1010\",\"dr\":1100},{\"acc\":\"4000\",\"cr\":1000},{\"acc\":\"2200\",\"cr\":100}]}',1,'%s'),('journals','TJ2','{\"branchId\":\"%s\",\"date\":\"%s\",\"lines\":[{\"acc\":\"5100\",\"dr\":400},{\"acc\":\"1300\",\"dr\":40},{\"acc\":\"1010\",\"cr\":440}]}',1,'%s')"%(bb,time.strftime('%Y-%m-%d'),bb,bb,time.strftime('%Y-%m-%d'),bb))
        pg.click('button:text-is("Tax & withholding")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('tax figures: output 100, input 40, payable 60','100' in t and '40' in t and '60' in t,t[:400])
        pg.screenshot(path='/tmp/acx_tax.png')
        pg.click('button:text-is("File this return")');pg.wait_for_timeout(300);fill(0,'yes');fill(1,'2210');save()
        c=sql("select count(*) from records where coll='taxreturns'");chk('the return is filed and a balanced settlement posted',c=='1' and sql("select count(*) from records where coll='journals' and data->>'taxSettlement'='true'")=='1',c)
        pg.click('button:text-is("File this return")');pg.wait_for_timeout(300);fill(0,'no');save()
        t=pg.inner_text('#main');chk('filing the same period again is refused in plain words','already filed' in t.lower() or 'overlaps' in t.lower(),t[:300])
        pg.evaluate("()=>closeM()")
        pg.click('button:text-is("Import old entries")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Import entries")');pg.wait_for_timeout(300)
        fill(0,'Old app 2025');fill(1,'A1,2025-06-30,OLD-1,Opening stock,1200,500,0\nA1,2025-06-30,OLD-1,,3000,0,500');fill(2,'check');save()
        t=pg.inner_text('#main');chk('check-only import says nothing was saved','Checked 1' in t,t[:300]);chk('and saved nothing',sql("select count(*) from records where coll='journals' and data->>'imported'='true'")=='0')
        pg.click('button:text-is("Import entries")');pg.wait_for_timeout(300)
        fill(0,'Old app 2025');fill(1,'A1,2025-06-30,OLD-1,Opening stock,1200,500,0\nA1,2025-06-30,OLD-1,,3000,0,500');fill(2,'save');save()
        chk('saved import posts one entry',sql("select count(*) from records where coll='journals' and data->>'imported'='true'")=='1')
        pg.screenshot(path='/tmp/acx_import.png')
        chk('no page errors',not errs,errs[:3])
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
