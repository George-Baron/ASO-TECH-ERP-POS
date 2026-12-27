import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const sh=locOf('shop');S.products.length=0;S.moves.length=0;S.journals.length=0;
 S.products.push({id:'A',sku:'A',name:'NA',category:'c',uom:'pcs',barcode:'',cost:10,price:15,tax:0,reorder:0,packs:[],u:now()});
 let r=ledgerCheck();ok('clean ledger has no issues',r.issues.length===0,r.issues);
 // a receipt posts stock + a stock-only journal, then a sale uses it
 mv('A',sh.id,10,'receipt','GR-1',10,'');je('GR-1','receipt',[{acc:'1200',dr:100},{acc:'3000',cr:100}]);
 mv('A',sh.id,10,'opening','OP',10,'');
 // possible double posting detected
 mv('A',sh.id,5,'delivery','DO-9',10,'');mv('A',sh.id,5,'delivery','DO-9',10,'');
 r=ledgerCheck();ok('double posting found',r.issues.some(i=>i.kind==='Possible double posting'),r.issues.map(i=>i.kind));
 // fix the data for the next tests: remove the duplicate pair by reversal
 const rr=reverseRef('DO-9','duplicate delivery posted twice');
 ok('reversal posts opposite moves',rr.moves===2&&S.moves.filter(m=>m.type==='reversal'&&m.ref==='REV-DO-9').length===2&&r3(tot().A)===20,tot().A);
 ok('originals are still there',S.moves.filter(m=>m.ref==='DO-9'&&m.type==='delivery').length===2,1);
 try{reverseRef('DO-9','again please');ok('cannot reverse twice',false,0)}catch(e){ok('cannot reverse twice',/already been reversed/.test(e.message),e.message)}
 try{reverseRef('NOPE','x reason');ok('unknown reference refused',false,0)}catch(e){ok('unknown reference refused',/No stock movements/.test(e.message),e.message)}
 try{reverseRef('GR-1','no');ok('short reason refused',false,0)}catch(e){ok('short reason refused',/reason/.test(e.message),e.message)}
 // reverse receipt with a stock+payable journal: stock reversed, journal with non-stock accounts left alone
 const jb=S.journals.length;const out=reverseRef('GR-1','supplier delivered wrong goods');
 ok('receipt reversed; journal with payables left alone and reported',out.moves===1&&out.journals===0&&out.skipped===1&&S.journals.length===jb,out);
 // stock-only journal gets reversed
 mv('A',sh.id,3,'adjust','ADJ-1',10,'');je('ADJ-1','adj',[{acc:'1200',dr:30},{acc:'5100',cr:30}]);
 const o2=reverseRef('ADJ-1','wrong count entered');ok('stock-only journal reversed and balanced',o2.journals===1&&S.journals.filter(j=>j.ref==='REV-ADJ-1').length===1&&S.journals.every(j=>j.lines.reduce((a,l)=>a+l.dr-l.cr,0)===0),o2);
 try{reverseRef('REV-ADJ-1','undo the undo ok');ok('reversing a reversal refused',false,0)}catch(e){ok('reversing a reversal refused',/No stock movements|already/.test(e.message),e.message)}
 // cannot reverse when stock has since been used
 mv('A',sh.id,4,'receipt','GR-2',10,'');mv('A',sh.id,-t_(),'sale','S-1',10,'');
 function t_(){return tot().A}
 try{reverseRef('GR-2','received by mistake');ok('reversal that would go negative refused',false,0)}catch(e){ok('reversal that would go negative refused',/below zero/.test(e.message),e.message)}
 r=ledgerCheck();ok('ledger check still clean after reversals',!r.issues.some(i=>/Negative|differs|Unbalanced|double/i.test(i.kind)),r.issues.map(i=>i.kind));
 // drift: force the cache to lie
 stockIdx(scope())[sh.id+'|A']=999;r=ledgerCheck();ok('cache drift is reported',r.issues.some(i=>i.kind==='Balance differs from the ledger'),r.issues.map(i=>i.kind));
 // double-click guard
 let n=0;window.testAct=function(a){n++;mv('A',sh.id,1,'adjust','G'+a,1,'')};onceGuard(['testAct']);testAct(1);testAct(1);testAct(2);ok('identical posting call within 2s ignored, different one runs',n===2,n);let m2=0;window.noPost=function(){m2++};onceGuard(['noPost']);noPost();noPost();ok('call that posted nothing can be repeated',m2===2,m2);
 let thrown=0;window.badAct=function(){thrown++;throw new Error('x')};onceGuard(['badAct']);try{badAct()}catch(e){}try{badAct()}catch(e){}ok('failed action can be retried',thrown===2,thrown);
 // permission
 invTab='dash';go('stock');render();ok('dashboard shows ledger check and forecast',document.body.textContent.includes('Ledger check')&&document.body.textContent.includes('Forecast'),1);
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
