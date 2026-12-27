import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.lots.length=0;S.dmgs.length=0;S.prules.length=0;S.sales.length=0;
 const sh=locOf('shop');const mkp=(id,c)=>S.products.push({id,sku:id,name:'N'+id,category:'c',uom:'pcs',barcode:'',cost:c||10,price:100,tax:0,reorder:0,packs:[],u:now()});
 mkp('A');mkp('B');
 const lot=(p,no,days,q)=>{S.lots.push({id:nid('LT'),p,no,exp:addDays(today(),days),recv:today(),u:now()});mv(p,sh.id,q,'receipt','R-'+no,10,no)};
 lot('A','A-OLD',-3,5);lot('A','A-5',5,4);lot('A','A-25',25,6);lot('A','A-70',70,3);lot('A','A-400',400,9);lot('B','B-50',50,2);
 const XR=expRows();const by=l=>XR.find(r=>r.lot===l);
 ok('bands: -3 expired, 5 <=7, 25 <=30, 70 <=90, 400 ok',by('A-OLD').band==='expired'&&by('A-5').band==='<=7'&&by('A-25').band==='<=30'&&by('A-70').band==='<=90'&&by('A-400').band==='ok'&&by('B-50').band==='<=60',XR.map(r=>[r.lot,r.band]));
 S.settings.expBands='100,20';ok('custom limits change the bands',expBandOf(25)==='<=100'&&expBandOf(10)==='<=20'&&expBandOf(150)==='ok',1);
 expSet();$('#f_b').value='10,x';_ok();ok('bad limits refused',/whole numbers/.test(msg),msg);S.settings.expBands='180,90,60,30,7';
 invTab='exp';go('stock');render();ok('expiry tab renders with cards',document.body.textContent.includes('Expired')&&document.body.textContent.includes('Within 7 days'),1);
 expWriteOff('A','A-OLD',sh.id,5);const d=S.dmgs[0];ok('expired lot moved to quarantine for approval',d&&d.status==='pending'&&d.why==='Expired'&&d.q===5,d&&d.status);
 expWriteOff('A','A-OLD',sh.id,5);ok('no second report on same lot',S.dmgs.length===1,S.dmgs.length);
 expMarkdown('A');$('#f_pct').value=25;_ok();const pr=S.prules.at(-1);ok('markdown creates a price rule for the product',pr&&pr.scope==='prod'&&pr.key==='A'&&pr.val===25&&plPrice(prod('A'),1,'').price===75,pr);
 // recall
 S.sales.push({id:'S1',no:'POS-1',branchId:cur(),date:today(),t:now(),custId:'',lines:[{p:'A',q:2,lots:[{lot:'A-25',q:2}]}],total:200,u:now()});
 recallNew();$('#f_p').value='A';$('#f_lots').value='A-25, NOPE';$('#f_why').value='contamination';_ok();ok('unknown lot refused',/does not exist/.test(msg)&&!S.recalls.length,msg);
 $('#f_lots').value='';recallNew();$('#f_p').value='A';$('#f_lots').value='A-25,A-70';$('#f_sev').value='I';$('#f_why').value='contamination';_ok();const rc=S.recalls[0];
 ok('recall opened',rc&&rc.status==='open'&&rc.lots.length===2,rc);
 ok('trace finds the sale of the lot',recallTrace(rc).length===1&&recallTrace(rc)[0].doc==='POS-1'&&recallTrace(rc)[0].q===2,recallTrace(rc));
 ok('recalled lot flagged in expiry list',expRows().find(r=>r.lot==='A-25').rc&&!expRows().find(r=>r.lot==='A-5').rc,1);
 recallClose(rc.id);ok('cannot close while stock is on shelves',/still on the shelves/.test(msg)&&rc.status==='open',msg);
 recallHold(rc.id);const q=recallStock(rc);ok('hold moves 9 recalled units to quarantine, none left on shelf',q.every(r=>r.quar)&&r3(q.reduce((a,r)=>a+r.q,0))===9&&rc.br[cur()].held.length===2,q);
 let sf=0;{const m=lotStock();for(const k in m){const[l,p,lt]=k.split('|');if(l===sh.id&&['A-25','A-70'].includes(lt))sf+=m[k]}}ok('shop floor has none of the recalled lots',sf===0,sf);
 recallClose(rc.id);ok('cannot close while held units not disposed',/still in quarantine/.test(msg),msg);
 recallDispose(rc.id,'writeoff');ok('write-off posts Dr5100 90 / Cr1200',S.journals.some(j=>j.lines.some(l=>l.acc==='5100'&&l.dr===90))&&S.journals.every(j=>r2(j.lines.reduce((a,l)=>a+l.dr-l.cr,0))===0),1);
 recallClose(rc.id);ok('recall closes once everything is cleared',rc.status==='closed',[rc.status,msg]);
 expView='recalls';render();ok('recalls panel renders',document.body.textContent.includes('Start a recall'),1);
 const L=ledgerCheck();ok('ledger check clean',!L.issues.some(i=>/Negative|differs|Unbalanced/.test(i.kind)),L.issues.map(i=>i.kind));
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
