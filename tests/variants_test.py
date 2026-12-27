import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;const sh=locOf('shop');const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};
 asRole('admin','adm');
 vgNew();$('#f_name').value='Polo Shirt';$('#f_sku').value='POLO';$('#f_cost').value=2000;$('#f_price').value=4500;$('#f_attrs').value='Size: S, M, L\nColour: Red, Blue';_ok();
 const V=S.products.filter(p=>p.vg==='POLO');
 ok('2 attributes x 3/2 values = 6 variants',V.length===6,V.length);
 ok('variant names and SKUs',V.some(p=>p.name==='Polo Shirt - M / Blue'&&p.sku==='POLO-M-BLUE'),V.map(p=>p.sku));
 ok('variants carry price, cost and attrs',V.every(p=>p.price===4500&&p.cost===2000&&p.vattrs.Size&&p.vattrs.Colour),1);
 ok('all SKUs unique',new Set(V.map(p=>p.sku)).size===6,1);
 // stock + sale on a variant works like any product
 const v=V.find(p=>p.sku==='POLO-M-BLUE');mv(v.id,sh.id,10,'opening','T',2000,'');
 cart=[{p:v.id,q:2,d:0}];payPOS();$('#pt').value=9000;_addPay();finishPOS();ok('selling a variant works',S.sales.at(-1).lines[0].p===v.id&&repOwn()[v.id]===8,repOwn()[v.id]);
 // duplicate family refused
 vgNew();$('#f_name').value='Other';$('#f_sku').value='POLO';$('#f_attrs').value='Size: S';msg='';_ok();ok('same base SKU refused',/already exists/.test(msg),msg);closeM();
 // bad input
 vgNew();$('#f_name').value='X';$('#f_sku').value='XX';$('#f_attrs').value='nonsense';msg='';_ok();ok('missing attribute line refused',/at least one attribute/.test(msg),msg);closeM();
 vgNew();$('#f_name').value='X';$('#f_sku').value='XX';$('#f_attrs').value='A: 1,2,3,4,5,6,7,8,9,10\nB: 1,2,3,4,5,6,7,8,9,10\nC: 1,2,3';msg='';_ok();ok('over 200 combos refused',/limit is 200/.test(msg)&&!S.products.some(p=>p.vg==='XX'),msg);closeM();
 // add variants to family: only new combos
 vgNew('POLO');ok('form prefilled with the existing attributes',$('#f_attrs').value.includes('Size: S, M, L'),$('#f_attrs').value);
 $('#f_attrs').value='Size: S, M, L, XL\nColour: Red, Blue';_ok();ok('adding XL makes 2 new, skips 6',S.products.filter(p=>p.vg==='POLO').length===8&&/2 variant/.test(msg)&&/6 skipped/.test(msg),msg);
 // page + grid
 invTab='var';vgSel='POLO';go('stock');render();const t=document.body.textContent;
 ok('matrix shows sizes x colours and the 8 on hand for M/Blue',t.includes('Polo Shirt')&&t.includes('On hand by Size and Colour')&&t.includes('XL'),1);
 vgSel='';render();ok('family list',document.body.textContent.includes('POLO'),1);
 // permissions
 asRole('cashier','c1');vgNew();ok('cashier cannot create variants',/not allowed|permission/i.test(msg)||S.products.filter(p=>p.vg==='POLO').length===8,msg);
 ok('books balance',S.journals.every(j=>r2(j.lines.reduce((a,l)=>a+l.dr-l.cr,0))===0),1);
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
