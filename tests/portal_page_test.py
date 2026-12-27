import asyncio, json
from playwright.async_api import async_playwright
ROOT='file:///home/claude/work/'
async def page_for(b, url, body):
    pg=await b.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    async def h(r):
        u=r.request.url
        if u.startswith('file:'): return await r.continue_()
        if 'portal_view' in u:
            h.calls.append((r.request.post_data, r.request.headers.get('apikey')))
            return await r.fulfill(status=200,content_type='application/json',body=json.dumps(body))
        await r.abort()
    h.calls=[]
    await pg.route('**/*',h)
    await pg.add_init_script("window.ASO_CONFIG={url:'https://x.supabase.co',key:'anonkey'}")
    await pg.goto(url); await pg.wait_for_timeout(500)
    return pg,errs,h.calls
async def main():
    res=[]
    def ok(n,c,v=''): res.append(('PASS ' if c else 'FAIL ')+n+'  '+str(v)[:120])
    async with async_playwright() as pw:
        b=await pw.chromium.launch()
        tok='0123456789abcdef0123456789abcdef'
        cust={'name':'<img src=x onerror=window.__x=1>Ada','type':'customer','invoices':[{'no':'INV-1','date':'2026-12-01','total':1000,'paid':400,'due':600}],'orders':[{'no':'DO-1','date':'2026-12-01','status':'delivered'}]}
        pg,errs,calls=await page_for(b,ROOT+'portal.html?t='+tok,cust); t=await pg.inner_text('#app')
        ok('customer sees name, invoice, amount owed',('INV-1' in t) and ('600' in t) and ('DO-1' in t),t[:80])
        ok('no vendor sections for a customer','Purchase orders' not in t and 'Bills' not in t)
        ok('name is escaped, no script ran',await pg.evaluate('window.__x')is None and 'Ada' in t)
        ok('request carries only the token and the anon key',len(calls)==1 and json.loads(calls[0][0])=={'tok':tok} and len(calls[0][1])>20,calls)
        ok('no page errors',errs==[],errs)
        ven={'name':'Sup Ltd','type':'vendor','purchase_orders':[{'no':'PO-1','date':'2026-12-02','status':'received'}],'bills':[{'no':'BILL-1','date':'2026-12-03','total':700,'paid':200,'due':500}]}
        pg,errs,calls=await page_for(b,ROOT+'portal.html?t='+tok,ven); t=await pg.inner_text('#app')
        ok('vendor sees PO and bill, no invoices','PO-1' in t and 'BILL-1' in t and 'Invoices' not in t,t[:80])
        pg,errs,calls=await page_for(b,ROOT+'portal.html?t='+tok,None); t=await pg.inner_text('#app')
        ok('turned-off link says so',('no longer active' in t),t)
        pg,errs,calls=await page_for(b,ROOT+'portal.html?t=short',cust); t=await pg.inner_text('#app')
        ok('bad token: message and no request',('not valid' in t) and calls==[],t)
        pg,errs,calls=await page_for(b,ROOT+'portal.html',cust); t=await pg.inner_text('#app')
        ok('no token: message and no request',('not valid' in t) and calls==[],t)
        await b.close()
    print('\n'.join(res))
asyncio.run(main())
