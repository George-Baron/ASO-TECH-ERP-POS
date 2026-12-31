# Reports page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8802;fails=0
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
        bb=info['b'];C=cust[0]
        def ins(coll,id,d,br=bb): psql("insert into records(coll,id,data,u,branch_id) values ('%s','%s','%s',1,'%s') on conflict (coll,id) do update set data=excluded.data"%(coll,id,json.dumps(d).replace("'","''"),br))
        day=lambda n:time.strftime('%Y-%m-%d',time.gmtime(time.time()-n*86400));td=day(0)
        ins('invoices','RIN1',{'no':'RI1','custId':C,'branchId':bb,'date':day(10),'total':1000});ins('invoices','RIN2',{'no':'RI2','custId':C,'branchId':bb,'date':day(120),'total':300})
        ins('payments','RPY1',{'kind':'inv','doc':'RIN1','amt':400,'date':day(1),'acc':'1010'})
        ins('sales','RS1',{'branchId':bb,'date':td,'lines':[{'p':info['p'],'q':2,'price':100,'d':0,'net':200,'cost':60}]})
        ins('journals','RJ1',{'branchId':bb,'date':td,'lines':[{'acc':'1010','dr':1000},{'acc':'4000','cr':1000}]})
        pg.evaluate("()=>go('rpt')");pg.wait_for_timeout(1800)
        t=pg.inner_text('#main');chk('Reports is one menu entry with the key figures first','sales this month' in t.lower() and pg.evaluate("()=>NAV.filter(n=>n[1]==='Reports').length===1"),t[:300])
        chk('receivables figure comes from the server (600 + 300 = 900)','900' in t,t[:400])
        pg.screenshot(path='/tmp/rpt_kpis.png')
        pg.click('button:text-is("Who owes us")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('ageing shows the customer, current and 90+ buckets','600' in t and '300' in t and cust[1][:6] in t,t[:400])
        pg.screenshot(path='/tmp/rpt_aged.png')
        pg.click('button:text-is("Sales by product")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('sales by product shows revenue and margin','200' in t and '80' in t,t[:400])
        pg.screenshot(path='/tmp/rpt_sales.png')
        pg.click('button:text-is("Cash and bank")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('cash and bank lists the bank balance','1,000' in t or '1000' in t,t[:300])
        pg.click('button:text-is("Any report, chart and CSV")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Run (this year)")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#modal') if pg.query_selector('#modal') else '';chk('any report shows a table and a chart',pg.query_selector('.rbar') is not None and 'Download CSV' in t,t[:300])
        pg.screenshot(path='/tmp/rpt_chart.png');pg.evaluate("()=>closeM()")
        pg.click('button:text-is("Save / schedule")');pg.wait_for_timeout(300);pg.fill('#sgf0','My report');pg.select_option('#sgf2','weekly');pg.fill('#sgf3','boss@example.com');pg.click('button:text-is("Save")');pg.wait_for_timeout(1300)
        n=psql("select count(*) from records where coll='savedreports'").stdout.strip();chk('report saved with a schedule',n=='1',n)
        pg.click('button:text-is("Saved and scheduled")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('saved list shows the schedule','My report' in t and 'weekly' in t,t[-300:])
        pg.screenshot(path='/tmp/rpt_saved.png')
        pg.click('button:text-is("Who we owe")');pg.wait_for_timeout(1200)
        chk('no page errors',not errs,errs[:3])
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('buyer'));pg.evaluate("()=>SG.load('rpt')");pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');print(t[-400:]);chk('a warehouse user is refused in plain words','cannot' in t.lower() or 'not allowed' in t.lower() or 'forbidden' in t.lower(),t[-300:])
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
