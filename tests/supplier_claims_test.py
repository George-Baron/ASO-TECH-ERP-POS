import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.po.length=0;S.returns.length=0;
 const sh=locOf('shop');S.products.push({id:'A',sku:'A',name:'NA',category:'c',uom:'pcs',barcode:'',cost:10,price:30,tax:0,reorder:0,packs:[],u:now()});
 mv('A',sh.id,20,'receipt','PO-1',10,'');je('Receipt PO-1','r',[{acc:'1200',dr:200},{acc:'2110',cr:200}]);
 const o={id:'PO1',no:'PO-1',branchId:cur(),vendorId:'V9',date:today(),t:now(),status:'received',lines:[{p:'A',q:20,rec:20,billed:0,c:10}],u:now()};S.po.push(o);
 const r=postVendRet(o,[{i:0,k:5}],sh.id,'credit','Defective');
 ok('return posted, claim defaults to expected credit',r.kind==='vend'&&claimOf(r).status==='open'&&claimOf(r).type==='credit'&&r.total===50,r.total);
 go('ret');rtab='claim';render();ok('claims tab lists it with credit expected',document.body.textContent.includes('Credit note expected')&&document.body.textContent.includes('Open claims'),1);
 claimCn(r.id);$('#f_no').value='SCN-77';$('#f_amt').value='45';_ok();
 ok('credit note recorded, differs by 5 shown, no posting',r.claim.cn==='SCN-77'&&r.claim.status==='settled'&&r.claim.cnAmt===45,r.claim);
 render();ok('difference flagged on page',document.body.textContent.includes('differs by'),1);
 const r2_=postVendRet(o,[{i:0,k:3}],sh.id,'credit','Wrong item');
 claimCn(r2_.id);$('#f_no').value='scn-77';$('#f_amt').value='30';_ok();ok('same credit note number refused for same supplier',/already recorded/.test(msg)&&!r2_.claim,msg);
 claimRepl(r2_.id);ok('switched to replacement, 3 owed',r2_.claim.type==='replace'&&r2_.claim.repl[0].q===3,r2_.claim.repl);
 claimGot(r2_.id);document.querySelector('#cg input').value=2;$('#cg_ref').value='PO-5';_cgOk(r2_.id);ok('partial replacement keeps claim open',r2_.claim.repl[0].got===2&&r2_.claim.status==='open',r2_.claim);
 claimGot(r2_.id);document.querySelector('#cg input').value=2;_cgOk(r2_.id);ok('more than owed refused',/more than the supplier owes/.test(msg)&&r2_.claim.repl[0].got===2,msg);
 claimGot(r2_.id);document.querySelector('#cg input').value=1;_cgOk(r2_.id);ok('fully replaced -> settled',r2_.claim.status==='settled',r2_.claim.status);
 const r3_=postVendRet(o,[{i:0,k:2}],sh.id,'credit','Other');claimDispute(r3_.id);$('#f_why').value='says goods fine';_ok();ok('dispute recorded with history',r3_.claim.status==='disputed'&&r3_.claim.hist.length===1,r3_.claim);
 claimClose(r3_.id);$('#f_why').value='carry the loss';_ok();ok('closed with reason',r3_.claim.status==='closed',r3_.claim.status);
 r3_.date=addDays(today(),-30);const r4=postVendRet(o,[{i:0,k:1}],sh.id,'credit','Other');r4.date=addDays(today(),-30);render();ok('old open claim shows age',document.body.textContent.includes('30 days'),1);
 ok('books still balance',S.journals.every(j=>r2(j.lines.reduce((a,l)=>a+l.dr-l.cr,0))===0),1);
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
