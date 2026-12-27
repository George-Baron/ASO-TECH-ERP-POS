import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const sh=locOf('shop');const mk=(i,c,sub)=>S.products.push({id:'IP'+i,sku:'S'+i,name:'Item'+i,category:c,sub:sub||'',uom:'pcs',barcode:'BC'+i,cost:50,price:100,tax:7.5,reorder:5,packs:[],u:now()});
 const base=prodList().length;for(let i=0;i<10;i++)mk(i,i<5?'Food':'Drink',i<3?'Rice':'');
 S.moves.push({id:'IM1',t:now(),date:today(),branchId:cur(),p:'IP0',loc:sh.id,q:5,type:'opening',ref:'T',cost:50,lot:'',by:''});
 S.po.push({id:'IPO',no:'PO1',branchId:cur(),lines:[{p:'IP1',q:1,c:1}],status:'draft',date:today(),u:now()});
 ok('categories derived',catNames().includes('Drink')&&catNames().includes('Food')&&JSON.stringify(subNames('Food'))===JSON.stringify(['Rice']),[catNames(),subNames('Food')]);
 S.cats.push({id:'CT1',name:'Snacks',parent:'',u:now()});S.cats.push({id:'CT2',name:'Chips',parent:'Snacks',u:now()});
 ok('empty category and sub exist',catNames().includes('Snacks')&&subNames('Snacks').includes('Chips'),1);
 try{checkCatSub('Drink','Rice');ok('sub of another category refused',false,0)}catch(e){ok('sub of another category refused',true,e.message)}
 usedProdIds().has('IP0')&&ok('used product found via moves',true,1);ok('used via PO line',usedProdIds().has('IP1'),1);ok('unused product not marked',!usedProdIds().has('IP9'),1);
 // select 3 and archive
 prodView='active';prodSel=new Set(['IP5','IP6','IP7']);_bArch(true);
 ok('archived hidden from active list',!prodList().some(p=>p.id==='IP5')&&prodList().length===base+7,[prodList().length,base]);
 prodView='arch';ok('archived list shows them',prodList().length===3,prodList().length);
 ok('archived excluded from POS tiles',!prodOpts().some(o=>o[0]==='IP5'),1);
 prodSel=new Set(['IP5']);_bArch(false);prodView='active';ok('restore works',prodList().some(p=>p.id==='IP5'),1);
 // scan archived refuses
 const h=S.products.find(p=>p.id==='IP6');cart=[];scanQ('bc6');ok('scan of archived product refused',cart.length===0&&/archived/.test(msg),msg);
 // delete: mixed selection
 prodSel=new Set(['IP0','IP1','IP8','IP9']);_bDel();
 ok('products with transactions kept',!S.products.find(p=>p.id==='IP0').del&&!S.products.find(p=>p.id==='IP1').del,1);
 ok('unused products deleted',S.products.find(p=>p.id==='IP8').del&&S.products.find(p=>p.id==='IP9').del,1);
 ok('deleted vanish from every view',!prodList().some(p=>p.id==='IP8')&&(prodView='all',!prodList().some(p=>p.id==='IP9')),1);prodView='active';
 ok('sku freed for reuse',!S.products.some(p=>!p.del&&p.sku==='S8'),1);
 // mass edit via form
 prodSel=new Set(['IP2','IP3','IP4']);_bEdit();
 $('#f_cat').value='Drink';$('#f_sub').value='';$('#f_pp').value='10';$('#f_tax').value='5';$('#f_ro').value='9';_ok();
 const a=S.products.filter(p=>['IP2','IP3','IP4'].includes(p.id));
 ok('mass edit applied',a.every(p=>p.category==='Drink'&&p.price===110&&p.tax===5&&p.reorder===9&&p.sub===''),a.map(p=>[p.category,p.sub,p.price,p.tax,p.reorder]));
 ok('other products untouched',S.products.find(p=>p.id==='IP0').price===100&&S.products.find(p=>p.id==='IP0').tax===7.5,1);
 prodSel=new Set(['IP2']);_bEdit();$('#f_cat').value='Drink';$('#f_sub').value='Rice';$('#f_pp').value='5';$('#f_ps').value='50';_ok();
 ok('both price change and price refused, nothing changed',S.products.find(p=>p.id==='IP2').price===110&&/either/.test(msg),msg);
 prodSel=new Set(['IP2']);_bEdit();$('#f_sub').value='Rice';_ok();ok('sub from wrong category refused',/does not belong/.test(msg)&&S.products.find(p=>p.id==='IP2').sub==='',msg);
 // rename category updates products
 window.openForm0=openForm;_catRen('Drink','');$('#f_name').value='Beverages';_ok();
 ok('rename category moves products',S.products.filter(p=>p.category==='Beverages').length>=3&&!catNames().includes('Drink'),catNames());
 // delete category rules
 _catDel('Beverages','');ok('non-empty category cannot be deleted',/first/.test(msg)&&catNames().includes('Beverages'),msg);
 _catDel('Snacks','Chips');ok('empty sub deleted',!subNames('Snacks').includes('Chips'),1);_catDel('Snacks','');ok('empty category deleted',!catNames().includes('Snacks'),1);
 // select all matching
 q='Item';prodSel=new Set();_pselAll();ok('select all matching',prodSel.size===prodList().length&&prodSel.size>5,prodSel.size);q='';
 // page renders with selection toolbar
 go('prods');render();const t=document.body.textContent;ok('page shows selection bar and category manager button',t.includes('selected')&&t.includes('Categories'),1);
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
        for x in await pg.evaluate(JS):print(x[:200])
        print('errors',errs)
asyncio.run(main())
