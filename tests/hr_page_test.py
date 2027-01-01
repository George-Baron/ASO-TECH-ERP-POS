# HR page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8800;fails=0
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
        pg.evaluate("()=>go('hr')");pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('HR is one menu entry and shows the server tabs','Employees' in t and 'Payroll' in t and pg.evaluate("()=>NAV.filter(n=>/^HR/.test(n[1])).length===1"),t[:300])
        pg.click('button:text-is("Employees")');pg.wait_for_timeout(800)
        pg.click('button:text-is("New employee")');pg.wait_for_timeout(300)
        pg.fill('#sgf0','Ife Test');pg.fill('#sgf1','Cashier');pg.fill('#sgf2','30000');pg.fill('#sgf3','2026-01-01')
        pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('employee saved with a server number','EMP-' in t and 'Ife Test' in t,t[-400:])
        pg.screenshot(path='/tmp/hr_employees.png')
        pg.click('button:text-is("Payroll")');pg.wait_for_timeout(800)
        pg.click('button:text-is("Prepare payroll")');pg.wait_for_timeout(300)
        pg.fill('#sgf0','2026-11');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('payroll prepared as a draft with a server number','PAY-' in t and 'draft' in t,t[-400:])
        pg.click('button:text-is("Open")');pg.wait_for_timeout(800)
        t=pg.inner_text('#modal') if pg.query_selector('#modal') else '';chk('payroll detail shows the server calculation','Ife Test' in t and '30,000' in t.replace(' ',''),t[:400])
        pg.screenshot(path='/tmp/hr_payroll.png');pg.evaluate("()=>closeM()")
        pg.click('button:text-is("Verify")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('preparer cannot verify while another HR manager exists (plain words)','cannot verify it' in t,t[-300:])
        psql("update profiles set active=false where id::text<>'00000000-0000-0000-0000-0000000000a1'")
        pg.click('button:text-is("Verify")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('verified (sole HR manager) ','verified' in t,t[-300:])
        pg.click('button:text-is("Post to accounts")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('posted to the accounts','posted' in t and 'Mark paid' in t,t[-300:])
        j=psql("select count(*) from records where coll='journals' and data->>'ref' like 'Payroll PAY%'").stdout.strip();chk('journal exists on the server',j=='1',j)
        # --- extras: payslip email, leave balances, recruitment
        psql("update records set data = data || '{\"email\":\"ife@example.com\"}' where coll='employees'")
        psql("update records set data = data || '{\"leaveAnnual\":21,\"leaveCarry\":5}' where coll='_settings' and id='main'")
        pg.click('button:text-is("Payslips")');pg.wait_for_timeout(400)
        pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        m=psql("select count(*) from erp_outbox where ref like 'payslip:%'").stdout.strip();chk('payslip email queued from the screen',m=='1',m)
        pg.screenshot(path='/tmp/hr_payslips.png')
        pg.click('button:text-is("Leave balances")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('leave balances tab shows the employee and days','Ife Test' in t and re.search(r'\d+ \(of \d+\)',t),t[-300:])
        pg.screenshot(path='/tmp/hr_balances.png')
        pg.click('button:text-is("Jobs")');pg.wait_for_timeout(800)
        pg.click('button:text-is("New job")');pg.wait_for_timeout(300)
        pg.fill('#sgf0','Store keeper');pg.fill('#sgf1','Ops');pg.fill('#sgf2','1')
        pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('job saved','Store keeper' in t,t[-300:])
        pg.click('button:text-is("Applicants")');pg.wait_for_timeout(800)
        pg.click('button:text-is("New applicant")');pg.wait_for_timeout(800)
        pg.fill('#sgf1','Kemi Test');pg.fill('#sgf2','0801');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('applicant added','Kemi Test' in t and 'new' in t,t[-300:])
        pg.click('button:text-is("Move")');pg.wait_for_timeout(300);pg.select_option('#sgf0','interview');pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('moved to interview','interview' in t,t[-300:])
        pg.click('button:text-is("Hire")');pg.wait_for_timeout(300);pg.fill('#sgf0','45000');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        e=psql("select count(*) from records where coll='employees' and data->>'name'='Kemi Test'").stdout.strip();chk('hired applicant became an employee',e=='1',e)
        pg.screenshot(path='/tmp/hr_recruit.png')
        chk('no page errors',not errs,errs)
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)



