import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));window.alert=()=>{};window.confirm=()=>true;
 const p=S.products[0];p.price=100;p.cost=60;p.category='Cat1';const cu=S.partners.find(x=>x.id==='P_walkin');
 const C={id:'CUX',name:'Acme',type:'customer',disc:0,u:now()};S.partners.push(C);
 ok('no rules -> normal price',plPrice(p,1,'').price===100,plPrice(p,1,''));
 S.prules.push({id:'R1',name:'Promo',scope:'prod',key:p.id,cust:'',kind:'pct',val:10,minQ:1,from:'',to:'',on:true,u:now()});
 ok('10% promo',plPrice(p,1,'').price===90,plPrice(p,1,''));
 S.prules.push({id:'R2',name:'Bulk',scope:'cat',key:'Cat1',cust:'',kind:'fixed',val:80,minQ:10,from:'',to:'',on:true,u:now()});
 ok('qty break not reached',plPrice(p,9,'').price===90,1);ok('qty break reached, best wins',plPrice(p,10,'').price===80&&plPrice(p,10,'').rule.id==='R2',plPrice(p,10,''));
 S.prules.push({id:'R3',name:'Acme only',scope:'all',key:'',cust:'CUX',kind:'pct',val:30,minQ:1,from:'',to:'',on:true,u:now()});
 ok('customer rule only for that customer',plPrice(p,1,'CUX').price===70&&plPrice(p,1,'').price===90,[plPrice(p,1,'CUX').price,plPrice(p,1,'').price]);
 S.prules.push({id:'R4',name:'Past',scope:'all',key:'',cust:'',kind:'pct',val:99,minQ:1,from:'2020-01-01',to:'2020-12-31',on:true,u:now()});
 S.prules.push({id:'R5',name:'Off',scope:'all',key:'',cust:'',kind:'pct',val:99,minQ:1,from:'',to:'',on:false,u:now()});
 ok('expired and switched-off rules ignored',plPrice(p,1,'').price===90,plPrice(p,1,''));
 ok('rule never raises the price',(S.prules.push({id:'R6',name:'High',scope:'all',cust:'',kind:'fixed',val:500,minQ:1,on:true}),plPrice(p,1,'').price)===90,1);
 // POS: sell 1 as walk-in and as Acme via real calc/pay path
 S.sessions=S.sessions||[];
 cart=[{p:p.id,q:1,d:0}];cust='';let c=calc();ok('POS line uses promo',c.lines[0].price===90&&c.net===90,[c.lines[0].price,c.net]);
 cust='CUX';c=calc();ok('POS line uses customer price',c.lines[0].price===70,c.lines[0].price);
 cart=[{p:p.id,q:10,d:0}];cust='';c=calc();ok('POS qty break',c.lines[0].price===80&&c.net===800,[c.lines[0].price,c.net]);
 cart=[{p:p.id,q:1,d:10}];cust='';c=calc();ok('manual discount stacks on rule price',c.net===81,c.net);
 S.prules.length=0;cart=[{p:p.id,q:1,d:0}];c=calc();ok('after deleting rules back to 100',c.net===100,c.net);
 // rule form validation
 S.prules.push({id:'R7',name:'X',scope:'prod',key:'GONE',cust:'',kind:'pct',val:5,minQ:1,on:true});ok('rule for deleted product is harmless',plPrice(p,1,'').price===100&&ruleTxt(S.prules[0]).includes('deleted'),1);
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
        for x in await pg.evaluate(JS):print(x)
        await pg.evaluate("()=>{S.prules=[];go('set')}");await pg.wait_for_timeout(300)
        print('panel',await pg.evaluate("()=>document.body.textContent.includes('Price rules (pricelists')"),'errors',errs)
asyncio.run(main())
