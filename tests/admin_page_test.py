# Administration page: real gateway on a test database, real browser. Run from repo root: python3 tests/procurement_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8803;fails=0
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
        br=p.chromium.launch();pg=br.new_page(viewport={'width':1100,'height':800});errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        ANS=['Test reason'];pg.on('dialog',lambda d:d.accept(ANS[0]))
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
        for u,n in [('c','sales'),('m','manager')]: pass
        # make sure the browser person is the administrator and ids line up with server profiles
        pg.evaluate("()=>go('adm')");pg.wait_for_timeout(1800)
        t=pg.inner_text('#main');chk('Administration opens with the users list','Ada Admin' in t and 'New user' in t and pg.evaluate("()=>NAV.filter(n=>n[1]==='Administration').length===1"),t[:300])
        pg.screenshot(path='/tmp/adm_users.png')
        pg.click('button:text-is("New user")');pg.wait_for_timeout(500)
        pg.fill('#sgf0','till.one');pg.fill('#sgf1','Till One');pg.select_option('#sgf2','sales');pg.fill('#sgf4','Short1')
        pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('a short password is refused in plain words','10 characters' in t,t[:300]);pg.evaluate("()=>closeM()")
        pg.click('button:text-is("New user")');pg.wait_for_timeout(500)
        pg.fill('#sgf0','till.one');pg.fill('#sgf1','Till One');pg.select_option('#sgf2','sales');pg.fill('#sgf4','LongEnough#99')
        pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('new user appears in the list','Till One' in t and 'till.one' in t,t[:300])
        chk('profile created on the server',sql("select role from profiles where username='till.one'")=='sales')
        pg.click('button:text-is("Access")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('Access tab lists people with nothing switched off','nothing switched off' in t,t[:300])
        pg.screenshot(path='/tmp/adm_access.png')
        uid=sql("select id from profiles where username='till.one'")
        r=pg.evaluate("async ([u])=>{try{await API.post('/admin/access',{user_id:u,module:'rpt',allowed:false},{idempotencyKey:'k1'});return 'ok'}catch(e){return e.message}}",[uid]);chk('module switched off by the server',r=='ok',r)
        pg.click('button:text-is("Branches")');pg.wait_for_timeout(1000)
        pg.click('button:text-is("New branch")');pg.wait_for_timeout(400);pg.fill('#sgf0','Lekki Shop');pg.fill('#sgf1','LEK');pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('branch created','Lekki Shop' in t and 'LEK' in t,t[:300])
        pg.screenshot(path='/tmp/adm_branches.png')
        pg.click('button:text-is("Settings")');pg.wait_for_timeout(1000)
        pg.click('button:text-is("Change a setting")');pg.wait_for_timeout(400);pg.select_option('#sgf0','taxRate');pg.fill('#sgf1','150');pg.click('button:text-is("Save")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('an out-of-range setting is refused','from 0 to 100' in t,t[:300]);pg.evaluate("()=>closeM()")
        pg.click('button:text-is("Change a setting")');pg.wait_for_timeout(400);pg.select_option('#sgf0','taxRate');pg.fill('#sgf1','7.5');pg.click('button:text-is("Save")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('setting saved and shown','7.5' in t,t[:300])
        pg.screenshot(path='/tmp/adm_settings.png')
        pg.click('button:text-is("Cut-over")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('cut-over lists every module','Purchases' in t and 'Both screens available' in t,t[:300])
        pg.click('tr:has-text("Purchases") button:text-is("Cut over")');pg.wait_for_timeout(1000)
        pg.evaluate("()=>admSync(true)");pg.wait_for_timeout(1000)
        chk('cut-over reaches the app',pg.evaluate("()=>(window.ASO_CUTOVER||[]).includes('po')"))
        pg.evaluate("()=>go('po')");pg.wait_for_timeout(1200)
        t=pg.inner_text('#main');chk('cut-over module hides the older tools button','Other purchasing tools' not in t and 'Orders, bills' in t,t[:200])
        pg.screenshot(path='/tmp/adm_cutover.png')
        pg.evaluate("()=>go('adm')");pg.wait_for_timeout(800);pg.click('button:text-is("Cut-over")');pg.wait_for_timeout(900);pg.click('tr:has-text("Purchases") button:text-is("Revert")');pg.wait_for_timeout(900)
        pg.click('button:text-is("Audit log")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('audit log shows the admin changes','admin' in t and ('create' in t or 'update' in t),t[:300])
        pg.click('button:text-is("Messages")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('messages tab says no provider is set','emailProvider' in t.replace(' ','') or 'Email Provider' in t,t[:300])
        pg.evaluate("()=>go('adm')");pg.wait_for_timeout(800);pg.click('button:text-is("AI agents")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('AI agents tab lists all five agents switched off and what they can never do','inventory' in t and 'hr' in t and 'post journals' in t,t[:300])
        pg.screenshot(path='/tmp/adm_ai.png')
        pg.click('tr:has-text("inventory") button:text-is("Switch on/off")');pg.wait_for_timeout(1000)
        chk('an agent can be switched on',sql("select enabled from ai_config where agent='inventory'")=='t')
        psql("insert into records(coll,id,data,u) values ('tasks','AIS1','{\"id\":\"AIS1\",\"no\":\"T-AI1\",\"kind\":\"ai\",\"key\":\"ai:inventory:X\",\"title\":\"Reorder cable\",\"desc\":\"Low stock\",\"priority\":\"normal\",\"status\":\"open\",\"t\":1,\"u\":1,\"comments\":[]}',1) on conflict do nothing")
        pg.click('button:text-is("AI suggestions")');pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('AI suggestion is listed for a person to decide','Reorder cable' in t,t[:300])
        pg.screenshot(path='/tmp/adm_ai_suggestions.png')
        pg.click('tr:has-text("Reorder cable") button:text-is("Accept")');pg.wait_for_timeout(500);pg.click('button:text-is("Save")');pg.wait_for_timeout(1000)
        chk('accepting makes it an open task for the person',sql("select data->>'status' from records where id='AIS1'")=='doing')
        pg.click('button:text-is("Automation rules")');pg.wait_for_timeout(1000)
        pg.click('button:text-is("New rule")');pg.wait_for_timeout(600)
        pg.fill('#sgf0','Old debts');pg.fill('#sgf2','60');pg.click('button:text-is("Save")');pg.wait_for_timeout(1500)
        t=pg.inner_text('#main');chk('automation rule saved and listed','Old debts' in t and '60' in t,t[-300:])
        chk('rule is stored on the server',sql("select count(*) from records where coll='airules'")=='1')
        pg.screenshot(path='/tmp/adm_rules.png')
        pg.click('button:text-is("Ask the assistant")');pg.wait_for_timeout(500);pg.fill('#aiq','Who owes us the most?');pg.click('#aigo');pg.wait_for_timeout(1500)
        pg.screenshot(path='/tmp/adm_chat.png')
        t=pg.inner_text('body');chk('assistant says plainly it is not set up when no key is on the server','not set up' in t.lower(),t[-300:])
        pg.evaluate("()=>closeM()")
        # menu limits: the manager has no Administration entry and is refused by the server
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('mgr'))
        r=pg.evaluate("async()=>{try{await API.get('/admin/users');return 'allowed'}catch(e){return e.message}}");chk('a manager is refused by the server',r!='allowed',r)
        # my security page
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        pg.evaluate("()=>go('me')");pg.wait_for_timeout(1000)
        t=pg.inner_text('#main');chk('My security page shows password, two-step and sign-ins','Change my password' in t and 'Two-step sign-in' in t and 'recent sign-ins' in t,t[:300])
        pg.screenshot(path='/tmp/adm_security.png')
        # two-step sign-in with a stand-in for the login service
        pg.evaluate("""()=>{window.__mf=[];SB={auth:{updateUser:async o=>{window.__mf.push(['pw',o.password]);return {}},mfa:{
          listFactors:async()=>({data:{totp:window.__on?[{id:'F1',status:'verified',friendly_name:'Phone'}]:[]}}),
          enroll:async()=>({data:{id:'F1',totp:{qr_code:'data:image/svg+xml;utf8,<svg xmlns=%22http://www.w3.org/2000/svg%22/>',secret:'ABCDSECRET'}}}),
          challenge:async()=>({data:{id:'C1'}}),verify:async o=>{window.__mf.push(['verify',o.code]);if(o.code==='123456'){window.__on=true;return {}}return {error:{message:'Invalid code'}}},
          unenroll:async()=>{window.__on=false;return {}},getAuthenticatorAssuranceLevel:async()=>({data:{currentLevel:'aal1',nextLevel:window.__on?'aal2':'aal1'}})}}};MS_RESET&&0}""".replace('MS_RESET&&0','0'))
        pg.evaluate("()=>go('dash')");pg.wait_for_timeout(300);pg.evaluate("()=>go('me')");pg.wait_for_timeout(900)
        pg.fill('#me_p1','short');pg.fill('#me_p2','short');pg.click('button:text-is("Change password")');pg.wait_for_timeout(400)
        chk('a short new password is refused',('at least 10' in pg.inner_text('#main')) and not pg.evaluate("()=>window.__mf.length"))
        pg.fill('#me_p1','Brand#New#Pass1');pg.fill('#me_p2','Brand#New#Pass1');pg.click('button:text-is("Change password")');pg.wait_for_timeout(500)
        chk('password change goes to the login service','Password changed' in pg.inner_text('#main') and pg.evaluate("()=>window.__mf[0][1]")=='Brand#New#Pass1')
        pg.click('button:text-is("Set up")');pg.wait_for_timeout(500);chk('QR and key are shown','ABCDSECRET' in pg.inner_text('#main'))
        pg.screenshot(path='/tmp/adm_mfa.png')
        pg.fill('#me_code','000000');pg.click('button:text-is("Turn on")');pg.wait_for_timeout(500);chk('a wrong code is refused','Invalid code' in pg.inner_text('#main'))
        pg.fill('#me_code','123456');pg.click('button:text-is("Turn on")');pg.wait_for_timeout(700);chk('two-step turns on','Two-step sign-in is on' in pg.inner_text('#main'))
        ANS[0]='123456'
        pg.evaluate("()=>{window.__on=true}");
        ok=pg.evaluate("async()=>{try{await mfaGate();return 'passed'}catch(e){return e.message}}");chk('sign-in asks for the code and accepts the right one',ok=='passed',ok)
        ANS[0]='999999'
        ok=pg.evaluate("async()=>{SB.auth.signOut=async()=>{};try{await mfaGate();return 'passed'}catch(e){return e.message}}");chk('three wrong codes end the sign-in',ok=='The sign-in code was not accepted',ok)
        chk('no page errors',not errs,errs[:3])
        br.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
