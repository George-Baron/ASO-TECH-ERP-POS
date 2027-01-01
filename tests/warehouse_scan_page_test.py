# Warehouse and Manufacturing pages: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8817;fails=0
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
        psql("update records set data = data || '{\"barcode\":\"BC-TEST-1\"}' where coll='products' and id='%s'"%info['p'])
        for lid,nm,ty,bc in [('LR1','Recv','receiving',''),('LB1','Bin A','bin','BINA'),('LB2','Bin B','bin','BINB')]:
            psql("insert into records(coll,id,data,u,branch_id) values ('locations','%s','{\"name\":\"%s\",\"type\":\"%s\",\"barcode\":\"%s\",\"branchId\":\"%s\"}',1,'%s')"%(lid,nm,ty,bc,info['b'],info['b']))
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        rr=pg.evaluate("async a=>{try{const o={version:'wms/v1',branch:a[0],idempotencyKey:'seed1'};await API.post('/moves',{type:'receipt',product:a[1],loc:'LR1',qty:20},o);return 'ok'}catch(e){return e.message}}",[info['b'],info['p']])
        chk('test stock placed in the receiving bay',rr=='ok',rr)
        pg.evaluate("()=>go('wms')");pg.wait_for_timeout(1500)
        pg.click('button:text-is("Scan work")');pg.wait_for_timeout(600)
        pg.click('button:text-is("Put away")');pg.wait_for_timeout(1000)
        pg.evaluate("()=>whScanStart(0)");pg.wait_for_timeout(400)
        def scan(code):
            pg.fill('#wsIn',code);pg.keyboard.press('Enter');pg.wait_for_timeout(900)
        scan('NOPE-999');t=pg.inner_text('body');chk('unknown product code refused in plain words','not recognised' in t or 'not ' in t.lower(),t[-300:])
        scan('BC-TEST-1');scan('BINZ');t=pg.inner_text('body');chk('unknown bin refused','not recognised' in t,t[-300:])
        scan('BINA');pg.screenshot(path='/tmp/ws_qty.png')
        pg.fill('#wsIn','20');pg.keyboard.press('Enter');pg.wait_for_timeout(1500)
        n=psql("select coalesce(sum((data->>'q')::numeric),0) from records where coll='moves' and data->>'loc'='LB1'").stdout.strip()
        chk('put-away posted 20 into Bin A on the server',n=='20',n)
        pg.evaluate("async b=>{await API.post('/counts',{locs:['LB1']},{version:'wms/v1',branch:b,idempotencyKey:'cnt1'})}",info['b']);pg.wait_for_timeout(500)
        pg.evaluate("()=>whScan('cnt')");pg.wait_for_timeout(900)
        pg.evaluate("()=>whScanStart(0)");pg.wait_for_timeout(400)
        scan('BINA');scan('BC-TEST-1');pg.fill('#wsIn','19');pg.keyboard.press('Enter');pg.wait_for_timeout(1500)
        n=psql("select count(*) from wms_count_line").stdout.strip();chk('count line recorded',n not in ('','0'),n)
        rr=pg.evaluate("async a=>{try{const o=k=>({version:'wms/v1',branch:a[0],idempotencyKey:k});await API.post('/replen/rules',{product:a[1],loc:'LB2',min:5,max:10},o('rr1'));const g=await API.post('/replen/generate',{},o('rg1'));return JSON.stringify(g).slice(0,120)}catch(e){return 'ERR '+e.message}}",[info['b'],info['p']])
        chk('replenishment task generated',not rr.startswith('ERR'),rr)
        pg.evaluate("()=>whScan('rep')");pg.wait_for_timeout(900)
        pg.evaluate("()=>whScanStart(0)");pg.wait_for_timeout(300)
        scan('BINB');t=pg.inner_text('body');chk('replenish: wrong source bin refused with the right one named','Wrong bin' in t and 'Bin A' in t,t[-300:])
        scan('BINA');scan('BC-TEST-1');scan('BINB');pg.screenshot(path='/tmp/ws_replen.png')
        pg.keyboard.press('Enter');pg.wait_for_timeout(1500)
        n=psql("select coalesce(sum((data->>'q')::numeric),0) from records where coll='moves' and data->>'loc'='LB2'").stdout.strip()
        chk('replenishment moved stock into Bin B',n not in ('','0'),n)
        chk('no page errors',not errs,errs[:3])
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
