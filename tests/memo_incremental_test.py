import asyncio,re,os,sys
from playwright.async_api import async_playwright
src=open('shots.py').read();SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));
 const full=(b,kf)=>{const m={};for(const x of S.moves)if(inSc(x.branchId,b)){const k=kf(x);m[k]=(m[k]||0)+x.q}return m};
 const eq=(a,b)=>{const ks=new Set([...Object.keys(a),...Object.keys(b)]);for(const k of ks)if(Math.abs((a[k]||0)-(b[k]||0))>1e-9)return k;return ''};
 const chk=(tag)=>{const b=cur();return [['idx',stockIdx(),x=>x.loc+'|'+x.p],['tot',tot(),x=>x.p],['lot',lotStock(),x=>x.loc+'|'+x.p+'|'+(x.lot||'')]].map(([n,got,kf])=>{const d=eq(got,full(scope(),kf));ok(tag+': '+n+' equals a full recount',d==='',d)})};
 const rec=locOf('receiving'),shop=locOf('shop');const pid=S.products[0].id,p2=S.products[1].id;
 chk('start');
 mv(pid,rec.id,10,'receipt','R1',5,'LOTA');chk('after 1 append');
 for(let i=0;i<50;i++)mv(i%2?pid:p2,i%3?shop.id:rec.id,(i%5)-2,'adjust','X'+i,5,i%4?'':'LOTB');chk('after 50 appends');
 // the old answer is never changed under a caller's feet
 const before=stockIdx(),snap=JSON.stringify(before);mv(pid,shop.id,7,'receipt','R2',5,'');const after=stockIdx();ok('earlier result object is untouched',JSON.stringify(before)===snap&&before!==after,1);chk('after snapshot test');
 // rollback (truncate) then new movements
 const n0=S.moves.length;mv(pid,shop.id,100,'receipt','R3',5,'');stockIdx();S.moves.length=n0;chk('after rollback');mv(p2,shop.id,3,'receipt','R4',5,'');chk('append after rollback');
 // whole list replaced (sync)
 S.moves=S.moves.slice();chk('after the list is replaced');mv(pid,rec.id,1,'receipt','R5',5,'');chk('append after replace');
 // another branch's movement is ignored for this branch's view
 const o=S.settings.scope;S.settings.scope=cur();const a1=JSON.stringify(stockIdx());S.moves.push({id:'MZ1',t:now(),date:today(),branchId:'OTHER',p:pid,loc:rec.id,q:99,type:'receipt',ref:'Z',cost:1,lot:'',by:''});ok('movement of another branch does not change this branch',JSON.stringify(stockIdx())===a1,1);S.settings.scope=o;
 // a different branch view keeps its own cache
 S.settings.scope='ALL';chk('all-branches view');mv(pid,shop.id,2,'receipt','R6',5,'');chk('all-branches after append');S.settings.scope=o;chk('back to branch view');
 // speed: with 300,000 movements one more sale must not rescan them all
 S.moves.length=0;for(let i=0;i<300000;i++)S.moves.push({id:'B'+i,t:1,date:today(),branchId:cur(),p:'P'+(i%5000),loc:shop.id,q:1,type:'receipt',ref:'',cost:1,lot:'',by:''});
 stockIdx();let t0=performance.now();mv('P1',shop.id,-1,'sale','S',1,'');stockIdx();const dt=performance.now()-t0;ok('one sale at 300,000 movements recomputes in under 60 ms ('+dt.toFixed(1)+' ms)',dt<60,dt);
 chk('big list');
 return R.join('\n')}"""
async def main():
    async with async_playwright() as pw:
        b=await pw.chromium.launch();pg=await (await b.new_context()).new_page()
        async def r(route):
            u=route.request.url
            await (route.continue_() if u.startswith('file:') and not u.endswith('config.js') else route.abort())
        await pg.route('**/*',r);errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('file://'+os.path.abspath('../index.html'));await pg.wait_for_timeout(1200);await pg.evaluate(SEED);await pg.wait_for_timeout(500)
        out=await pg.evaluate(JS);print(out);fl=out.count('FAIL ')+len(errs);print('errors',errs,'fail=',fl);await b.close();return fl
sys.exit(1 if asyncio.run(main()) else 0)
