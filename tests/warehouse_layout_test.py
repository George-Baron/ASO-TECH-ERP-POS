import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const b=cur();S.products.length=0;S.moves.length=0;
 S.products.push({id:'A',sku:'A',name:'NA',category:'c',uom:'pcs',barcode:'',cost:10,price:15,tax:0,reorder:0,packs:[],u:now()});
 const before=S.locations.length;
 _locGen();$('#f_zone').value='A';$('#f_aisles').value=2;$('#f_racks').value=2;$('#f_shelves').value=2;$('#f_bins').value=3;$('#f_cap').value=10;_ok();
 const bins=S.locations.filter(l=>l.type==='storage'&&l.parentId&&l.lvl==='bin');
 ok('generated 2x2x2x3 = 24 bins',bins.length===24,bins.length);ok('containers created',S.locations.filter(l=>l.type==='zone').length===1&&S.locations.filter(l=>l.type==='aisle').length===2&&S.locations.filter(l=>l.type==='rack').length===4&&S.locations.filter(l=>l.type==='shelf').length===8,1);
 ok('bin has path and cap',locPath(bins[0].id).split(' › ').length===5&&bins[0].cap===10,locPath(bins[0].id));
 ok('bins can be picked, containers cannot',locOpts().some(o=>o[0]===bins[0].id)&&!locOpts().some(o=>o[1]==='A'),1);
 // regenerate same zone refused and leaves nothing half-made
 const n1=S.locations.length;_locGen();$('#f_zone').value='A';_ok();ok('duplicate zone refused, nothing added',/already exists/.test(msg)&&S.locations.length===n1,msg);
 _locGen();$('#f_zone').value='Z';$('#f_aisles').value=100;$('#f_racks').value=100;$('#f_shelves').value=1;$('#f_bins').value=1;_ok();ok('too many bins refused',/at most 3000/.test(msg)&&S.locations.length===n1,msg);
 _locGen();$('#f_zone').value='Y';$('#f_aisles').value=0;_ok();ok('zero aisles refused',/whole number/.test(msg)&&S.locations.length===n1,msg);
 // stock into bins, roll-up
 const [b1,b2]=bins;mv('A',b1.id,6,'opening','T',10,'');mv('A',b2.id,4,'opening','T',10,'');
 const m=locQtyMap();const shelf=getById('locations',b1.parentId);ok('roll-up on shelf equals bins under it',locTreeQty(shelf.id,m)===locKids(shelf.id).reduce((s,x)=>s+(m[x.id]||0),0)&&locTreeQty(b1.id,m)===6,locTreeQty(shelf.id,m));
 const zone=S.locations.find(l=>l.type==='zone');ok('zone total is 10',locTreeQty(zone.id,m)===10,locTreeQty(zone.id,m));
 // cannot move stock into a container
 try{mv('A',shelf.id,1,'opening','T',1,'');ok('stock into a shelf refused',false,0)}catch(e){ok('stock into a shelf refused',/not a bin/.test(e.message),e.message)}
 // capacity enforced on transfer
 const src=S.locations.find(l=>l.type==='shop');mv('A',src.id,50,'opening','T',10,'');
 try{postTransfer('A',src.id,b1.id,5);ok('transfer over bin limit refused',false,0)}catch(e){ok('transfer over bin limit refused',/can hold only 4/.test(e.message),e.message)}
 ok('transfer within limit works',!!postTransfer('A',src.id,b1.id,4)&&r3((locQtyMap())[b1.id])===10,locQtyMap()[b1.id]);
 // suggestLoc skips full bin
 ok('put-away suggestion skips the full bin',suggestLoc('A')!==b1.id||false,suggestLoc('A'));
 // edit: owner consignment on a bin, not on container
 const vend={id:'V1',name:'Supplier',type:'vendor',u:now()};S.partners.push(vend);
 _locEdit(shelf.id);$('#f_owner').value='V1';_ok();ok('owner on a container refused',/on a bin/.test(msg)&&!shelf.owner,msg);
 _locEdit(b2.id);$('#f_owner').value='V1';$('#f_name').value='CONS-BIN';_ok();ok('consignment owner and rename saved',b2.owner==='V1'&&b2.name==='CONS-BIN',1);
 const D=invDash();ok('dashboard shows consignment and excludes it from value',D.per.A.cons===4&&D.tot.cons===4&&D.per.A.v===r2((D.per.A.q-4)*10),[D.per.A.cons,D.per.A.v,D.per.A.q]);
 // delete: with stock refused; empty one hidden
 _locDel(b1.id);ok('bin with stock cannot be removed',/stock under/.test(msg)&&!b1.del,msg);
 const e=bins[10];_locDel(e.id);ok('empty bin hidden, history kept',e.del===true&&!locOpts().some(o=>o[0]===e.id),1);
 _locDel(src.id);ok('system location cannot be removed',/system location|stock under/.test(msg),msg);
 // layout window renders
 locMgr();ok('layout window renders with counts',document.body.textContent.includes('Warehouse layout')&&document.body.textContent.includes('Empty bins'),1);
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
