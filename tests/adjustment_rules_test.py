import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.adjreqs.length=0;S.irules.length=0;S.po.length=0;
 const sh=locOf('shop');const mkp=(id,c,o)=>S.products.push({id,sku:'S'+id,name:'N'+id,category:'Food',uom:'pcs',barcode:'',cost:c,price:20,tax:0,reorder:0,packs:[],vendor:'',u:now(),...(o||{})});
 mkp('A',100);mkp('B',10,{reorder:20,vendor:'V9',max:100});mkp('C',10);
 mv('A',sh.id,10,'opening','T',100,'');mv('B',sh.id,5,'opening','T',10,'');mv('C',sh.id,50,'opening','T',10,'');
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};
 const adj=(p,cnt,why)=>{adjForm();$('#f_p').value=p;$('#f_loc').value=sh.id;$('#f_cnt').value=cnt;$('#f_why').value=why||'Count correction';_ok()};
 const qty=p=>{let t=0;S.moves.forEach(m=>{if(m.p===p)t+=m.q});return t};
 asRole('warehouse','w1');
 ok('storekeeper has adjust but not approve rights',can('stock.adjust')&&!can('stock.approve'),1);
 adj('A',8);ok('no limit set: adjustment posts at once (as before)',qty('A')===8&&!S.adjreqs.length,qty('A'));
 asRole('admin','adm');S.settings.adjLimit=500;asRole('warehouse','w1');
 adj('A',9);ok('below the limit (100 < 500) posts at once',qty('A')===9&&!S.adjreqs.length,qty('A'));
 adj('A',2);const q=S.adjreqs[0];ok('above the limit (700): request created, stock unchanged',q&&q.status==='pending'&&q.val===700&&q.d===-7&&qty('A')===9&&/sent for approval/.test(msg),[q&&q.val,qty('A'),msg]);
 ok('reason is stored on the request',q.why==='Count correction',q.why);
 ok('no journal until approved',!S.journals.some(j=>j.ref===q.no),1);
 adjDecide(q.id,true);ok('storekeeper cannot approve',/permission|not allowed|cannot/i.test(msg)&&q.status==='pending',msg);
 asRole('inventory','inv1');adjDecide(q.id,true);ok('inventory manager approves: stock set to counted 2, loss journalled',q.status==='approved'&&qty('A')===2&&S.journals.some(j=>j.lines.some(l=>l.acc==='5100'&&l.dr===700)),[q.status,qty('A')]);
 adjDecide(q.id,true);ok('cannot approve twice',/already handled/.test(msg)&&qty('A')===2,msg);
 // approvers are not blocked by the limit
 adj('A',0);ok('approver adjusts directly above the limit',qty('A')===0&&S.adjreqs.length===1,qty('A'));
 // reject
 asRole('warehouse','w1');mv('A',sh.id,10,'opening','T2',100,'');adj('A',1);const q2=S.adjreqs[1];asRole('inventory','inv1');adjDecide(q2.id,false);$('#f_why').value='recount first';_ok();ok('reject keeps stock and records the reason',q2.status==='rejected'&&q2.decWhy==='recount first'&&qty('A')===10,[q2.status,qty('A')]);
 // own request / stale stock
 asRole('warehouse','w1');adj('A',3);const q3=S.adjreqs[2];mv('A',sh.id,-1,'sale','X',100,'');asRole('inventory','inv1');let asked='';window.confirm=m=>{asked=m;return true};adjDecide(q3.id,true);window.confirm=()=>true;
 ok('stock changed since the request: approver is warned, posts the counted quantity',/changed since/.test(asked)&&q3.status==='approved'&&qty('A')===3,[asked.slice(0,60),qty('A')]);
 asRole('warehouse','w1');adj('A',9);const q4=S.adjreqs[3];adjCancel(q4.id);ok('requester can withdraw',q4.status==='withdrawn',q4.status);
 asRole('inventory','inv1');const q5={id:'x',no:'ADQ-X',branchId:cur(),p:'A',loc:sh.id,lot:'',cnt:1,sys:3,d:-2,val:200,why:'Other',status:'pending',by:'inv1',byName:'inv',date:today(),t:now(),u:now()};S.adjreqs.push(q5);adjDecide('x',true);ok('own request cannot be approved by the same person',/own request/.test(msg)&&q5.status==='pending',msg);
 // pages
 invTab='appr';go('stock');render();ok('approvals page renders',document.body.textContent.includes('Stock approvals')&&document.body.textContent.includes('ADQ'),1);
 // rules
 asRole('admin','adm');
 ruleEdit();$('#ru_n').value='Low';$('#ru_t').value='low';$('#ru_b').value='reorder';$('#ru_a').value='alert';ruleSave('');const r1=S.irules[0];
 ok('rule saved',r1&&r1.type==='low',r1);
 let h=ruleHits(r1);ok('low stock rule finds B (5 <= reorder 20) only',h.length===1&&h[0].p.id==='B'&&h[0].q===95,h.map(x=>x.text));
 ruleEdit();$('#ru_n').value='low';ruleSave('');ok('duplicate rule name refused',/exists/.test(msg),msg);
 ruleEdit();$('#ru_n').value='Bad';$('#ru_t').value='low';$('#ru_b').value='n';$('#ru_x').value='';ruleSave('');ok('low stock limit required',/limit/.test(msg),msg);
 ruleEdit();$('#ru_n').value='Bad2';$('#ru_t').value='exp';$('#ru_a').value='po';$('#ru_x').value='30';ruleSave('');ok('drafts only allowed with low stock',/only follow/.test(msg),msg);
 // auto PO
 ruleEdit(r1.id);$('#ru_a').value='po';ruleSave(r1.id);const po0=S.po.length;rulesRun();ok('draft PO created for B (95), vendor V9',S.po.length===po0+1&&S.po.at(-1).status==='draft'&&S.po.at(-1).lines[0].q===95,S.po.at(-1)&&S.po.at(-1).lines);
 rulesRun();rulesRun();ok('only once a day per rule',S.po.length===po0+1,S.po.length);
 mkp('N',10);mv('N',sh.id,-3,'sale','S',10,'');
 ruleEdit();$('#ru_n').value='Neg';$('#ru_t').value='neg';$('#ru_a').value='alert';ruleSave('');ok('negative stock rule finds N',ruleHits(S.irules.find(r=>r.name==='Neg')).some(x=>x.p.id==='N'),1);
 const D=n=>addDays(today(),-n);mkp('SL',10);mv('SL',sh.id,20,'receipt','R',10,'');S.moves.at(-1).date=D(200);
 ruleEdit();$('#ru_n').value='Slow';$('#ru_t').value='slow';$('#ru_x').value='90';$('#ru_v').value='100';ruleSave('');ok('slow stock rule finds SL (200 value, no sales in 90 days)',ruleHits(S.irules.find(r=>r.name==='Slow')).some(x=>x.p.id==='SL'),1);
 ruleEdit();$('#ru_n').value='Big';$('#ru_t').value='big';$('#ru_x').value='';$('#ru_v').value='500';ruleSave('');ok('large adjustment rule sees the 700 adjustment',ruleHits(S.irules.find(r=>r.name==='Big')).length>=1,ruleHits(S.irules.find(r=>r.name==='Big')).map(x=>x.text));
 invTab='rules';render();ok('rules page renders with attention list',document.body.textContent.includes('need attention')&&document.body.textContent.includes('Inventory rules'),1);
 ruleDel(S.irules[0].id);ok('rule delete is soft',S.irules[0].del===true,1);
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
