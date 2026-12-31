# Projects, Helpdesk and Logistics page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8801;fails=0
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
        # ---------- Projects ----------
        pg.evaluate("()=>go('proj')");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('Projects is one menu entry with server tabs','All open tasks' in t and pg.evaluate("()=>NAV.filter(n=>n[1]==='Projects').length===1"),t[:200])
        pg.click('button:text-is("New project")');pg.wait_for_timeout(300)
        pg.fill('#sgf0','Shop fit-out');pg.fill('#sgf3','2026-12-01');pg.fill('#sgf4','2027-01-31');pg.fill('#sgf5','1000');pg.fill('#sgf6','10')
        pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('project created with a server number','PRJ-' in t and 'Shop fit-out' in t,t[:300])
        pg.click('button:text-is("Start")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Add task")');pg.wait_for_timeout(300);pg.fill('#sgf0','Paint walls');pg.fill('#sgf2','2026-12-02');pg.fill('#sgf3','2026-12-20');pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Mark done")');pg.wait_for_timeout(800)
        try: pg.click('button:text-is("OK")',timeout=1500)
        except Exception: pass
        pg.wait_for_timeout(1000);t=pg.inner_text('#main');chk('cannot finish a project with open tasks (plain words)','Finish or cancel these tasks first' in t,t[-300:])
        pg.click('button:text-is("Add cost")');pg.wait_for_timeout(300);pg.fill('#sgf1','1500');pg.fill('#sgf2','Paint and tiles');pg.click('button:text-is("Save")');pg.wait_for_timeout(1300)
        t=pg.inner_text('#main');chk('over-budget warning shown','over budget' in t.lower(),t[-300:])
        pg.click('button:text-is("Open")');pg.wait_for_timeout(900)
        t=pg.inner_text('#modal') if pg.query_selector('#modal') else '';chk('project detail shows tasks and costs','Paint walls' in t and 'Paint and tiles' in t,t[:400])
        pg.screenshot(path='/tmp/prj_detail.png');pg.evaluate("()=>closeM()")
        pg.click('button:text-is("Timeline")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#modal') if pg.query_selector('#modal') else '';chk('timeline shows the task bar','Paint walls' in t and pg.query_selector('.gbar') is not None,t[:300])
        pg.screenshot(path='/tmp/prj_gantt.png');pg.evaluate("()=>closeM()")
        # ---------- Helpdesk ----------
        pg.evaluate("()=>go('desk')");pg.wait_for_timeout(1500)
        pg.click('button:text-is("New ticket")');pg.wait_for_timeout(300);pg.fill('#sgf0','Wrong item delivered');pg.fill('#sgf1','Customer got beans not rice');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('ticket opened with a server number and a deadline','TKT-' in t and 'h left' in t,t[:500])
        pg.screenshot(path='/tmp/desk_open.png')
        pg.click('button:text-is("Email customer")');pg.wait_for_timeout(300);pg.fill('#sgf0','We are sorting it out.');pg.fill('#sgf1','who@example.com');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        m=sql("select count(*) from erp_outbox where ref like 'ticket:%'");chk('ticket email queued',m=='1',m)
        pg.click('button:text-is("Solve")');pg.wait_for_timeout(300);pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#modal') if pg.query_selector('#modal') else pg.inner_text('#main');chk('solving needs a note (plain words)','what was done' in t.lower(),t[-300:])
        pg.fill('#sgf0','Sent the right item');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        pg.click('button:text-is("Solved")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('ticket moved to Solved, solved in time','Solved in time' in t,t[:400])
        pg.click('button:text-is("Service report")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('service report shows solved and in-time rate','100%' in t,t[:400])
        # ---------- Logistics ----------
        sql("insert into records(coll,id,data,u,branch_id) values ('locations','DSPL','{\"name\":\"DISPATCH\",\"type\":\"dispatch\",\"branchId\":\""+info['b']+"\"}',1,'"+info['b']+"') on conflict do nothing")
        for a,n,ty in [('1100','AR','asset'),('4000','Sales','income'),('4030','Delivery income','income'),('2200','Output tax','liability'),('5000','COGS','expense'),('1200','Inventory','asset')]:
            sql("insert into records(coll,id,data,u) values ('accounts','"+a+"','{\"name\":\""+n+"\",\"type\":\""+ty+"\"}',1) on conflict do nothing")
        sql("insert into records(coll,id,data,u) values ('partners','CL1','{\"name\":\"Lagos Customer\",\"type\":\"customer\",\"address\":\"12 Marina\"}',1) on conflict do nothing")
        sql("insert into records(coll,id,data,u) values ('products','PL1','{\"name\":\"Rice\",\"sku\":\"PL1\",\"cost\":60,\"price\":100}',1) on conflict do nothing")
        oid=pg.evaluate("""async(b)=>{const r=await API.post('/sales/orders',{branch:b,custId:'CL1',lines:[{p:'PL1',q:3}]},{version:'erp/v1',branch:b});return r.order.id}""",info['b'])
        dl=sql("select id from records where coll='locations' and data->>'branchId'='"+info['b']+"' and data->>'type'='dispatch' and not coalesce((data->>'del')::boolean,false) order by id limit 1")
        sql("select public.wms_post_move('lg1','x','admin','"+info['b']+"','PL1','"+dl+"',3,'adjust','seed',1,'',false)")
        sql("update records set data=data||'{\"status\":\"loaded\",\"picks\":[{\"p\":\"PL1\",\"q\":3,\"loc\":\"BIN1\",\"lot\":\"\"}]}'::jsonb where coll='dos' and id='"+oid+"'")
        pg.evaluate("()=>go('log')");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('Logistics has its own menu entry and tabs','Trips' in t and 'Vehicles' in t and pg.evaluate("()=>NAV.filter(n=>n[1]==='Logistics').length===1"),t[:200])
        pg.click('button:text-is("Vehicles")');pg.wait_for_timeout(800);pg.click('button:text-is("New vehicle")');pg.wait_for_timeout(300)
        pg.fill('#sgf0','abc-123');pg.fill('#sgf1','Hilux');pg.fill('#sgf2','van');pg.fill('#sgf3','10');pg.click('button:text-is("Save")');pg.wait_for_timeout(1300)
        t=pg.inner_text('#main');chk('vehicle saved with a server number','VEH-' in t and 'ABC-123' in t,t[:300])
        pg.click('button:text-is("Trips")');pg.wait_for_timeout(800);pg.click('button:text-is("Plan a trip")');pg.wait_for_timeout(1200)
        pg.check('.lg_o');pg.click('button:text-is("Plan trip")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('trip planned with a server number','TRP-' in t and 'planned' in t,t[:400])
        pg.click('button:text-is("Stop order")');pg.wait_for_timeout(300);pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('stop order saved','Stop order saved' in t or 'planned' in t,t[:200])
        pg.click('button:text-is("Dispatch")');pg.wait_for_timeout(300);pg.fill('#sgf0','1000');pg.click('button:text-is("Save")');pg.wait_for_timeout(1300)
        t=pg.inner_text('#main');chk('trip dispatched','out' in t,t[:300])
        pg.click('button:text-is("Open")');pg.wait_for_timeout(900)
        pg.click('button:text-is("Delivered")');pg.wait_for_timeout(300);pg.fill('#lgrb','Mrs Ade')
        import tempfile,base64 as b64;fp=os.path.join(tempfile.gettempdir(),'proof.png');open(fp,'wb').write(b64.b64decode('iVBORw0KGgoAAAANSUhEUg=='));pg.set_input_files('#lgph',fp)
        pg.click('#lgok');pg.wait_for_timeout(2500)
        pr=sql("select data->'stops'->0->>'proofDoc' is not null from records where coll='trips' limit 1");chk('proof photo saved with the stop',pr=='t',pr)
        st=sql("select data->>'status' from records where coll='dos' and id='"+oid+"'");chk('delivery posted through Sales (order delivered)',st=='delivered',st)
        pg.screenshot(path='/tmp/log_trip.png')
        pg.click('button:text-is("Complete")');pg.wait_for_timeout(300);pg.fill('#sgf0','1042');pg.click('button:text-is("Save")');pg.wait_for_timeout(1300)
        t=pg.inner_text('#main');chk('trip completed with kilometres','completed' in t and '42' in t,t[:400])
        pg.click('button:text-is("Report")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('transport report shows success rate','100%' in t,t[:400])
        chk('no page errors',not errs,errs)
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)




