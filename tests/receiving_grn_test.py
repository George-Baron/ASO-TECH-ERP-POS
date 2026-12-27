import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.po.length=0;S.grns.length=0;
 const mkp=(id,o)=>S.products.push(Object.assign({id,sku:id,name:'N'+id,category:'c',uom:'pcs',barcode:'',cost:10,price:15,tax:0,reorder:0,packs:[],u:now()},o||{}));mkp('A');mkp('B');
 S.partners.push({id:'VX9',name:'Supplier One',type:'vendor',u:now()});
 const mkpo=(no)=>{const o={id:'PO'+no,no,branchId:cur(),vendorId:'VX9',date:today(),status:'confirmed',lines:[{p:'A',q:100,c:10,rec:0},{p:'B',q:50,c:20,rec:0}],u:now()};S.po.push(o);return o};
 const rec=locOf('receiving');const stock=p=>r3(S.moves.filter(m=>m.p===p&&m.loc===rec.id).reduce((s,m)=>s+m.q,0));
 const o=mkpo('P1');
 recvForm(o.id);ok('form shows delivery note, reject and reason',!!$('#gr_dn')&&!!$('#rj0')&&!!$('#rw0'),1);
 // over-delivery refused at 0%
 $('#gr_dn').value='DN-77';document.querySelectorAll('#rl input.rq')[0].value=110;_okRecv();ok('over-delivery refused at 0% tolerance',/at most 100/.test(msg)&&stock('A')===0&&S.grns.length===0,msg);
 // partial receipt with rejects needs a reason
 document.querySelectorAll('#rl input.rq')[0].value=60;$('#rj0').value=5;_okRecv();ok('reject without reason refused',/reason/.test(msg)&&stock('A')===0,msg);
 $('#rw0').value='damaged';document.querySelectorAll('#rl input.rq')[1].value=0;_okRecv();
 ok('accepted 60 in stock, rejected 5 NOT in stock',stock('A')===60,stock('A'));
 const g=S.grns[0];ok('GRN created with delivery note and lines',S.grns.length===1&&g.dn==='DN-77'&&g.lines[0].acc===60&&g.lines[0].rej===5&&g.lines[0].why==='damaged'&&/^GRN-/.test(g.no),g);
 ok('order is partial, outstanding unchanged by rejects',o.status==='partial'&&o.lines[0].rec===60&&o.lines[1].rec===0,[o.status,o.lines[0].rec]);
 ok('journal only for accepted goods (60 x 10)',S.journals.some(j=>j.ref==='Receipt '+o.no&&j.lines.some(l=>l.acc==='1200'&&l.dr===600)),S.journals.map(j=>j.lines));
 // nothing entered refused
 closeM();recvForm(o.id);document.querySelectorAll('#rl input.rq').forEach(x=>x.value=0);_okRecv();ok('empty receipt refused',/Enter a received or rejected/.test(msg)&&S.grns.length===1,msg);closeM();
 // delivery note required setting
 S.settings.dnRequired=true;recvForm(o.id);_okRecv();ok('delivery note required when switched on',/delivery note/i.test(msg)&&S.grns.length===1,msg);closeM();S.settings.dnRequired=false;
 // all rejected: no stock, GRN still written
 recvForm(o.id);$('#gr_dn').value='DN-78';document.querySelectorAll('#rl input.rq')[0].value=0;document.querySelectorAll('#rl input.rq')[1].value=0;$('#rj1').value=7;$('#rw1').value='wrong';_okRecv();
 ok('fully rejected delivery writes a GRN and adds no stock',S.grns.length===2&&stock('B')===0&&S.grns[1].lines[0].rej===7,[S.grns.length,stock('B')]);
 // tolerance 10%
 S.settings.overRecvPct=10;recvForm(o.id);$('#gr_dn').value='DN-79';document.querySelectorAll('#rl input.rq')[0].value=45;document.querySelectorAll('#rl input.rq')[1].value=0;_okRecv();
 ok('over by tolerance accepted (60+45 = 105 of 100, limit 110)',o.lines[0].rec===105&&stock('A')===105,o.lines[0].rec);
 recvForm(o.id);document.querySelectorAll('#rl input.rq')[0].value=6;_okRecv();ok('beyond tolerance refused',/at most 5/.test(msg),msg);closeM();S.settings.overRecvPct=0;
 // close short
 const o2=mkpo('P2');recvForm(o2.id);$('#gr_dn').value='DN-80';document.querySelectorAll('#rl input.rq')[0].value=40;document.querySelectorAll('#rl input.rq')[1].value=50;_okRecv();
 ok('second order partial',o2.status==='partial',o2.status);_closeShort(o2.id);ok('close short finishes the order and records the shortage',o2.status==='received'&&o2.lines[0].short===60&&o2.shortClosed===true,[o2.status,o2.lines[0].short]);
 const o3=mkpo('P3');_closeShort(o3.id);ok('close short with nothing received refused',/Nothing has been received/.test(msg)&&o3.status==='confirmed',msg);
 // report
 grnReport();const t=document.body.textContent;ok('report shows supplier, fill and reject rates',t.includes('Supplier One')&&t.includes('Fill rate')&&t.includes('GRN-'),[t.includes('Supplier One'),t.includes('Fill rate'),t.includes('GRN-'),t.slice(0,200)]);
 grnView(S.grns[0].id);ok('GRN view shows delivery note',document.body.textContent.includes('DN-77'),1);closeM();
 const L=ledgerCheck();ok('ledger check clean after receiving',!L.issues.some(i=>/Negative|differs|Unbalanced/.test(i.kind)),L.issues.map(i=>i.kind));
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
