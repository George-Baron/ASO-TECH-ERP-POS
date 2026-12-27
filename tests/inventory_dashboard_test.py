import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));window.alert=()=>{};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.lots.length=0;S.po.length=0;S.dos.length=0;
 const sh=locOf('shop'),A=cur(),qL=qLoc();
 const mk=(id,o)=>S.products.push(Object.assign({id,sku:id,name:id,category:'c',uom:'pcs',barcode:id,cost:10,price:15,tax:0,reorder:0,packs:[],u:now()},o||{}));
 mk('A',{reorder:5});mk('B',{reorder:5,max:20});mk('C');mk('D');mk('E');mk('F',{track:'lot'});
 const mv_=(p,q,type,date,loc,lot)=>S.moves.push({id:nid('M'),t:now(),date:date||today(),branchId:A,p,loc:loc||sh.id,q,type,ref:'T',cost:10,lot:lot||'',by:''});
 mv_('A',3,'opening');          // low (3<=5)
 mv_('B',30,'opening');          // overstock (30>20)
 mv_('C',50,'opening',addDays(today(),-200));  // non-moving (no sales)
 mv_('D',100,'opening');mv_('D',-90,'sale',addDays(today(),-10)); // 10 left, sold 90 in 90d -> cover 10d = fast
 mv_('E',-2,'adjust');          // negative
 mv_('F',10,'receipt',today(),sh.id,'L1');mv_('F',4,'receipt',today(),qL.id,'L2');
 S.lots.push({id:'LT1',p:'F',no:'L1',exp:addDays(today(),-1),recv:today(),u:now()});S.lots.push({id:'LT2',p:'F',no:'L2',exp:addDays(today(),10),recv:today(),u:now()});
 S.po.push({id:'PO1',no:'PO1',branchId:A,vendorId:'x',lines:[{p:'A',q:20,rec:5,c:10}],status:'partial',date:today(),u:now()});
 S.dos.push({id:'DO1',no:'DO1',branchId:A,custId:'P_walkin',lines:[{p:'D',q:4,price:15}],picks:[],status:'draft',date:today(),u:now()});
 const D=invDash(),n=k=>D.G[k][1].map(p=>p.id).sort().join(',');
 ok('low',n('low')==='A',n('low'));ok('over',n('over')==='B',n('over'));ok('non-moving',n('nonm').includes('C')&&!n('nonm').includes('D'),n('nonm'));
 ok('fast',n('fast')==='D',n('fast'));ok('negative',n('neg')==='E',n('neg'));ok('expired',n('exp')==='F'&&D.per.F.exp===10,[n('exp'),D.per.F.exp]);
 ok('near expiry (in quarantine lot)',n('near')==='F'&&D.per.F.near===4,D.per.F.near);ok('quarantine',n('qua')==='F'&&D.per.F.qua===4,D.per.F.qua);
 ok('incoming = ordered - received',D.per.A.inc===15&&n('inc')==='A',D.per.A.inc);ok('reserved from open DO',D.per.D.res===4,D.per.D.res);
 const T=tot();let q=0,v=0;S.products.forEach(p=>{q+=T[p.id]||0;v+=(T[p.id]||0)*p.cost});
 ok('total qty and value match the ledger',D.tot.qty===r3(q)&&D.tot.val===r2(v),[D.tot.qty,q,D.tot.val,v]);
 ok('out 90d',D.tot.out90===90,D.tot.out90);ok('pending counts',D.tot.po===1&&D.tot.dp===1,[D.tot.po,D.tot.dp]);
 invTab='dash';go('stock');render();const t=document.body.textContent;ok('page renders cards',t.includes('Inventory dashboard')&&t.includes('Needs attention'),1);
 _invDrill('low');ok('drill-down lists the product',document.querySelector('#modal')?.textContent.includes('Low stock')||document.body.textContent.includes('Low stock (at or below'),1);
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
        for x in await pg.evaluate(JS):print(x[:220])
        print('errors',errs)
asyncio.run(main())
