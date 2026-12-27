import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.po.length=0;
 const sh=locOf('shop');const mkp=(id,c,v)=>S.products.push({id,sku:id,name:'N'+id,category:'c',uom:'pcs',barcode:'',cost:c,price:c*2,tax:0,reorder:0,packs:[],vendor:v||'',u:now()});
 mkp('A',100,'V9');mkp('B',10,'V9');mkp('C',10,'V9');mkp('S',10,'V9');
 const base=monthKey(today());const sell=(p,k,q)=>{mv(p,sh.id,-q,'sale','X'+p+k,10,'');S.moves.at(-1).date=k+'-15'};
 mv('A',sh.id,10000,'opening','O',100,'');mv('B',sh.id,10000,'opening','O',10,'');mv('C',sh.id,50,'opening','O',10,'');mv('S',sh.id,10000,'opening','O',10,'');
 for(let i=1;i<=6;i++){const k=monthAdd(base,-i);sell('A',k,30);sell('B',k,100);sell('C',k,60)}
 let D=fcData(),r=p=>D.rows.find(x=>x.p.id===p);
 ok('constant demand: next month = 30, no seasonality, error ~0',Math.round(r('A').f.next)===30&&!r('A').f.seasonal&&r('A').f.wape<0.01,[r('A').f.next,r('A').f.wape]);
 // EOQ = sqrt(2*D*S/(c*h)): D=360, S=2000, c=100, h=.2 -> sqrt(72000)=268.3 -> 269
 ok('EOQ formula',r('A').eoq===Math.ceil(Math.sqrt(2*360*2000/(100*0.2))),r('A').eoq);
 ok('zero-variance demand: no safety stock, ROP = demand over lead time (7d x 1/day = 7)',r('A').ss===0&&r('A').rop===7,[r('A').ss,r('A').rop]);
 // volatile demand gets safety stock
 for(let i=1;i<=6;i++){const k=monthAdd(base,-i);sell('S',k,i%2?10:90)}D=fcData();ok('volatile demand has safety stock above 0',r('S').ss>0&&r('S').rop>r('S').f.next/30*7,[r('S').ss,r('S').rop]);
 // C: on hand 50-360=-310 -> negative; position under ROP -> order now
 ok('low position triggers a suggested order, large stock does not',r('C').sug>0&&r('A').sug===0&&r('B').sug===0,[r('C').sug,r('A').sug]);
 // trend: smoothing follows recent months, backtest picks the better method
 mkp('T',10,'V9');mv('T',sh.id,10000,'opening','O',10,'');[10,10,10,20,40,80].forEach((q,i)=>sell('T',monthAdd(base,-(6-i)),q));D=fcData();
 ok('rising demand: forecast is above plain old average (energy 28)',r('T').f.next>28,[r('T').f.next,r('T').f.best,r('T').f.wape]);
 // seasonality: 3 years, December triple
 mkp('X',10,'V9');mv('X',sh.id,100000,'opening','O',10,'');for(let i=1;i<=30;i++){const k=monthAdd(base,-i);sell('X',k,k.endsWith('-'+monthAdd(base,0).slice(5))?90:30)}
 D=fcData();const x=r('X');const nextM=monthAdd(base,0).slice(5);ok('seasonal factor applies only with 2+ years and the target month matters',x.f.seasonal===(x.f.si!==1)&&x.f.n>=24,[x.f.si,x.f.n]);
 ok('short history flagged and no seasonality',r('A').f.n<24&&!r('A').f.seasonal,1);
 // too little history excluded
 mkp('N',10,'V9');sell('N',monthAdd(base,-1),5);D=fcData();ok('one month of sales gives no forecast',!r('N'),1);
 // settings
 fcSet();$('#f_al').value='2';_ok();ok('bad smoothing weight refused',/between 0.05 and 0.9/.test(msg),msg);
 $('#f_al').value='0.5';$('#f_sv').value='99';$('#f_oc').value='5000';_ok();ok('settings saved',S.settings.fcAlpha===0.5&&S.settings.fcService===99&&S.settings.orderCost===5000,S.settings);
 D=fcData();ok('higher service level raises safety stock',r('S').ss>=1,r('S').ss);
 const po0=S.po.length;fcMakePO();ok('draft POs created for products to order',S.po.length===po0+1&&S.po.at(-1).status==='draft'&&S.po.at(-1).lines.some(l=>l.p==='C'),S.po.at(-1));
 invTab='fc';go('stock');render();ok('forecast tab renders',document.body.textContent.includes('Forecast accuracy')&&document.body.textContent.includes('Order now'),1);
 ok('books untouched',S.journals.length===0,1);
 return R}"""
async def main():
    async with async_playwright() as pw:
        b=await pw.chromium.launch();ctx=await b.new_context();pg=await ctx.new_page()
        async def r(route):
            u=route.request.url
            await (route.continue_() if u.startswith('file:') and not u.endswith('config.js') else route.abort())
        await pg.route('**/*',r);errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('file:///home/claude/work/index.html');await pg.wait_for_timeout(1200)
        await pg.evaluate(SEED);await pg.wait_for_timeout(600)
        for x in await pg.evaluate(JS):print(x[:230])
        print('errors',errs)
asyncio.run(main())
