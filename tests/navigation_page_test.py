# Launcher and module navigation: real browser, real gateway. Run from repo root: python3 tests/navigation_page_test.py
import json,os,re,subprocess,sys,time
from playwright.sync_api import sync_playwright
ROOT=os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)),'..'))
SEED=re.search(r'SEED=r"""(.*?)"""',open(os.path.join(ROOT,'tests','shots.py')).read(),re.S).group(1)
PORT=8816;fails=0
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
        pg.goto('file://'+os.path.join(ROOT,'index.html')+'?nav=new');pg.wait_for_timeout(1200)
        pg.evaluate(SEED);pg.wait_for_timeout(800)
        pg.evaluate("t=>{API.setTokenProvider(async refresh=>refresh?'':t)}",TOK('admin'))
        vis=lambda s:pg.is_visible(s)
        names=lambda s:pg.evaluate("s=>[...document.querySelectorAll(s+' .nx-app b')].map(x=>x.textContent)",s)
        # launcher
        chk('launcher is the first screen',vis('.nx-home') and pg.evaluate("()=>location.hash") in ('','#/'),pg.evaluate("()=>location.hash"))
        cols=pg.evaluate("()=>[...document.querySelectorAll('.nx-col')].map(c=>c.querySelector('h2').textContent)")
        chk('two columns',cols==['Core business','Operations & support'],cols)
        L=names('.nx-col:nth-child(1)');R=names('.nx-col:nth-child(2)')
        chk('left column modules in order',L[:9]==['Dashboard','Operations','POS','Sales','Purchases','Inventory','Logistics','Online Store','Worker Mode'],L)
        chk('right column modules in order',R[:10]==['Restaurant','Manufacturing','Quality','Warehouse','Helpdesk','Coupons & Gifts','Human Resources','Accounting','CRM','Settings'],R)
        chk('launcher shows no sheets or tables',pg.evaluate("()=>document.querySelectorAll('#main table,#main #psv_body,#main .tb').length")==0)
        chk('columns scroll on their own',pg.evaluate("()=>getComputedStyle(document.querySelector('.nx-list')).overflowY")=='auto')
        pg.screenshot(path='/tmp/nav_1_launcher.png')
        # enter Purchases: menus only
        pg.click('.nx-app:has-text("Purchases")');pg.wait_for_timeout(500)
        chk('module landing shows menu groups only',vis('.nx-land') and pg.evaluate("()=>document.querySelectorAll('#main table,#psv_body').length")==0 and pg.evaluate("()=>location.hash")=='#/po')
        groups=pg.evaluate("()=>[...document.querySelectorAll('#mbar .nx-gb')].map(b=>b.textContent.trim())")
        chk('Purchases has its menu groups',groups[:4]==['Orders','Requisitions & RFQs','Products','Claims & subcontracting'],groups)
        pg.screenshot(path='/tmp/nav_2_landing.png')
        # dropdown opens on click, not on hover
        pg.hover('#mbar .nx-gb:has-text("Orders")');pg.wait_for_timeout(200)
        chk('hover does not open the menu',not vis('#nx_dd'))
        pg.click('#mbar .nx-gb:has-text("Orders")');pg.wait_for_timeout(200)
        chk('click opens the dropdown',vis('#nx_dd') and 'Vendor bills' in pg.inner_text('#nx_dd'))
        pg.screenshot(path='/tmp/nav_3_dropdown.png')
        pg.click('#nx_dd button:text-is("Vendor bills")');pg.wait_for_timeout(1200)
        chk('route for a page',pg.evaluate("()=>location.hash")=='#/po/bill')
        chk('page title and breadcrumb',pg.inner_text('#nx_title')=='Vendor bills' and re.sub(r'\s+','',pg.inner_text('.nx-crumb'))=='Home/Purchases/Orders/Vendorbills',pg.inner_text('.nx-crumb'))
        chk('only this workspace is shown',vis('#psv_body') and not vis('#psv_tabs') and pg.evaluate("()=>document.querySelectorAll('#main h2:not([style*=none])').length")>=0 and not vis('button:text-is("Receiving sheets")'))
        pg.screenshot(path='/tmp/nav_4_page.png')
        pg.click('#mbar .nx-gb:has-text("Requisitions")');pg.click('#nx_dd button:text-is("RFQs and quotations")');pg.wait_for_timeout(1500)
        chk('nested workspace route',pg.evaluate("()=>location.hash")=='#/po/prf-rf' and pg.inner_text('#nx_title')=='RFQs and quotations',pg.evaluate("()=>location.hash"))
        chk('RFQ workspace shows its own action',pg.is_visible('button:text-is("New RFQ")') or 'RFQ' in pg.inner_text('#main'),pg.inner_text('#main')[:200])
        pg.go_back();pg.wait_for_timeout(1200)
        chk('browser Back returns to the earlier page',pg.inner_text('#nx_title')=='Vendor bills' and pg.evaluate("()=>location.hash")=='#/po/bill',pg.evaluate("()=>location.hash"))
        pg.go_forward();pg.wait_for_timeout(1200)
        chk('browser Forward works',pg.inner_text('#nx_title')=='RFQs and quotations')
        pg.click('.nx-crumb a:text-is("Purchases")');pg.wait_for_timeout(400)
        chk('breadcrumb parent opens the module menu',vis('.nx-land'))
        pg.click('.nx-crumb a:text-is("Home")');pg.wait_for_timeout(400)
        chk('breadcrumb Home opens the launcher',vis('.nx-home'))
        # direct address
        pg.evaluate("()=>{location.hash='#/stock/adj'}");pg.wait_for_timeout(1200)
        chk('direct address opens that page',pg.inner_text('#nx_title')=='Adjustments' and vis('#ssk_body'),pg.inner_text('#nx_title'))
        # every menu item of every module opens its own page
        bad=[];n=0
        mods=pg.evaluate("()=>Object.keys(NAVX.apps).filter(m=>can('v:'+m))")
        for m in mods:
            items=pg.evaluate("m=>NAVX.menus(m).flatMap(g=>g.items.map(i=>[g.label,i.id,i.label]))",m)
            if not items:
                pg.evaluate("m=>NAVX.enter(m)",m);pg.wait_for_timeout(250)
                if not (vis('#main .nx-ws') and pg.inner_text('#nx_title')==pg.evaluate("m=>NAVX.apps[m].n",m)):bad.append((m,'single'))
                continue
            for g,i,l in items:
                n+=1
                pg.evaluate("a=>NAVX.open(a[0],a[1])",[m,i]);pg.wait_for_timeout(220)
                t=pg.inner_text('#nx_title');act=pg.evaluate("()=>document.querySelectorAll('#mbar .nx-gb.act').length")
                if t!=l or act!=1 or pg.evaluate("()=>location.hash")!='#/%s/%s'%(m,i):bad.append((m,i,l,t,act))
        chk('every module and menu item opens exactly its own page (%d items, %d modules)'%(n,len(mods)),not bad,bad[:6])
        chk('no script errors while navigating',not errs,errs[:3])
        # permissions
        pg.evaluate("()=>NAVX.home()");pg.wait_for_timeout(300)
        pg.evaluate("()=>{window._r=U.role;U.role='cashier';render()}");pg.wait_for_timeout(300)
        Lc=names('.nx-col:nth-child(1)')+names('.nx-col:nth-child(2)')
        chk('launcher follows the role (cashier)','Accounting' not in Lc and 'Administration' not in Lc and 'POS' in Lc,Lc)
        pg.evaluate("()=>{U.role=window._r;render()}");pg.wait_for_timeout(300)
        # administrator arranges columns
        pg.click('.nx-cf');pg.wait_for_timeout(300)
        pg.select_option('.nx-cfg select[data-id="log"]','R');pg.select_option('.nx-cfg select[data-id="crm"]','H')
        pg.click('button:text-is("Save")');pg.wait_for_timeout(400)
        L2=names('.nx-col:nth-child(1)');R2=names('.nx-col:nth-child(2)')
        chk('administrator moved Logistics and hid CRM','Logistics' in R2 and 'Logistics' not in L2 and 'CRM' not in R2+L2,(L2,R2))
        pg.click('.nx-cf');pg.click('button:text-is("Restore defaults")');pg.wait_for_timeout(400)
        chk('defaults restored','Logistics' in names('.nx-col:nth-child(1)') and 'CRM' in names('.nx-col:nth-child(2)'))
        # screens
        pg.evaluate("()=>NAVX.open('acct','tb')");pg.wait_for_timeout(1200);pg.screenshot(path='/tmp/nav_5_accounting.png')
        pg.evaluate("()=>NAVX.home()");pg.set_viewport_size({'width':820,'height':900});pg.wait_for_timeout(300);pg.screenshot(path='/tmp/nav_6_tablet.png')
        chk('tablet keeps two columns',pg.evaluate("()=>getComputedStyle(document.querySelector('.nx-cols')).gridTemplateColumns.split(' ').length")==2)
        pg.set_viewport_size({'width':390,'height':800});pg.wait_for_timeout(300);pg.screenshot(path='/tmp/nav_7_phone.png')
        chk('phone stacks the columns',pg.evaluate("()=>getComputedStyle(document.querySelector('.nx-cols')).gridTemplateColumns.split(' ').length")==1 and pg.evaluate("()=>document.documentElement.scrollWidth<=innerWidth+1"))
        pg.evaluate("()=>NAVX.open('po','bill')");pg.wait_for_timeout(900);pg.screenshot(path='/tmp/nav_8_phone_page.png')
        chk('phone page has no sideways scroll',pg.evaluate("()=>document.documentElement.scrollWidth<=innerWidth+1"))
        b.close()
finally:
    srv.terminate()
print('FAILS',fails);sys.exit(1 if fails else 0)
