# Purchasing (server) page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8796;fails=0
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
        psql(f"insert into records(coll,id,data,u,branch_id) values ('locations','RCV','{{\"name\":\"RCV\",\"type\":\"receiving\",\"branchId\":\"{info['b']}\"}}',1,'{info['b']}') on conflict do nothing")
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        chk('Purchases appears once in the menu',pg.evaluate("()=>NAV.filter(n=>/Purchas/.test(n[1])).length===1"))
        pg.evaluate("()=>go('po')");pg.wait_for_timeout(1000)
        pg.click('button:text-is("New purchase order")');pg.wait_for_timeout(300)
        pg.select_option('#pn_v',info['v']);pg.select_option('.psv_p',info['p']);pg.fill('.psv_q','20');pg.fill('.psv_c','10')
        pg.click('button:text-is("Save as draft")');pg.wait_for_timeout(1500)
        t=pg.evaluate("()=>document.getElementById('psv_body').innerText")
        chk('order saved with a server number and total 200',('PO-' in t) and '200' in t and 'Draft' in t,t[:300])
        pg.screenshot(path='/tmp/psrv_orders.png')
        pg.click('#psv_body >> text=Open');pg.wait_for_timeout(800)
        pg.click('button:text-is("Confirm order")');pg.wait_for_timeout(1500)
        t=pg.evaluate("()=>document.getElementById('psv_body').innerText")
        chk('order confirmed (no approval policy)','Confirmed' in t,t[:300])
        po=psql("select id from records where coll='po' limit 1").stdout.strip()
        ok=psql(f"insert into records(coll,id,data,u,branch_id) values ('locations','RCV2','{{\"name\":\"RCV\",\"type\":\"receiving\",\"branchId\":\"{info['b']}\"}}',1,'{info['b']}')")
        rc=psql(f"select public.wms_receive('rcv1','t','admin','{info['b']}','{po}',null,'DN',  '{{}}','[{{\"line\":0,\"accept\":20,\"reject\":0}}]'::jsonb)::text")
        chk('goods received through the warehouse function',rc.returncode==0 and not rc.stderr.strip(),rc.stderr)
        pg.click('#psv_body >> text=Open');pg.wait_for_timeout(800)
        pg.click('button:text-is("Enter vendor bill")');pg.wait_for_timeout(800)
        pg.fill('#pb_r','INV-1');pg.click('button:text-is("Post bill")');pg.wait_for_timeout(1500)
        pg.click('#psv_tabs >> text=Vendor bills');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('psv_body').innerText")
        chk('bill posted and listed (INV-1, total 200)','INV-1' in t and '200' in t and 'matched' in t,t[:300])
        pg.screenshot(path='/tmp/psrv_bills.png')
        pg.click('#psv_tabs >> text=Purchase orders');pg.wait_for_timeout(800);pg.click('#psv_body >> text=Open');pg.wait_for_timeout(800)
        pg.evaluate("b=>{S.locations.push({id:'RCV',name:'RCV',type:'receiving',branchId:b})}",info['b']);pg.click('#psv_body >> text=Open') if False else None;pg.click('button:text-is("Return to vendor")');pg.wait_for_timeout(500)
        pg.select_option('#pr_l','RCV');pg.fill('input[id^=pr0]','5');pg.click('button:text-is("Post return")');pg.wait_for_timeout(1500)
        pg.click('#psv_tabs >> text=Returns to vendor');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('psv_body').innerText")
        chk('return to vendor posted and listed (RTV, 50)','RTV-' in t and '50' in t,t[:300])
        pg.screenshot(path='/tmp/psrv_returns.png')
        n=psql("select count(*) from records where coll='journals'").stdout.strip()
        chk('three journals: goods receipt, the bill, the return',n=='3',n)
        chk('no script errors',not errs,errs)
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
