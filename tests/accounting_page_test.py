# Accounting (server) page: real gateway on a test database, real browser. Run from repo root: python3 tests/accounting_page_test.py
import os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8795;fails=0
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
        pg.on('dialog',lambda d:d.accept('Posted by mistake'))
        def r(route):
            u=route.request.url
            if u.endswith('config.js'):return route.fulfill(body="window.ASO_CONFIG={url:'https://sb.test',key:'k',server:'http://127.0.0.1:%d'};"%PORT,content_type='text/javascript')
            if u.startswith('file:') or '127.0.0.1' in u:return route.continue_()
            route.abort()
        pg.route('**/*',r)
        pg.goto('file://'+os.path.join(ROOT,'index.html'));pg.wait_for_timeout(1200)
        pg.evaluate(SEED);pg.wait_for_timeout(600)
        bid=pg.evaluate("()=>cur()")
        ok=psql(f"insert into records(coll,id,data,u,branch_id) values ('branches','{bid}','{{\"name\":\"Main\",\"code\":\"MAIN\"}}',1,'{bid}'),('accounts','1000','{{\"name\":\"Cash\",\"type\":\"asset\"}}',1,NULL),('accounts','4000','{{\"name\":\"Sales\",\"type\":\"income\"}}',1,NULL),('accounts','5000','{{\"name\":\"Rent\",\"type\":\"expense\"}}',1,NULL),('accounts','1500','{{\"name\":\"Assets\",\"type\":\"asset\"}}',1,NULL)")
        chk('test accounts inserted',ok.returncode==0,ok.stderr)
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        chk('Accounting appears once in the menu',pg.evaluate("()=>NAV.filter(n=>/^Accounting/.test(n[1])).length===1"))
        pg.evaluate("()=>go('acct')");pg.wait_for_timeout(1000)
        pg.click('#asv_tabs >> text=Journal');pg.wait_for_timeout(800)
        pg.click('button:text-is("New journal entry")');pg.wait_for_timeout(300)
        pg.fill('#aj_m','January rent')
        pg.fill('.asv_l:nth-child(1) .asv_a','5000');pg.fill('.asv_l:nth-child(1) .asv_d','250')
        pg.fill('.asv_l:nth-child(2) .asv_a','1000');pg.fill('.asv_l:nth-child(2) .asv_c','250')
        pg.click('button:text-is("Post entry")');pg.wait_for_timeout(1500)
        t=pg.evaluate("()=>document.getElementById('asv_body').innerText")
        chk('entry posted with a server number','JE-' in t and 'January rent' in t and '250' in t,t[:300])
        pg.screenshot(path='/tmp/asrv_journal.png')
        pg.click('#asv_body >> text=Reverse');pg.wait_for_timeout(1500)
        t=pg.evaluate("()=>document.getElementById('asv_body').innerText")
        chk('reversal posted and shown','reversal' in t.lower(),t[:300])
        pg.click('#asv_tabs >> text=Trial balance');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('asv_body').innerText")
        chk('trial balance says debits equal credits','Debits equal credits' in t,t[:300])
        pg.screenshot(path='/tmp/asrv_tb.png')
        pg.click('#asv_tabs >> text=Reports');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('asv_body').innerText")
        chk('reports show profit and loss and a balanced balance sheet','Net profit' in t and 'balance sheet balances' in t,t[:300])
        pg.screenshot(path='/tmp/asrv_reports.png')
        pg.click('#asv_tabs >> text=Fixed assets');pg.wait_for_timeout(800)
        pg.click('button:text-is("New fixed asset")');pg.wait_for_timeout(300)
        pg.fill('#fa_n','Test van');pg.fill('#fa_k','12000');pg.fill('#fa_l','12');pg.click('button:text-is("Save")');pg.wait_for_timeout(1200)
        t=pg.evaluate("()=>document.getElementById('asv_body').innerText")
        chk('asset saved with a server number','Test van' in t and 'FA-S-' in t,t[:300])
        pg.screenshot(path='/tmp/asrv_assets.png')
        pg.click('#asv_tabs >> text=Chart of accounts');pg.wait_for_timeout(1000)
        t=pg.evaluate("()=>document.getElementById('asv_body').innerText")
        chk('chart lists the accounts','Cash' in t and 'Rent' in t,t[:200])
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('cash'))
        pg.click('#asv_tabs >> text=Trial balance');pg.wait_for_timeout(1000)
        t=pg.evaluate("()=>document.getElementById('asv_body').innerText")
        chk('a cashier is refused by the server','cannot' in t.lower(),t[:200])
        chk('no script errors',not errs,errs)
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
