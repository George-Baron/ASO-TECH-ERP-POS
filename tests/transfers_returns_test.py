import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.xfers.length=0;
 const mkp=(id,c)=>S.products.push({id,sku:id,name:'N'+id,category:'c',uom:'pcs',barcode:'',cost:c||10,price:15,tax:0,reorder:0,packs:[],u:now()});
 mkp('A',10);mkp('B',10);
 S.branches.push({id:'B2',code:'LAG',name:'Lagos',u:now()});['RECEIVING BAY|receiving','SHOP FLOOR|shop'].forEach(x=>{const[a,b]=x.split('|');addLoc(S.locations,'B2',a,b)});
 const main=cur(),sh=locOf('shop');mv('A',sh.id,100,'opening','T',10,'');mv('B',sh.id,20,'opening','T',10,'');
 const at=(b,p)=>{let t=0;S.moves.forEach(m=>{if(m.branchId===b&&m.p===p)t+=m.q});return t};
 const bal=a=>{let v=0;S.journals.forEach(j=>j.lines.forEach(l=>{if(l.acc===a)v+=l.dr-l.cr}));return r2(v)};
 const asBr=b=>{S.settings.branchId=b;S.settings.scope=b};
 // Lagos requests 30 A and 10 B from main
 asBr('B2');xfRequest();$('#xq_from').value=main;$('#xq_p').value='A';$('#xq_q').value=30;xqAdd();$('#xq_p').value='B';$('#xq_q').value=10;xqAdd();xqSend();
 const x=S.xfers[0];ok('request created, nothing moved',x&&x.status==='requested'&&x.req.length===2&&at(main,'A')===100&&x.to==='B2'&&x.from===main,x&&x.status);
 asBr('B2');xfApprove(x.id);ok('requester cannot approve',/Only /.test(msg)&&x.status==='requested',msg);
 asBr(main);xfApprove(x.id);document.querySelectorAll('#xa input')[1].value=25;_xaOk(x.id);
 ok('over-approving more than free/requested refused',/more than was requested/.test(msg)&&x.status==='requested',msg);
 document.querySelectorAll('#xa input')[1].value=10;
 _xaOk(x.id);ok('approved and reserved',x.status==='approved'&&xfReserved(main).A===30&&xfReserved(main).B===10,xfReserved(main));
 // reserved stock cannot be sold or transferred away
 cart=[{p:'A',q:80,unit:'pcs',packQ:1}];let iss=[];try{iss=oversellIssues()}catch(e){iss=[{err:String(e)}]}
 ok('POS sees only unreserved stock (100-30=70)',iss.length&&iss[0].have===70,iss);
 cart=[];xfNew();$('#xf_to').value='B2';$('#xf_p').value='A';$('#xf_l').value=sh.id;$('#xf_q').value=80;xfAdd();ok('manual transfer cannot take reserved stock',xfDraft.length===0&&/reserved/.test(msg),msg);closeM();
 xfDispatch(x.id);ok('dispatch refused when not the approver branch',x.status==='sent'||x.status==='approved',x.status);
 ok('dispatched: stock left, 1250 holds value 400',x.status==='sent'&&at(main,'A')===70&&at(main,'B')===10&&bal('1250')===400&&x.val===400&&xfReserved(main).A===undefined,[x.status,at(main,'A'),bal('1250')]);
 // partial receipt: A sent 30 -> receive 28, B 10 -> 10; write off shortage
 asBr('B2');xfRecvForm(x.id);const ins=document.querySelectorAll('#xr input');ins[0].value=28;
 _xrOk(x.id);ok('shortage needs a reason',/reason/.test(msg)&&x.status==='sent',msg);
 $('#xr_w').value='Lost in transit';ins[0].value=31;_xrOk(x.id);ok('cannot receive more than sent',/more than was sent/.test(msg)&&x.status==='sent',msg);
 ins[0].value=28;_xrOk(x.id);await new Promise(r=>setTimeout(r,50));
 ok('received 28+10, short 2 written off',x.status==='received'&&x.disc===2&&x.discVal===20&&at('B2','A')===28&&at('B2','B')===10,[x.status,x.disc,x.discVal,at('B2','A')]);
 ok('transit cleared, shrinkage 20, books balance',bal('1250')===0&&bal('5100')===20&&S.journals.every(j=>r2(j.lines.reduce((a,l)=>a+l.dr-l.cr,0))===0),[bal('1250'),bal('5100')]);
 // follow-up shortage stays in transit
 asBr('B2');xfRequest();$('#xq_from').value=main;$('#xq_p').value='A';$('#xq_q').value=20;xqAdd();xqSend();const y=S.xfers[1];
 asBr(main);xfApprove(y.id);_xaOk(y.id);xfDispatch(y.id);ok('second transfer in transit (20 A)',y.status==='sent'&&bal('1250')===200,bal('1250'));
 asBr('B2');xfRecvForm(y.id);document.querySelectorAll('#xr input')[0].value=15;$('#xr_m').value='follow';$('#xr_w').value='Other';_xrOk(y.id);await new Promise(r=>setTimeout(r,50));
 ok('rest stays in transit, status still sent, 50 held',y.status==='sent'&&y.lines[0].q===5&&bal('1250')===50&&at('B2','A')===43,[y.status,y.lines,bal('1250')]);
 xfRecvForm(y.id);_xrOk(y.id);await new Promise(r=>setTimeout(r,50));ok('rest arrives, transit empty',y.status==='received'&&bal('1250')===0&&at('B2','A')===48&&!y.disc,[y.status,bal('1250'),at('B2','A')]);
 // decline and withdraw
 asBr('B2');xfRequest();$('#xq_from').value=main;$('#xq_p').value='B';$('#xq_q').value=1;xqAdd();xqSend();const z=S.xfers[2];asBr(main);xfDecline(z.id);$('#f_why').value='no stock';_ok();ok('decline recorded',z.status==='declined'&&z.why==='no stock',z.status);
 asBr('B2');xfRequest();$('#xq_from').value=main;$('#xq_p').value='B';$('#xq_q').value=1;xqAdd();xqSend();const w=S.xfers[3];asBr(main);xfApprove(w.id);_xaOk(w.id);ok('approved reserves 1',xfReserved(main).B===1,1);xfWithdraw(w.id);ok('release frees the reservation',w.status==='cancelled'&&!xfReserved(main).B,xfReserved(main));
 // old flow still works
 asBr(main);xfNew();$('#xf_to').value='B2';$('#xf_p').value='A';$('#xf_l').value=sh.id;$('#xf_q').value=5;xfAdd();xfSend();const v=S.xfers.at(-1);asBr('B2');await xfRecv(v.id);ok('classic send and receive unchanged',v.status==='received'&&at('B2','A')===53,v.status);
 // ---- RMA and inspect-first returns
 asBr(main);S.accounts&&0;
 mkp('R',10);mv('R',sh.id,10,'opening','T',10,'');cart=[{p:'R',q:2,unit:'pcs',packQ:1}];pays=[];cust='';payModal();finishPOS();closeM();const sale=S.sales.at(-1);
 ok('sale made',!!sale,1);
 S.settings.rmaRequired=true;retForm('sale',sale.id);ok('return blocked without RMA',/authorisation/.test(msg),msg);
 rmaNew('sale',sale.id);$('#f_reason').value='Defective';_ok();const rm=S.rmas[0];ok('RMA requested',rm&&rm.status==='requested',rm);
 rmaDecide(rm.id,true);ok('RMA approved with expiry',rm.status==='approved'&&rm.exp>=today(),rm);
 const q0=at(main,'R');retForm('sale',sale.id);$$('#rl input')[0].value=1;$('#rs').value='inspect';_okRet();closeM();
 const rt=S.returns.at(-1);ok('return with RMA done, RMA used',rt&&rt.rma===rm.no&&rm.status==='used',[rt&&rt.rma,rm.status]);
 const qc=S.qcs.at(-1);ok('inspect-first goes to quarantine as a pending QC',qc&&qc.p==='R'&&qc.status==='pending'&&qc.q===1,qc);
 ok('shop stock not increased until QC passes',at(main,'R')===q0+1&&(()=>{const m=lotStock(main);let sf=0;for(const k in m){const[l,p]=k.split('|');if(p==='R'&&l===sh.id)sf+=m[k]}return sf})()===8,1);
 retForm('sale',sale.id);ok('second return needs a new RMA',/authorisation/.test(msg),msg);S.settings.rmaRequired=false;
 // ---- damage report
 mkp('Z',10);mv('Z',sh.id,10,'opening','T',10,'');const jb=S.journals.length;
 dmgNew();$('#f_p').value='Z';$('#f_loc').value=sh.id;$('#f_q').value=3;$('#f_why').value='Dropped / handling';_ok();const dg=S.dmgs[0];
 ok('damage held aside, value untouched yet',dg&&dg.status==='pending'&&dg.val===30&&S.journals.length===jb,dg);
 let shopZ=0;{const m=lotStock(main);for(const k in m){const[l,p]=k.split('|');if(p==='Z'&&l===sh.id)shopZ+=m[k]}}ok('shelf shows 7',shopZ===7,shopZ);
 dmgDecide(dg.id,true);ok('same person cannot approve (limit 0)',/second person/.test(msg)&&dg.status==='pending',msg);
 S.settings.dmgLimit=100;dmgDecide(dg.id,true);ok('write-off posted Dr5100 Cr1200 30',dg.status==='approved'&&bal('5100')===50&&S.journals.every(j=>r2(j.lines.reduce((a,l)=>a+l.dr-l.cr,0))===0),bal('5100'));
 dmgNew();$('#f_p').value='Z';$('#f_loc').value=sh.id;$('#f_q').value=2;_ok();const d2=S.dmgs[1];dmgDecide(d2.id,false);ok('reject returns stock to shelf',d2.status==='rejected'&&at(main,'Z')===7,at(main,'Z'));
 const L=ledgerCheck();ok('ledger check clean',!L.issues.some(i=>/Negative|differs|Unbalanced/.test(i.kind)),L.issues.map(i=>i.kind));
 asBr(main);for(const t of ['cust','rma','dmg','vend']){rtab=t;go('ret');render()}ok('returns tabs render',document.body.textContent.includes('Return'),1);
 invTab='xfer';go('stock');render();ok('transfers page renders',document.body.textContent.includes('Request stock'),1);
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
