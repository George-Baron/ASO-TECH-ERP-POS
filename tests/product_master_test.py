import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='',conf=true;window.alert=m=>{msg=m};window.confirm=()=>conf;
 ok('valid EAN-13',gtinOk('4006381333931'),1);ok('bad EAN-13',!gtinOk('4006381333932'),1);ok('valid UPC-A',gtinOk('036000291452'),1);ok('bad UPC-A',!gtinOk('036000291453'),1);
 ok('valid EAN-8',gtinOk('96385074'),1);ok('bad EAN-8',!gtinOk('96385075'),1);ok('own codes pass',gtinOk('ABC-12')&&gtinOk('12345'),1);
 ok('UPC-E accepted',gtinOk('01234565'),1);
 S.products.length=0;S.moves.length=0;
 const mk=(id,o)=>S.products.push(Object.assign({id,sku:id,name:'N'+id,category:'c',uom:'pcs',barcode:'',cost:10,price:15,tax:0,reorder:0,packs:[],u:now()},o||{}));
 mk('A',{barcode:'4006381333931',barcodes:[{code:'CARTON-A',n:12}],packs:[{n:6,mk:'',price:80,name:'Pack',barcode:'PACK-A'}]});mk('B',{barcode:'B-1'});
 ok('parse extra codes',JSON.stringify(parseBc('X1, X2:12\nX3:6'))===JSON.stringify([{code:'X1',n:1},{code:'X2',n:12},{code:'X3',n:6}]),1);
 try{parseBc('X:0');ok('zero units refused',false,0)}catch(e){ok('zero units refused',true,e.message)}try{parseBc('X:1.5');ok('fraction refused',false,0)}catch(e){ok('fraction refused',true,1)}
 ok('main code finds product, 1 unit',bcFind('4006381333931').p.id==='A'&&bcFind('4006381333931').n===1,1);
 ok('extra code finds product with 12 units',bcFind('carton-a').p.id==='A'&&bcFind('CARTON-A').n===12,1);
 ok('pack code finds product with pack size',bcFind('PACK-A').n===6,1);ok('sku works',bcFind('B').p.id==='B',1);ok('unknown',bcFind('nope')===null,1);
 let r=bcCheckProduct('B',['CARTON-A']);ok('duplicate on another product refused',/already belongs/.test(r.err),r.err);
 r=bcCheckProduct('A',['CARTON-A','carton-a']);ok('same code twice on one product refused',/twice/.test(r.err),r.err);
 r=bcCheckProduct('B',['4006381333932']);ok('bad check digit warns not blocks',!r.err&&r.warn.length===1,r);
 // scanning via POS
 S.products.find(p=>p.id==='A').packs=[];cart=[];scanQ('carton-a');ok('scan carton adds 12 units to cart',cart.length===1&&cart[0].p==='A'&&(cart[0].n===12)&&cartUnits(cart[0])===12,cart);
 cart=[];scanQ('b-1');ok('scan single code adds the product',cart.length===1&&cart[0].p==='B',cart);
 // product form saves everything
 prodForm('B');$('#f_xbc').value='B-X:24, B-Y';$('#f_brand').value='Acme';$('#f_maker').value='Acme Ltd';$('#f_ptype').value='finished';$('#f_descr').value='Nice';$('#f_img').value='https://x.test/a.png';_ok();
 const B=S.products.find(p=>p.id==='B');ok('form saved extra codes, brand, type, image',B.barcodes.length===2&&B.barcodes[0].n===24&&B.brand==='Acme'&&B.ptype==='finished'&&B.img==='https://x.test/a.png',B);
 ok('new code works immediately',bcFind('b-x').n===24,1);
 prodForm('B');$('#f_xbc').value='CARTON-A';_ok();ok('form refuses code from another product',/already belongs/.test(msg)&&B.barcodes.length===2,msg);
 prodForm('B');$('#f_img').value='javascript:1';_ok();ok('bad image link refused',/http/.test(msg),msg);
 conf=false;prodForm('B');$('#f_barcode').value='4006381333932';_ok();ok('declined bad check digit leaves product unchanged',B.barcode==='B-1',B.barcode);conf=true;
 prodForm('B');$('#f_barcode').value='4006381333932';_ok();ok('accepted bad check digit saves',B.barcode==='4006381333932',1);
 // audit lists duplicates made by import
 S.products.push({id:'C',sku:'C',name:'NC',barcode:'CARTON-A',uom:'pcs',cost:1,price:1,packs:[],u:now()});bcVer++;ok('import duplicate is detected',bcIdx().dups.has('carton-a'),1);
 _bcAudit();ok('audit shows duplicate and wrong digit',document.body.textContent.includes('Duplicate')&&document.body.textContent.includes('Wrong check digit'),1);
 // pack barcode saved via price form keeps name; bulk price keeps name
 mk('P',{packs:[{n:12,mk:30,price:150,name:'Carton',barcode:'PCARTON'}]});const pp=S.products.find(p=>p.id==='P');priceForm('P');ok('price form shows name and barcode',document.body.innerHTML.includes('PCARTON')&&document.body.innerHTML.includes('Carton'),1);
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
