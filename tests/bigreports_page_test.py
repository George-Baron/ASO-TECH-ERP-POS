# Large reports page (bigreports.html) against a mocked server. Run: python3 tests/bigreports_page_test.py   (SHOTS=path saves a screenshot)
import asyncio,json,os,sys
from playwright.async_api import async_playwright
ROOT=os.path.join(os.path.dirname(os.path.abspath(__file__)),'..')
fails=0
def chk(n,ok,x=''):
    global fails
    print(('PASS ' if ok else 'FAIL ')+n,x)
    if not ok:fails+=1
CAT={'reports':[{'id':'sales','title':'Sales','group':['day','month','branch'],'detail':False,'text':'Sales by day.'},{'id':'product_history','title':'Product history','group':[],'detail':True,'text':'One product.'}],'branch':'ALL','status':{'ready':True,'summary_ready':True,'summary_upto':'2026-12-24','feed_on':True,'dirty_days':0}}
def run_result(body):
    rows=[{'k':'2026-12-%02d'%d,'n':100000+d,'total':1000000.5+d*1000} for d in range(1,25)]
    r={'report':body['report'],'title':'Sales','from':body['from'],'to':body['to'],'branch':body.get('branch') or 'ALL','group':'day','columns':[{'key':'k','label':'day','type':'text'},{'key':'n','label':'Sales','type':'int'},{'key':'total','label':'Total sold','type':'money'}],'rows':rows,'total':{'n':sum(x['n'] for x in rows),'total':sum(x['total'] for x in rows)},'meta':{'rows':len(rows),'generated_at':'2026-12-25T11:00:00Z'},'warnings':['These months are archived: 2026-01.']}
    return r
async def main():
    seen=[]
    async with async_playwright() as pw:
        b=await pw.chromium.launch();pg=await b.new_page(viewport={'width':1000,'height':900});errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        async def r(route):
            u=route.request.url
            if u.endswith('config.js'):return await route.fulfill(body="window.ASO_CONFIG={url:'https://sb.test',key:'k',wms:'https://rep.test'};",content_type='text/javascript')
            if u.startswith('file:'):return await route.continue_()
            if 'sb.test/auth' in u:return await route.fulfill(body=json.dumps({'access_token':'t'*30}),content_type='application/json')
            if u.endswith('/report/v1/catalog'):return await route.fulfill(body=json.dumps(CAT),content_type='application/json',headers={'access-control-allow-origin':'*','access-control-allow-headers':'*'})
            if u.endswith('/report/v1/run'):
                if route.request.method=='OPTIONS':return await route.fulfill(status=204,headers={'access-control-allow-origin':'*','access-control-allow-headers':'*'})
                body=json.loads(route.request.post_data);seen.append(body)
                if body.get('format')=='csv':return await route.fulfill(body='day,Sales\n2026-12-01,1',content_type='text/csv',headers={'access-control-allow-origin':'*'})
                if body['report']=='product_history' and not body.get('product'):return await route.fulfill(status=400,body=json.dumps({'error':'Give the product'}),content_type='application/json',headers={'access-control-allow-origin':'*'})
                return await route.fulfill(body=json.dumps(run_result(body)),content_type='application/json',headers={'access-control-allow-origin':'*'})
            await route.abort()
        await pg.route('**/*',r)
        await pg.goto('file://'+os.path.abspath(os.path.join(ROOT,'bigreports.html')));await pg.wait_for_timeout(400)
        chk('sign-in form shown',await pg.is_visible('#lf'))
        await pg.fill('#u','admin');await pg.fill('#p','x');await pg.click('#lf button');await pg.wait_for_timeout(600)
        t=await pg.inner_text('body');chk('catalog loaded, head office sees every branch','Run report' in t and 'every branch' in t and 'Summary is up to 2026-12-24' in t)
        await pg.click('#go');await pg.wait_for_timeout(600);t=await pg.inner_text('body')
        chk('report shown with totals and a warning','Total sold' in t and 'Total' in t and 'archived' in t and '2,400,' in t.replace(' ',''), t[-300:])
        chk('chart drawn',await pg.locator('.bars i').count()==24)
        chk('request had dates and group',seen and seen[0]['report']=='sales' and seen[0]['from']<seen[0]['to'] and seen[0]['group']=='day',seen[:1])
        await pg.select_option('#rp','product_history');await pg.wait_for_timeout(200);await pg.click('#go');await pg.wait_for_timeout(500)
        chk('server error shown to the user','Give the product' in await pg.inner_text('body'))
        await pg.select_option('#rp','sales');await pg.click('#go');await pg.wait_for_timeout(500)
        async with pg.expect_download() as d: await pg.click('#csv')
        dl=await d.value;chk('csv downloads',dl.suggested_filename.endswith('.csv'),dl.suggested_filename)
        if os.environ.get('SHOTS'):await pg.screenshot(path=os.environ['SHOTS'],full_page=True)
        chk('no page errors',not errs,errs);await b.close()
    print('fail=%d'%fails);sys.exit(1 if fails else 0)
asyncio.run(main())
