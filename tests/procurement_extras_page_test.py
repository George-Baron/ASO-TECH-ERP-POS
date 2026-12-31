# Procurement extras page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8806;fails=0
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
        po=pg.evaluate("async(a)=>{const r=await API.post('/procurement/pos',{branch:a[0],vendorId:a[1],lines:[{p:a[2],q:10,c:50}]});await API.post('/procurement/pos/'+r.order.id+'/submit',{});return [r.order.id,r.order.no]}",[info['b'],vend[0],info['p']])
        psql(f"update records set data = jsonb_set(jsonb_set(data,'{{lines,0,rec}}','8'),'{{status}}','\"partial\"') where coll='po' and id='{po[0]}'")
        pg.evaluate("()=>go('po')");pg.wait_for_timeout(1500)
        pg.click('button:text-is("Claims, subcontracting & import")');pg.wait_for_timeout(1500)
        pg.click('button:text-is("New claim")');pg.wait_for_timeout(800)
        pg.evaluate("([id,p])=>{const e=document.getElementById('sgf0');e.value=id;document.getElementById('sgf1').value='damaged';document.getElementById('sgf2').value='Cracked in transit';document.getElementById('sgf4').value=p+',3'}",[po[0],info['p']])
        pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('claim raised, amount worked out from the order cost (3 x 50)','150' in t and 'damaged' in t,t[-400:])
        pg.screenshot(path='/tmp/pcl_claims.png')
        pg.click('button:text-is("Send to supplier")');pg.wait_for_timeout(300);pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        chk('claim email queued to the supplier',sql("select count(*) from erp_outbox where ref like 'claim:%' and to_addr='v@x.test'")=='1')
        pg.click('button:text-is("Settle")');pg.wait_for_timeout(300);pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('claim settled as a credit and posted',('settled' in t) and sql("select count(*) from records where coll='journals' and data->>'vendorClaim' is not null")=='1',t[-300:])
        pg.click('button:text-is("Subcontracting")');pg.wait_for_timeout(1200)
        loc='LSUB1'
        psql("insert into records(coll,id,data,u,branch_id) values ('locations','LSUB1','{\"name\":\"Sub store\",\"type\":\"storage\",\"branchId\":\"%s\"}',1,'%s') on conflict do nothing"%(info['b'],info['b']))
        pg.evaluate("([b])=>{S.locations.push({id:'LSUB1',name:'Sub store',type:'storage',branchId:b})}",[info['b']])
        pg.click('button:text-is("Import & export")');pg.wait_for_timeout(300);pg.click('button:text-is("Subcontracting")');pg.wait_for_timeout(1000)
        psql(f"select public.wms_post_move('sc-seed','x','admin','{info['b']}','{info['p']}','{loc}',50,'receipt','OPEN',20,'',false)")
        pg.click('button:text-is("New subcontract order")');pg.wait_for_timeout(500)
        n=pg.evaluate("()=>document.querySelectorAll('#sgf1 option').length");pg.select_option('#sgf1',index=0)
        pg.evaluate("([p])=>{document.getElementById('sgf2').value='5';document.getElementById('sgf3').value='3';document.getElementById('sgf5').value=p+',10'}",[info['p']])
        pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('subcontract order saved as draft','draft' in t,t[-300:])
        pg.click('button:text-is("Send components")');pg.wait_for_timeout(400);pg.evaluate("l=>{document.getElementById('sgf0').value=l}",loc);pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('components sent, status is sent','sent' in t,t[-300:])
        pg.click('button:text-is("Receive goods")');pg.wait_for_timeout(400);pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('goods received, fee booked',('received' in t) and sql("select count(*) from records where coll='journals' and data->>'subcontract' is not null")=='1',t[-300:])
        pg.screenshot(path='/tmp/pcl_subcon.png')
        pg.click('button:text-is("Import & export")');pg.wait_for_timeout(1500)
        pg.click('button:text-is("Import vendor prices")');pg.wait_for_timeout(300)
        pg.evaluate("([v,p])=>{document.getElementById('sgf0').value=v+','+p+',61,1,,';document.getElementById('sgf1').value='save'}",[vend[0],info['p']])
        pg.evaluate("()=>{[...document.querySelectorAll('button')].find(b=>b.textContent==='Save').click()}");pg.wait_for_timeout(1500)
        chk('vendor price imported',sql("select count(*) from records where coll='vprices' and (data->>'price')::numeric=61")=='1')
        pg.screenshot(path='/tmp/pcl_import.png')
        chk('no page errors',not errs,errs[:3])
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
