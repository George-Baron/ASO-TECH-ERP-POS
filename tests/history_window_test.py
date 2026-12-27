import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS="""async()=>{window.alert=()=>{};window.confirm=()=>true;
 const A=cur(),sh=locOf('shop');const accs=S.accounts.map(a=>a.id);
 const snap=()=>{const b=balR('2000-01-01','2099-12-31',{});const bm=balR('2026-07-01','2026-09-30',{noClose:true});
  const st=JSON.stringify(Object.entries(stockIdx('ALL')).sort());const t=JSON.stringify(Object.entries(tot()).sort());
  const lots={};for(const m of S.moves)if(m.p&&m.lot){const k=m.p+'|'+m.loc+'|'+m.lot;lots[k]=(lots[k]||0)+m.q}
  const pts={};for(const x of S.points){pts[x.cust]=(pts[x.cust]||0)+(x.pts||0)}
  return {b:JSON.stringify(Object.entries(b).sort()),bm:JSON.stringify(Object.entries(bm).sort()),st,t,lots:JSON.stringify(Object.entries(lots).sort().filter(x=>x[1]!==0)),pts:JSON.stringify(Object.entries(pts).sort()),ar:r2(S.invoices.reduce((s,i)=>s+invDue(i),0)),ap:r2(S.bills.reduce((s,i)=>s+billDue(i),0))}};
 for(let i=0;i<300;i++){const p={id:'W'+(i%30),sku:'W'+(i%30),name:'W',category:'c',uom:'pcs',barcode:'WB'+i,cost:10,mk:50,price:15,tax:0,reorder:0,packs:[],u:now()};if(i<30)S.products.push(p)}
 const days=[];for(let d=0;d<200;d++)days.push(addDays(today(),-d));
 let n=0;for(const d of days){for(let k=0;k<3;k++){n++;const p='W'+(n%30);
  S.moves.push({id:'WM'+n,t:Date.parse(d+'T10:00:00Z')+k,date:d,branchId:A,p,loc:sh.id,q:(n%7)-2,type:n%5?'sale':'receipt',ref:'R'+n,cost:10+(n%4),lot:n%9?'':'L'+(n%3),by:''});
  S.journals.push({id:'WJ'+n,no:'J'+n,ref:'R'+n,memo:'x',date:d,branchId:A,t:Date.parse(d+'T10:00:00Z')+k,lines:[{acc:'1200',dr:100+n,cr:0},{acc:'4000',dr:0,cr:100+n}]});
  S.audit.push({id:'WA'+n,t:Date.parse(d+'T10:00:00Z')+k,date:d,act:'x'});
  S.sales.push({id:'WS'+n,t:Date.parse(d+'T10:00:00Z')+k,date:d,branchId:A,lines:[],total:5});
  if(n%4==0)S.points.push({id:'WP'+n,t:Date.parse(d+'T10:00:00Z'),date:d,branchId:A,cust:'C'+(n%3),pts:n%5+1})}}
 // bank journal (must stay), settled invoice (dropped), open invoice (kept)
 const old=addDays(today(),-150);
 S.journals.push({id:'WJB',no:'JB',ref:'b',memo:'bank',date:old,branchId:A,t:1,lines:[{acc:'1010',dr:50,cr:0},{acc:'4000',dr:0,cr:50}]});
 const before=snap();const bj=S.journals.length,bm=S.moves.length;
 const dirtyBefore=dirtyRows().length;
 S.settings.keepDays=60;
 const plan=arcPlan();
 const R=arcRun({force:true});
 const after=snap();
 const res={plan:plan.total,cut:R.cut,movesBefore:bm,movesAfter:S.moves.length,jBefore:bj,jAfter:S.journals.length,salesAfter:S.sales.length,auditAfter:S.audit.length,
  same:Object.keys(before).filter(k=>before[k]!==after[k]),bankKept:S.journals.some(j=>j.id==='WJB'),arcInDirty:dirtyRows().filter(r=>r.data&&r.data.arc).length,dirtyBefore};
 const again=arcRun({force:true});res.again=again.plan.moves+again.plan.journals+again.plan.sales;
 const a2=snap();res.same2=Object.keys(before).filter(k=>before[k]!==a2[k]);
 // new old-dated data merges into archive rows
 S.moves.push({id:'WN',t:5,date:addDays(today(),-170),branchId:A,p:'W1',loc:sh.id,q:4,type:'receipt',ref:'N',cost:10,lot:'',by:''});
 const b3=stockIdx('ALL');arcRun({force:true});res.arcRows=S.moves.filter(m=>m.arc).length;res.dupArc=S.moves.length-new Set(S.moves.map(m=>m.id)).size;
 await persist(true);return res}"""
async def main():
    async with async_playwright() as pw:
        b=await pw.chromium.launch();ctx=await b.new_context();pg=await ctx.new_page()
        async def r(route):
            u=route.request.url
            await (route.continue_() if u.startswith('file:') and not u.endswith('config.js') else route.abort())
        await pg.route('**/*',r);errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('file:///home/claude/work/index.html');await pg.wait_for_timeout(1200)
        await pg.evaluate(SEED);await pg.wait_for_timeout(600)
        res=await pg.evaluate(JS);print(json.dumps(res,indent=1))
        await pg.reload();await pg.wait_for_timeout(1500)
        print('reload',await pg.evaluate("()=>[S.histCut,S.moves.filter(m=>m.arc).length,S.journals.filter(j=>j.arc).length,S.sales.length]"))
        await pg.evaluate("()=>{go('settings')}");await pg.wait_for_timeout(300)
        print('errors',errs)
asyncio.run(main())
