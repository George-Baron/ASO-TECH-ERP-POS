import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.po.length=0;
 const sh=locOf('shop');const mkp=(id,c)=>S.products.push({id,sku:id,name:'N'+id,category:'c',uom:'pcs',barcode:'',cost:c,price:30,tax:0,reorder:0,packs:[],u:now()});
 mkp('A',15);mkp('B',5);mkp('C',8);
 const mvd=(p,q,type,date,c,loc)=>{mv(p,(loc||sh).id,q,type,'T-'+type+date,c,'');S.moves[S.moves.length-1].date=date};
 mvd('A',10,'receipt','2026-11-01',10);mvd('A',10,'receipt','2026-12-01',20);mvd('A',-10,'sale','2026-12-05',15);
 mvd('B',10,'opening','2026-10-01',5);mvd('B',-4,'sale','2026-10-05',5);
 mvd('C',6,'adjust','2026-12-10',0);S.products[2].cost=8;
 const D=valData(),r=id=>D.rows.find(x=>x.p.id===id);
 ok('A: avg 10x15=150, FIFO takes newest layer 10x20=200, last cost 200',r('A').avg===150&&r('A').fifo===200&&r('A').last===200,[r('A').avg,r('A').fifo,r('A').last]);
 ok('B: 6 left, single layer cost 5 -> all methods 30',r('B').avg===30&&r('B').fifo===30&&r('B').last===30,r('B'));
 ok('C: no purchase layer, valued at average and flagged',r('C').fifo===48&&r('C').lay[0].est&&D.miss===1,r('C').lay);
 ok('totals add up',D.A===r2(150+30+48)&&D.F===r2(200+30+48),[D.A,D.F,D.L]);
 // consignment stock is left out
 const cl={id:'LC',branchId:cur(),name:'CONS',type:'bin',owner:'V9',u:now()};S.locations.push(cl);mvd('B',50,'receipt','2026-12-12',5,cl);
 ok('consignment excluded',valData().rows.find(x=>x.p.id==='B').q===6,valData().rows.find(x=>x.p.id==='B').q);
 // ledger comparison
 je('X','inv',[{acc:'1200',dr:228},{acc:'3000',cr:228}]);ok('ledger figure read from account 1200',valData().gl===228,valData().gl);
 // layers are returned newest first and sum to the on-hand quantity
 const l=r('A').lay;ok('layers newest first',l[0].date==='2026-12-01',l);
 // GRNI
 S.po.push({id:'PO1',no:'PO-1',branchId:cur(),vendorId:'V9',date:'2026-12-01',t:now(),lines:[{p:'A',q:10,rec:10,billed:4,c:10}],u:now()});
 const g=grniData();ok('GRNI: 6 units received not billed',g.rows.length===1&&g.rows[0].q===6&&g.rows[0].v===60&&g.sum===60,g.rows.map(x=>[x.o.no,x.q,x.v]));
 S.po[0].lines[0].billed=10;ok('fully billed PO drops out',grniData().rows.length===0,1);
 invTab='val';go('stock');render();ok('valuation tab renders',document.body.textContent.includes('Weighted average')&&document.body.textContent.includes('FIFO'),1);
 _layerView('A');ok('layer view opens',document.body.textContent.includes('FIFO layers'),1);_grniShow();ok('GRNI view opens',document.body.textContent.includes('not yet billed'),1);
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
