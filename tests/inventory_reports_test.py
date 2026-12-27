import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.dos.length=0;S.sreps.length=0;
 const sh=locOf('shop');const mkp=(id,c,cat)=>S.products.push({id,sku:'S'+id,name:'N'+id,category:cat||'Food',uom:'pcs',barcode:'',cost:c||10,price:20,tax:0,reorder:5,packs:[],u:now()});
 const D=n=>addDays(today(),-n);const mvd=(p,q,type,days)=>{mv(p,sh.id,q,type,'R'+type+days+p,10,'');S.moves.at(-1).date=D(days)};
 mkp('A');mkp('B');mkp('T');mkp('O');mkp('Z','10','Home');
 mvd('A',5,'receipt',400);mvd('A',5,'receipt',20);mvd('A',-5,'sale',10);mvd('B',4,'receipt',200);
 const g=agingData(),ra=g.rows.find(r=>r.p.id==='A'),rb=g.rows.find(r=>r.p.id==='B');
 ok('aging: A keeps the newest purchase (5 units, 20 days old) -> 0-30 bucket 50',ra.q===5&&ra.b[0]===50&&ra.v===50,ra.b);
 ok('aging: B 200 days old -> 181-365 bucket 40',rb.b[4]===40,rb.b);
 ok('aging totals add up',g.tot[0]===50&&g.tot[4]===40,g.tot);
 mvd('T',100,'receipt',200);mvd('T',-30,'sale',30);
 const T=turnData(90),rt=T.rows.find(r=>r.p.id==='T');
 ok('turnover: open 100, close 70, sold 30',rt.open===100&&rt.close===70&&rt.sold===30,rt);
 ok('turns per year = 30/85*(365/90)',Math.abs(rt.turns-30/85*(365/90))<1e-9&&rt.dio===Math.round(365/rt.turns),[rt.turns,rt.dio]);
 ok('overall turns = COGS / stock value, annualised',Math.abs(T.turns-T.cogs/T.inv*(365/90))<1e-9,[T.cogs,T.inv]);
 ok('stock never sold has no turnover figure',turnData(90).rows.find(r=>r.p.id==='B').turns===null,1);
 mvd('O',10,'receipt',80);mvd('O',-10,'sale',50);mvd('O',10,'receipt',20);
 const O=stockoutData(90),ro=O.rows.find(r=>r.p.id==='O');
 ok('stockout: product O was at zero for 30 of 90 days',ro&&ro.oos===30&&Math.abs(ro.rate-30/90)<1e-9,ro);
 ok('overall stockout rate counts only products that sold',O.n===3&&Math.abs(O.rate-(30/(3*90)))<0.02,[O.n,O.rate]);
 S.dos.push({id:'D1',no:'DO-1',branchId:cur(),status:'delivered',date:D(5),lines:[{p:'A',q:10},{p:'B',q:4}],picks:[{p:'A',q:8},{p:'B',q:4}]});
 S.dos.push({id:'D2',no:'DO-2',branchId:cur(),status:'draft',date:D(5),lines:[{p:'A',q:99}],picks:[]});
 const F=fillData(90);ok('fill rate: 12 of 14 units, 1 of 2 lines full; draft orders ignored',F.ord===14&&F.fil===12&&Math.abs(F.rate-12/14)<1e-9&&F.lineRate===0.5&&F.short.length===1,F);
 // custom reports
 invTab='rep';repTab='mine';go('stock');render();ok('reports tab renders',document.body.textContent.includes('Stock aging')&&document.body.textContent.includes('My reports'),1);
 repEdit();$('#re_n').value='Low stock';document.querySelectorAll('#re_c input').forEach(x=>x.checked=['name','onhand','cover'].includes(x.value));$('#re_max').value='5';$('#re_s').value='onhand';repSave('');
 const r=S.sreps[0];ok('report saved',r&&r.cols.join()==='name,onhand,cover'&&r.maxQ==='5',r);
 const x=runRep(r);ok('filter on hand <= 5 and sorted by on hand ascending',x.rows.length>0&&x.rows.every(row=>row[1]<=5)&&x.rows.every((row,i)=>i===0||x.rows[i-1][1]<=row[1]),x.rows);
 repEdit();$('#re_n').value='low stock';repSave('');ok('duplicate name refused',/exists/.test(msg)&&S.sreps.length===1,msg);
 repEdit();$('#re_n').value='Empty';document.querySelectorAll('#re_c input').forEach(x=>x.checked=false);repSave('');ok('no columns refused',/at least one column/.test(msg),msg);
 let dl_=null;const od=window.dl;window.dl=(n,t)=>{dl_={n,t}};repRun(r.id);window.dl=od;ok('download is a CSV with header and quoted cells',dl_&&dl_.n.endsWith('.csv')&&dl_.t.includes('"Product"')&&dl_.t.includes('"On hand"'),dl_&&dl_.t.slice(0,80));
 ok('report remembers when it ran',r.last===today(),r.last);
 r.every='weekly';r.last=D(8);ok('weekly report is due after 8 days',repDue().length===1,1);r.last=D(3);ok('and not due after 3 days',repDue().length===0,1);r.every='daily';r.last=D(1);ok('daily report due the next day',repDue().length===1,1);
 repDel(r.id);ok('delete is a soft delete',r.del===true&&!minePanel().includes('Low stock'),1);
 for(const t of ['age','turn','svc','mine']){repTab=t;render()}ok('all report tabs render',document.body.textContent.includes('Inventory reports'),1);
 ok('books untouched',S.journals.length===0,S.journals.length);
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
