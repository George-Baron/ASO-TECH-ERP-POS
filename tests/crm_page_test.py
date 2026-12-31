# CRM page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8799;fails=0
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
        pg.evaluate("()=>go('crm')");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('CRM is one menu entry and shows the server tabs','Pipeline' in t and 'All leads' in t and pg.evaluate("()=>NAV.filter(n=>n[1]==='CRM').length===1"),t[:300])
        pg.click('button:text-is("New lead")');pg.wait_for_timeout(300)
        pg.fill('#sgf0','Ada Test');pg.fill('#sgf1','Ada Ltd');pg.fill('#sgf2','08011112222');pg.fill('#sgf3','ada@test.com');pg.fill('#sgf5','5000')
        pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('lead saved with a server number','Lead LEAD-' in t or 'LEAD-' in t,t[:400])
        pg.click('button:text-is("New lead")');pg.wait_for_timeout(300)
        pg.fill('#sgf0','Ada Again');pg.fill('#sgf3','ada@test.com');pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main')+pg.inner_text('#modal') if pg.query_selector('#modal') else pg.inner_text('#main');chk('duplicate email refused in plain words','already has this email' in t,t[-300:])
        pg.evaluate("()=>closeM()")
        pg.click('button:text-is("All leads")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('lead listed as new, owner shown','Ada Test' in t and 'new' in t,t[-400:])
        pg.click('button:text-is("Log contact")');pg.wait_for_timeout(300)
        pg.select_option('#sgf0','call');pg.fill('#sgf1','Wants a quote');pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        n=psql("select jsonb_array_length(data->'comms') from records where coll='leads' limit 1").stdout.strip();chk('contact stored on the server lead',n=='1',n)
        pg.click('button:text-is("Add task")');pg.wait_for_timeout(300);pg.fill('#sgf0','Call Ada back');pg.fill('#sgf1','2026-12-01');pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        pg.click('button:text-is("Follow-up tasks")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('follow-up task listed as overdue','Call Ada back' in t and 'yes' in t.lower(),t[-300:])
        pg.screenshot(path='/tmp/crm_tasks.png')
        pg.click('button:text-is("Done")');pg.wait_for_timeout(300);pg.fill('#sgf0','Spoke to her');pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('task marked done','done' in t,t[-300:])
        pg.click('button:text-is("All leads")');pg.wait_for_timeout(1000)
        pg.click('button:text-is("Import leads")');pg.wait_for_timeout(300);pg.fill('#sgf0','Chi Test,Chi Ltd,0811,chi@test.com,fair,500');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main')+(pg.inner_text('#toast') if pg.query_selector('#toast') else '');chk('lead import checked first, nothing saved','Checked: 1 new' in t or 'Checked' in t,t[-300:])
        n=psql("select count(*) from records where coll='leads' and data->>'name'='Chi Test'").stdout.strip();chk('check-only import saved nothing',n=='0',n)
        pg.screenshot(path='/tmp/crm_import.png')
        pg.screenshot(path='/tmp/crm_leads.png')
        pg.click('button:text-is("Mark won")');pg.wait_for_timeout(1500)
        c=psql("select count(*) from records where coll='partners' and data->>'email'='ada@test.com'").stdout.strip();chk('winning the lead created one customer',c=='1',c)
        t=pg.inner_text('#main');chk('won lead has no more actions','Mark won' not in t,t[-300:])
        pg.click('button:text-is("Pipeline")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('pipeline shows weights and win rate','Where the leads are' in t and '75%' in t and '100%' in t,t[:600])
        pg.screenshot(path='/tmp/crm_pipeline.png')
        pg.click('button:text-is("Customers")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('customers tab lists the new customer','Ada Ltd' in t,t[-400:])
        chk('no page errors',not errs,errs)
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)


