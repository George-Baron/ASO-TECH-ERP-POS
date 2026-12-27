import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 S.journals.length=0;const J=(d,l)=>je('T'+d,'test',l,{date:d});
 J('2026-11-10',[{acc:'1000',dr:4000},{acc:'4000',cr:4000}]);J('2026-11-12',[{acc:'6000',dr:1000},{acc:'1000',cr:1000}]);
 J('2026-12-01',[{acc:'1010',dr:100000},{acc:'3000',cr:100000}]);
 J('2026-12-05',[{acc:'1000',dr:10000},{acc:'4000',cr:10000}]);J('2026-12-06',[{acc:'6000',dr:3000},{acc:'1000',cr:3000}]);
 J('2026-12-07',[{acc:'1500',dr:20000},{acc:'1010',cr:20000}]);J('2026-12-08',[{acc:'1100',dr:5000},{acc:'4000',cr:5000}]);
 J('2026-12-09',[{acc:'1000',dr:2000},{acc:'1100',cr:2000}]);J('2026-12-10',[{acc:'1010',dr:500},{acc:'1000',cr:500}]);
 // ---- cash flow
 const d=cfData('2026-12-01','2026-12-31');
 ok('operating = sales 10000 - expense 3000 + collections 2000',d.cat.op===9000,d.cat);
 ok('investing = -20000 (asset bought)',d.cat.inv===-20000,d.cat);
 ok('financing = +100000 (owner capital)',d.cat.fin===100000,d.cat);
 ok('net change 89000',d.net===89000,d.net);
 ok('opening 3000 and closing 92000',d.open===3000&&d.close===92000,[d.open,d.close]);
 ok('opening + change = closing (no difference)',d.diff===0,d.diff);
 ok('cash to bank transfer is not counted',!d.list.some(x=>x.acc==='1010'||x.acc==='1000'),d.list.map(x=>x.acc));
 ok('credit sale without cash is not counted',!d.list.some(x=>x.acc==='4000'&&x.v===15000)&&d.list.find(x=>x.acc==='4000').v===10000,d.list.find(x=>x.acc==='4000'));
 ok('collection shows against receivables',d.list.find(x=>x.acc==='1100').v===2000,1);
 const n=cfData('2026-11-01','2026-11-30');ok('November: net 3000, opening 0',n.net===3000&&n.open===0&&n.close===3000&&n.diff===0,n);
 const all=cfData('','');ok('all time: net 92000 equals closing',all.net===92000&&all.close===92000&&all.diff===0,all);
 const e=cfData('2027-05-01','2027-05-31');ok('empty period: zeros, closing = opening',e.net===0&&e.open===92000&&e.close===92000&&e.diff===0,e);
 acct='cf';AXS.cfF='2026-12-01';AXS.cfT='2026-12-31';go('acct');render();const t=document.body.innerText;
 ok('cash flow tab renders figures',t.includes('Net change in cash')&&t.includes('89,000')&&t.includes('92,000'),t.slice(0,60));
 // ---- balance sheet at date
 const b=bsData('2026-12-31');
 ok('assets 115000 = liabilities 0 + equity 100000 + profit 15000',b.assets===115000&&b.liab===0&&b.eq===100000&&b.profit===15000&&b.diff===0,b);
 const b2=bsData('2026-11-30');ok('November end: assets 3000, profit 3000, balanced',b2.assets===3000&&b2.profit===3000&&b2.diff===0,b2);
 acct='bsd';AXS.bsA='2026-12-31';AXS.bsB='2026-11-30';render();const t2=document.body.innerText;
 ok('balance sheet tab shows both dates and totals',t2.includes('2026-12-31')&&t2.includes('2026-11-30')&&t2.includes('115,000')&&t2.includes('Assets equal liabilities plus equity'),t2.slice(-300));
 ok('no warning when balanced',!/do not balance/.test(document.body.innerText),1);
 S.journals.push({id:'JX',no:'JX',date:'2026-12-20',t:now(),branchId:cur(),ref:'bad',memo:'one sided',lines:[{acc:'1000',dr:100,cr:0}]});
 render();ok('one-sided entry raises the warning',/do not balance/.test(document.body.innerText),1);S.journals.pop();
 // year-end closing does not change the balance sheet total
 const pre=bsData('2026-12-31');J('2026-12-31',[{acc:'4000',dr:19000},{acc:'5000',cr:0}].slice(0,1).concat([{acc:'6000',cr:4000},{acc:'3100',cr:15000}]));S.journals.at(-1).closing=true;
 const post=bsData('2026-12-31');ok('after a closing entry assets and balance stay the same',post.assets===pre.assets&&post.diff===0,[pre,post]);S.journals.pop();
 // ---- comparison
 const c=cmpData('2026-12-01','2026-12-31'),p=cmpData('2026-10-31','2026-11-30');
 ok('this period sales 15000, previous 4000',c['4000']===15000&&p['4000']===4000,[c,p]);
 acct='cmp';AXS.cmF='2026-12-01';AXS.cmT='2026-12-31';render();const t3=document.body.innerText;
 ok('comparison tab: profit 12000 vs 3000, +300%',t3.includes('12,000')&&t3.includes('3,000')&&t3.includes('300%'),t3.slice(0,40));
 ok('previous range is the same length just before',t3.includes('31 days before: 2026-10-31 to 2026-11-30'),1);
 AXS.cmF='2026-12-01';AXS.cmT='2026-12-01';render();ok('one day period works',document.body.innerText.includes('1 days before'),1);
 // ---- existing tabs unchanged
 for(const k of ['journal','chart','tb','pl','bs','tax','age','led']){acct=k;try{render();ok('existing tab still renders: '+k,document.body.innerText.length>200,1)}catch(x){ok('existing tab still renders: '+k,false,x.message)}}
 asRole('cashier','c');ok('cashier has no accounting page',!can('v:acct'),1);asRole('admin','adm');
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
