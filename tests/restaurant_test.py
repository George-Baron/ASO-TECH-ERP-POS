import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 for(const c of ['rtables','torders','ktickets']){S[c]=S[c]||[];S[c].length=0}
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.sales.length=0;S.settings.posSess=false;const sh=locOf('shop');
 S.products.push({id:'F1',sku:'F1',name:'Jollof rice',category:'Food',uom:'pcs',barcode:'',cost:300,price:1500,tax:0,reorder:0,packs:[],vendor:'',u:now()},{id:'D1',sku:'D1',name:'Zobo',category:'Drinks',uom:'pcs',barcode:'',cost:100,price:500,tax:0,reorder:0,packs:[],vendor:'',u:now()});
 mv('F1',sh.id,50,'opening','T',300,'');mv('D1',sh.id,50,'opening','T',100,'');
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 ok('cashier has restaurant page',(asRole('cashier','c1'),can('v:rest')),1);asRole('admin','adm');
 rtNew();$('#f_name').value='T1';$('#f_seats').value=4;_ok();rtNew();$('#f_name').value='t1';msg='';_ok();ok('duplicate table name refused',/already a table/.test(msg),msg);closeM();
 rtNew();$('#f_name').value='T2';$('#f_seats').value=0;msg='';_ok();ok('0 seats refused',/at least 1/.test(msg),msg);closeM();
 const T1=S.rtables[0];ok('table created',S.rtables.length===1,1);
 // waiter is a cashier
 asRole('cashier','w1');U.name='Waiter Ngozi';
 roShow(T1.id);roAdd('F1');roAdd('F1');roAdd('D1');let o=roOpen(T1.id);
 ok('order has 2 rice + 1 zobo, total 3500',o&&o.lines.length===2&&roTotal(o)===3500&&o.status==='open',roTotal(o));
 roNote(0,'extra pepper');ok('note saved',o.lines[0].note==='extra pepper',1);
 roSend();ok('kitchen ticket created with the note',S.ktickets.length===1&&S.ktickets[0].items.some(i=>i.name==='Jollof rice'&&i.q===2&&i.note==='extra pepper'),S.ktickets[0]);
 roSend();ok('sending again with nothing new is refused',S.ktickets.length===1&&/already with the kitchen/.test(msg),msg);
 roAdd('D1');roSend();ok('only the new item goes in the second ticket',S.ktickets.length===2&&S.ktickets[1].items.length===1&&S.ktickets[1].items[0].q===1,S.ktickets[1].items);
 const sentIdx=o.lines.findIndex(l=>l.p==='D1');roQty(sentIdx,-1);ok('cashier cannot cut sent items',o.lines[sentIdx].q===1&&/supervisor/.test(msg),msg);
 // kitchen flow
 restTab='kitchen';ktSet(S.ktickets[0].id,'cooking');ktSet(S.ktickets[0].id,'ready');ok('kitchen moves new to ready',S.ktickets[0].status==='ready'&&S.ktickets[0].tReady,1);
 go('rest');render();ok('kitchen screen shows the ticket',document.body.textContent.includes('Jollof rice')||document.body.textContent.includes('Zobo'),1);
 // pay with tip
 const total=roTotal(o);roPay();$('#f_tip').value=500;$('#f_tm').value='1000';_ok();await new Promise(r=>setTimeout(r,60));
 ok('payment screen opened with the table lines combined by item',cart.length===2&&cart.find(l=>l.p==='F1').q===2&&cart.find(l=>l.p==='D1').q===2,cart);
 const due=calc().total;$('#pt').value=due;_addPay();finishPOS();
 o=getById('torders',o.id);ok('order marked paid and linked to the sale',o.status==='paid'&&o.saleNo===S.sales.at(-1).no&&o.tip===500,[o.status,o.saleNo]);
 ok('tip held as liability 2400, not revenue',S.journals.some(j=>j.lines.some(l=>l.acc==='2400'&&l.cr===500))&&Math.abs(bal()['2400'])===500,bal()['2400']);
 ok('unserved kitchen tickets closed',S.ktickets.every(k=>k.status==='served'),1);
 ok('table free again',!roOpen(T1.id),1);
 ok('stock reduced by the sale',repOwn()['F1']===48,repOwn()['F1']);
 // a normal sale after: restPay must not leak
 cart=[{p:'D1',q:1,d:0}];payPOS();$('#pt').value=500;_addPay();finishPOS();ok('plain sale after is not tied to any table',S.torders.filter(x=>x.status==='paid').length===1,1);
 // void
 roShow(T1.id);roAdd('D1');roVoid();ok('unsent order can be cancelled by the waiter',getById('torders',roOpen(T1.id)&&roOpen(T1.id).id)===undefined&&S.torders.some(x=>x.status==='void'),1);
 // tips payout
 asRole('cashier','w1');tipOut('w1');ok('cashier cannot pay tips',/supervisor or manager/.test(msg)&&Math.abs(bal()['2400'])===500,msg);
 asRole('manager','m1');tipOut('w1');ok('manager pays out: 2400 cleared, order flagged',bal()['2400']===0&&o.tipPaid===true,bal()['2400']);tipOut('w1');ok('nothing left to pay',/No tips/.test(msg),msg);
 restTab='tips';render();ok('tips tab renders',document.body.textContent.includes('Tips received'),1);
 ok('books balance',S.journals.every(j=>r2(j.lines.reduce((t,l)=>t+l.dr-l.cr,0))===0),1);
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
