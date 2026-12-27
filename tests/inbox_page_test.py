# Inbox page: real gateway on a test database, real browser. Run from repo root: python3 tests/inbox_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8798;fails=0
def chk(n,ok,x=''):
    global fails
    print(('PASS ' if ok else 'FAIL ')+n,x if not ok else '')
    if not ok:fails+=1
srv=subprocess.Popen(['node','render-server/test/erp_dev_server.mjs'],cwd=ROOT,env=dict(os.environ,PORT=str(PORT)),stdout=subprocess.PIPE,text=True)
try:
    t0=time.time();ready=False
    while time.time()-t0<60:
        if 'READY' in srv.stdout.readline():ready=True;break
    chk('test server started',ready)
    TOK=lambda w:'tok-'+w+'-'*(22-len(w))
    with sync_playwright() as p:
        b=p.chromium.launch();pg=b.new_page(viewport={'width':1100,'height':800});errs=[];pg.on('pageerror',lambda e:errs.append(str(e)+(getattr(e,'stack','') or '')))
        def r(route):
            u=route.request.url
            if u.endswith('config.js'):return route.fulfill(body="window.ASO_CONFIG={url:'https://sb.test',key:'k',server:'http://127.0.0.1:%d'};"%PORT,content_type='text/javascript')
            if u.startswith('file:') or '127.0.0.1' in u:return route.continue_()
            route.abort()
        pg.route('**/*',r)
        pg.goto('file://'+os.path.join(ROOT,'index.html'));pg.wait_for_timeout(1200)
        pg.evaluate(SEED);pg.wait_for_timeout(600)
        tok=lambda w:pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK(w))
        tok('admin')
        pol=pg.evaluate("async()=>{const r=await API.post('/approvals/policies',{name:'PO',module:'procurement',entity:'po',steps:[{level:1,role:'manager',limit:1000},{level:2,role:'admin'}]});return !!r.policy}")
        chk('administrator creates a policy through the API',pol is True)
        tok('buyer')
        s=pg.evaluate("async()=>{const r=await API.approvalSubmit({module:'procurement',entity:'po',record:'PO-77',amount:4000,reason:'Restock chargers'});return [r.required,r.status]}")
        chk('buyer submits a purchase order for approval',s==[True,'pending'],s)
        has=pg.evaluate("()=>NAV.some(n=>n[0]==='inbox')");chk('Inbox is in the menu',has)
        tok('mgr');pg.evaluate("()=>{INB.rows=null;go('inbox')}");pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.body.innerText")
        print(errs);chk("manager sees the request waiting",('Waiting for me (1)' in t) and 'PO-77' in t and 'Ben Buyer' in t,t[:400])
        pg.screenshot(path='/tmp/inbox_wait.png')
        pg.click('text=PO-77');pg.wait_for_timeout(800)
        t=pg.evaluate("()=>document.body.innerText");chk('detail shows levels and history',('Approval levels' in t) and 'submit' in t and 'Restock chargers' in t,t[:500])
        pg.screenshot(path='/tmp/inbox_detail.png')
        pg.click('button:text-is("Reject")');pg.wait_for_timeout(400)
        chk('reject without a reason is refused on screen',pg.evaluate("()=>document.getElementById('toast').textContent").startswith('Write a reason'))
        pg.click('button:text-is("Approve")');pg.wait_for_timeout(1200)
        st=pg.evaluate("async()=>{const r=await API.approvals({status:'pending'});return r.rows[0]&&r.rows[0].current_level}")
        chk('approval moved the request to level 2 (needs administrator)',st==2,st)
        tok('admin');pg.evaluate("()=>{INB.rows=null;INB.tab='wait';go('inbox')}");pg.wait_for_timeout(1200)
        pg.click('text=PO-77');pg.wait_for_timeout(800);pg.click('button:text-is("Approve")');pg.wait_for_timeout(1200)
        tok('buyer');pg.evaluate("()=>{INB.rows=null;INB.tab='mine';go('inbox')}");pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.body.innerText");chk('buyer sees it approved',('Approved' in t) and 'PO-77' in t,t[:400])
        pg.evaluate("()=>{INB.tab='notes';inbPaint()}");pg.wait_for_timeout(300)
        t=pg.evaluate("()=>document.body.innerText");chk('buyer notification shows approval',('Approved: po PO-77' in t),t[:500])
        pg.screenshot(path='/tmp/inbox_notes.png')
        pg.click('text=Mark all as read');pg.wait_for_timeout(800)
        n=pg.evaluate("async()=>(await API.notifCount()).count");chk('mark all as read',n==0,n)
        chk('no page errors',not errs,errs);b.close()
finally:
    srv.terminate()
print('fail=%d'%fails);sys.exit(1 if fails else 0)
