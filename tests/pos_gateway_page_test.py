# POS gateway page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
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
        psql(f"insert into records(coll,id,data,u,branch_id) values ('locations','SHP9','{{\"name\":\"SHOP\",\"type\":\"shop\",\"branchId\":\"{info['b']}\"}}',1,'{info['b']}') on conflict do nothing")
        for a,n,t in [('4010','Disc','income'),('2300','Gift','liability')]:
            psql(f"insert into records(coll,id,data,u) values ('accounts','{a}','{{\"name\":\"{n}\",\"type\":\"{t}\"}}',1) on conflict do nothing")
        P=ids[0][0]
        psql(f"select public.wms_post_move('gwseed','x','admin','{info['b']}','{P}','SHP9',20,'receipt','OPEN',60,'',false)")
        # a till sale made while the gateway is OFF is held by nothing
        mk='''(P)=>{const s={id:nid('S'),no:nextNo('POS'),branchId:cur(),sessId:'',date:today(),t:now(),custId:'',lines:[{p:P,q:2,price:100,d:0,g:0,net:200,tax:20,tr:10,cost:60,lots:[{q:2,lot:''}]}],gross:200,disc:0,net:200,tax:20,total:220,method:'cash',pays:[{m:'cash',amt:220}],by:'x',gifts:[]};mv(P,(S.locations.find(l=>l.type==='shop'&&l.branchId===cur())||{id:'SHP9'}).id,-2,'sale',s.no,60,'');S.sales.push(s);je(s.no,'POS sale',[{acc:'1000',dr:220},{acc:'4000',cr:200},{acc:'2200',cr:20},{acc:'5000',dr:120},{acc:'1200',cr:120}]);return s.id}'''
        sid=pg.evaluate("p=>("+mk+")(p)",P)
        pg.evaluate("id=>{S.sales.forEach(s=>{if(s.id!==id)s.gw=1})}",sid)
        r0=pg.evaluate("""()=>{const s=S.sales.find(x=>x.id==='"""+sid+"""');return dirtyRows().filter(r=>(r.coll==='sales'&&r.id===s.id)||(['moves','journals'].includes(r.coll)&&r.data.ref===s.no)).length}""")
        chk('gateway OFF: sale, move and journal sync the old way',r0==3,r0)
        pg.evaluate("()=>{S.settings.posGateway=true}")
        r1=pg.evaluate("""()=>{const s=S.sales.find(x=>x.id==='"""+sid+"""');return dirtyRows().filter(r=>(r.coll==='sales'&&r.id===s.id)||(['moves','journals'].includes(r.coll)&&r.data.ref===s.no)).length}""")
        chk('gateway ON: the waiting sale, its move and journal are held back from the generic sync',r1==0,r1)
        print(pg.evaluate("()=>[gwOn(),S.sales.filter(s=>!s.gw).length]"))
        n=pg.evaluate("async()=>await gwUpload(true)");pg.wait_for_timeout(500);print(pg.evaluate("()=>[CS.gwErr,S.sales.filter(s=>s.gwErr).map(s=>s.gwErr)]"))
        chk('upload accepted the sale',n==1,n)
        s=pg.evaluate("id=>{const s=S.sales.find(x=>x.id===id);return {gw:s.gw,err:s.gwErr||'',mv:S.moves.filter(m=>m.ref===s.no).length,je:S.journals.filter(j=>j.ref===s.no).length}}",sid)
        chk('sale marked as server-confirmed; provisional move and journal removed',s['gw']==1 and s['mv']==0 and s['je']==0,s)
        no=pg.evaluate("id=>S.sales.find(x=>x.id===id).no",sid)
        c=psql(f"select (select count(*) from records where coll='sales' and id='{sid}' and data->>'source'='server'),(select count(*) from records where coll='moves' and data->>'ref'='{no}'),(select count(*) from records where coll='journals' and data->>'ref'='{no}')").stdout.strip()
        chk('server holds exactly one sale, one move and one journal',c=='1|1|1',c)
        n2=pg.evaluate("async()=>{S.sales.find(x=>x.gw).gw=0;return await gwUpload(true)}");pg.wait_for_timeout(300)
        c=psql(f"select (select count(*) from records where coll='moves' and data->>'ref'='{no}'),(select count(*) from records where coll='journals' and data->>'ref'='{no}')").stdout.strip()
        chk('uploading again does not post twice',c=='1|1',c)
        # till return through the gateway: held while waiting, one server posting after upload, store credit code kept
        pg.evaluate("()=>{S.sales.forEach(s=>s.gw=s.gw||1)}")
        rid=pg.evaluate("""id=>{const src=S.sales.find(x=>x.id===id),l=src.lines[0];const items=[{i:0,p:l.p,q:1,net:100,tax:10,g:100,cost:60,rv:0}];const r=postCustReturn(src,'sale','',items,{reason:'Defective',restock:'resale',method:'2300'},null);return [r.id,r.no,r.giftCode]}""",sid)
        held=pg.evaluate("""no=>dirtyRows().filter(r=>r.data.ref===no||(r.coll==='returns'&&r.data.no===no)||r.coll==='vouchers').length""",rid[1])
        chk('gateway ON: the waiting return, its stock move, journal and gift card are held back',held==0,held)
        n3=pg.evaluate("async()=>await gwUpload(true)");pg.wait_for_timeout(500)
        rr=pg.evaluate("id=>{const r=S.returns.find(x=>x.id===id);return {gw:r.gw,err:r.gwErr||'',code:r.giftCode,mv:S.moves.filter(m=>m.ref===r.no).length,je:S.journals.filter(j=>j.ref===r.no).length}}",rid[0])
        chk('return confirmed by the server, local provisional rows removed',rr['gw']==1 and rr['mv']==0 and rr['je']==0 and rr['code']==rid[2],rr)
        c=psql(f"select (select count(*) from records where coll='returns' and id='{rid[0]}' and data->>'source'='server'),(select count(*) from records where coll='moves' and data->>'ref'='{rid[1]}'),(select count(*) from records where coll='journals' and data->>'ref'='{rid[1]}'),(select count(*) from records where coll='vouchers' and data->>'code'='{rid[2]}')").stdout.strip()
        chk('server holds one return, one stock move, one journal and the same gift card code',c=='1|1|1|1',c)
        # the till takes price and tax from the server catalogue
        psql(f"update records set data = data || '{{\"price\":123}}'::jsonb where coll='products' and id='{P}'")
        ch=pg.evaluate("async(P)=>{const n=await gwCatalogue(true);return [n,S.products.find(x=>x.id===P).price,(window.GW_CAT||{}).onShop&&GW_CAT.onShop[P]]}",P)
        chk('till catalogue: server price applied and shop-floor stock kept',ch[1]==123 and ch[0]>=1 and ch[2]>0,ch)
        pg.evaluate("()=>go('sales')");pg.wait_for_timeout(1000)
        pg.click('button:text-is("Till uploads")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('Till uploads tab shows today and the turn on/off button','Today at this branch' in t and 'Turn server upload on / off' in t,t[-500:])
        pg.screenshot(path='/tmp/pos_gateway.png')
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)

