import asyncio,json,re,os
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const b0=cur();const B=S.branches.find(b=>b.id===b0);B.kind='';touch(B);
 ok('existing branch defaults to Shop',!isWH(),B.kind);
 const rec=locOf('receiving'),shop=locOf('shop');
 S.products.length=0;S.moves.length=0;S.journals.length=0;
 S.products.push({id:'A',sku:'A',name:'Item A',category:'c',uom:'pcs',barcode:'',cost:10,price:15,tax:0,reorder:0,packs:[],u:now()});
 // shop: goods received go to shop floor
 const mkPO=no=>({no,vendorId:'',status:'confirmed',lines:[{p:'A',q:10,cost:10,rec:0}]});let po=mkPO('PO1');const mkPlan=o=>[{l:o.lines[0],n:10,parts:[{q:10,lot:''}]}];
 try{postReceipt(po,mkPlan(po))}catch(e){ok('receipt posts in shop',false,e.message)}
 const idx=stockIdx(b0);
 ok('shop receipt lands on SHOP FLOOR',(idx[shop.id+'|A']||0)===10&&!(idx[rec.id+'|A']),idx);
 ok('shop has nothing waiting for put-away',!Object.keys(lotStock(b0)).some(k=>k.startsWith(rec.id+'|')&&lotStock(b0)[k]>0),1);
 putawayAll();ok('put-away refused in a shop',/only happens in the warehouse/.test(msg),msg);
 invTab='stock';go('stock');render();ok('no put-away panel in a shop',document.body.innerText.includes('Inventory')&&!document.body.innerText.includes('Waiting for putaway'),[document.body.innerText.includes('Inventory'),document.body.innerText.indexOf('Waiting for putaway'),isWH()]);
 // legacy stock in receiving bay of a shop can be swept once
 mv('A',rec.id,4,'opening','T',10,'');render();
 ok('legacy stock shown with sweep button',document.body.innerText.includes('Old stock left in the Receiving Bay'),1);
 sweepToShop();const i2=stockIdx(b0);ok('sweep moves it to shop floor',(i2[shop.id+'|A']||0)===14&&!(i2[rec.id+'|A']),i2);
 // zones/bins refused in a shop
 locForm();$('#f_prefix').value='Z';$('#f_from').value=1;$('#f_to').value=1;$('#f_type').value='storage';try{_ok()}catch(e){}
 ok('adding a storage zone is refused in a shop',/belong to the warehouse/.test(msg)&&!S.locations.some(l=>l.name==='Z1'),msg);
 // warehouse: old behaviour kept
 B.kind='warehouse';touch(B);
 ok('branch set to warehouse',isWH(),1);
 po=mkPO('PO2');try{postReceipt(po,mkPlan(po))}catch(e){ok('wh receipt',false,e.message)}
 ok('warehouse receipt lands in RECEIVING BAY',(stockIdx(b0)[rec.id+'|A']||0)===10,stockIdx(b0)[rec.id+'|A']);
 render();ok('warehouse shows put-away panel',document.body.innerText.includes('Waiting for putaway'),1);
 locForm();$('#f_prefix').value='Z';$('#f_from').value=1;$('#f_to').value=2;$('#f_type').value='storage';_ok();
 ok('warehouse can add zones/bins',S.locations.some(l=>l.name==='Z1')&&S.locations.some(l=>l.name==='Z2'),1);
 // new branches
 S.branches.length;branchForm();$('#f_code').value='SHP';$('#f_name').value='Shop One';$('#f_kind').value='shop';$('#f_copy').value='y';_ok();
 const s1=S.branches.find(b=>b.code==='SHP');ok('new shop has no receiving bay or zones',s1.kind==='shop'&&!locOf('receiving',s1.id)&&!S.locations.some(l=>l.branchId===s1.id&&l.type==='storage')&&locOf('shop',s1.id),S.locations.filter(l=>l.branchId===s1.id).map(l=>l.name));
 branchForm();$('#f_code').value='WH2';$('#f_name').value='Warehouse Two';$('#f_kind').value='warehouse';$('#f_copy').value='y';_ok();
 const w2=S.branches.find(b=>b.code==='WH2');ok('new warehouse gets receiving bay and copied zones',w2.kind==='warehouse'&&locOf('receiving',w2.id)&&S.locations.some(l=>l.branchId===w2.id&&l.name==='Z1'),1);
 // transfer into a shop lands on shop floor
 ok('recLoc for shop branch is its shop floor',recLoc(s1.id).type==='shop',recLoc(s1.id).name);
 ok('ledger clean',!ledgerCheck().issues.some(i=>/Negative|differs|Unbalanced/.test(i.kind)),ledgerCheck().issues.map(i=>i.kind));
 return R.join('\n')}"""
async def main():
    async with async_playwright() as pw:
        b=await pw.chromium.launch();ctx=await b.new_context(viewport={'width':1280,'height':900});pg=await ctx.new_page()
        async def r(route):
            u=route.request.url
            await (route.continue_() if u.startswith('file:') and not u.endswith('config.js') else route.abort())
        await pg.route('**/*',r);errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('file://'+os.path.abspath('../index.html'));await pg.wait_for_timeout(1200)
        await pg.evaluate(SEED);await pg.wait_for_timeout(600)
        out=await pg.evaluate(JS);print(out);print('errors',errs);fl=out.count('FAIL ')+len(errs);print('fail=',fl)
        if os.environ.get('SHOTS'):
            d=os.environ['SHOTS']
            await pg.evaluate("()=>{S.branches.find(b=>b.id===cur()).kind='shop';go('set');render()}");await pg.wait_for_timeout(400)
            await pg.screenshot(path=d+'/bk_settings.png')
        await b.close()
        return fl
import sys
sys.exit(1 if asyncio.run(main()) else 0)
