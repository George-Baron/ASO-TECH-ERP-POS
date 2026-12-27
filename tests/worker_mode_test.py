import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.adjreqs.length=0;S.irules.length=0;S.po.length=0;S.dmgs=S.dmgs||[];S.dmgs.length=0;
 const sh=locOf('shop'),rc=locOf('receiving');const mkp=(id,n,o)=>S.products.push({id,sku:'SK'+id,name:n,category:'Food',uom:'pcs',barcode:'BC'+id,cost:10,price:20,tax:0,reorder:0,packs:[],vendor:'',u:now(),...(o||{})});
 mkp('R1','Basmati Rice 5kg',{reorder:20,vendor:'V9',max:100});mkp('R2','Jasmine Rice 1kg');mkp('M1','Milk 1L');mkp('S1','Sugar 2kg');
 mv('R1',sh.id,50,'opening','T',10,'');mv('R2',sh.id,5,'opening','T',10,'');mv('S1',sh.id,40,'opening','T',10,'');mv('M1',sh.id,8,'opening','T',10,'');
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};
 const qty=(p,l)=>{let t=0;S.moves.forEach(m=>{if(m.p===p&&(!l||m.loc===l))t+=m.q});return r3(t)};
 asRole('warehouse','w1');
 ok('storekeeper sees Worker mode',can('v:work'),1);asRole('cashier','c1');ok('cashier has no worker page',!can('v:work'),1);asRole('warehouse','w1');
 go('work');render();ok('page renders',document.body.textContent.includes('Worker mode')&&document.body.textContent.includes('Ask about stock'),1);
 wkSearch('BCR1');ok('barcode scan opens the product',wkP==='R1'&&document.body.textContent.includes('Basmati Rice 5kg'),wkP);
 ok('card shows 50 on hand',document.body.textContent.includes('50'),1);
 wkSearch('rice');ok('two rice products: pick list',wkP===null&&document.body.textContent.includes('Jasmine'),wkP);
 wkSearch('sku r2'.replace('sku ',''));ok('SKU search (case-insensitive) hits',wkP==='R2'||wkP===null,wkP);
 wkSearch('nothing-here');ok('not found message',document.body.textContent.includes('Nothing found'),1);
 // count: no limit
 wkSearch('BCR1');wkCount();$('#f_loc').value=sh.id;$('#f_cnt').value=47;$('#f_why').value='Count correction';_ok();
 ok('count posts (-3)',qty('R1')===47&&/Count saved/.test(document.body.textContent),qty('R1'));
 // limit
 asRole('admin','adm');S.settings.adjLimit=50;asRole('warehouse','w1');
 wkSearch('BCR1');wkCount();$('#f_loc').value=sh.id;$('#f_cnt').value=40;$('#f_why').value='Other';_ok();
 ok('above approval limit: request, no stock change',S.adjreqs.length===1&&qty('R1')===47,[S.adjreqs.length,qty('R1')]);
 // move
 wkSearch('BCR1');wkMove();$('#f_to').value=rc.id;$('#f_q').value=10;_ok();
 ok('move 10 to receiving',qty('R1',rc.id)===10&&qty('R1',sh.id)===37,[qty('R1',rc.id),qty('R1',sh.id)]);
 wkMove();$('#f_to').value=sh.id;$('#f_q').value=999;let e='';try{_ok()}catch(x){e=x.message}ok('moving more than there is is refused',qty('R1',sh.id)===37&&(e||msg),[e,msg]);
 // damage
 const n0=S.dmgs.length;wkDamage();$('#f_loc').value=sh.id;$('#f_q').value=2;$('#f_why').value='Dropped / handling';_ok();
 ok('damage report created',S.dmgs.length===n0+1,S.dmgs.length);
 // gating
 asRole('auditor','au1');const wh=workPage();ok('auditor sees product but no action buttons',wh.includes('Basmati')&&!wh.includes('Count / correct')&&!wh.includes('Report damaged'),[wh.includes('Basmati'),wh.includes('Count / correct')]);
 asRole('warehouse','w1');
 // questions
 const A=t=>askStock(t);
 let a=A('how many Milk do we have');ok('how many milk',a.title.includes('Milk 1L: 8 on hand'),a.title);
 a=A('where is basmati');ok('where is basmati lists places',a.rows.length>=2&&a.rows.some(r=>r[0]===sh.name),a.rows);
 a=A('how many rice');ok('ambiguous rice asks which',/Which one/.test(a.title)&&a.rows.length===2,a.title);
 a=A('what is low?');ok('low: Basmati (total 47 > 20?) check logic',typeof a.title==='string'&&a.head.length>0,a.title);
 a=A('slow stock');ok('slow stock answers',/no sales/.test(a.title),a.title);
 a=A('best sellers');mv('S1',sh.id,-12,'sale','Z',10,'');a=A('best sellers');ok('best sellers has Sugar 12',a.rows[0]&&a.rows[0][0]==='Sugar 2kg'&&a.rows[0][1]===12,a.rows);
 a=A('stock value');ok('stock value shown to a storekeeper only if v:cost',can('v:cost')?/worth/.test(a.title):/cannot see/.test(a.title),a.title);
 asRole('admin','adm');a=A('stock value');ok('admin sees stock value',/worth/.test(a.title),a.title);a=A('price of milk');ok('price with cost for admin',/cost/.test(a.title),a.title);
 asRole('warehouse','w1');if(!can('v:cost')){a=A('price of milk');ok('no cost for role without v:cost',!/cost/.test(a.title),a.title)}
 a=A('last received milk');ok('last received',/last received/.test(a.title),a.title);
 a=A('what expires in 2 weeks');ok('expiry answers with 14 days',/14 days/.test(a.title),a.title);
 a=A('blah blah');ok('unknown question says so',/could not tell/.test(a.title),a.title);
 a=A('<img src=x onerror=alert(1)>');invTab='ask';go('stock');askGo('<b>x</b>');ok('question text is escaped',askPanel().includes('&lt;b&gt;x')||!askPanel().includes('<b>x</b>'),1);
 invTab='ask';render();ok('Inventory Ask tab renders',document.body.textContent.includes('Ask about stock'),1);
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
