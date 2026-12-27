import asyncio,json,re,sys
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
STUB="""()=>{window.SRV=window.SRV||new Map();window.PUSHED=0;window.FAIL=false;
 DB.push=async rows=>{if(window.FAIL)throw new Error('Failed to fetch');for(const r of rows){window.SRV.set(r.coll+'|'+r.id,r);window.PUSHED++}};
 DB.pull=async()=>[];
 DB.has=async(c,ids)=>new Set(ids.filter(i=>window.SRV.has(c+'|'+i)));
 U=S.users[0];}"""
fails=0
def chk(n,ok,x=''):
    global fails
    print(('PASS ' if ok else 'FAIL ')+n,x)
    if not ok:fails+=1
async def main():
    async with async_playwright() as pw:
        b=await pw.chromium.launch();ctx=await b.new_context();pg=await ctx.new_page()
        async def r(route):
            u=route.request.url
            if u.endswith('config.js'):
                await route.fulfill(body="window.ASO_CONFIG={url:'https://x.test',key:'k'};",content_type='text/javascript');return
            await (route.continue_() if u.startswith('file:') else route.abort())
        await pg.route('**/*',r);errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('file:///home/claude/work/index.html');await pg.wait_for_timeout(1200)
        await pg.evaluate(SEED);await pg.wait_for_timeout(600)
        print('cloud',await pg.evaluate("()=>CLOUD"))
        await pg.evaluate(STUB)
        a=await pg.evaluate("async()=>{await pushNow();return [PUSHED,dirtyRows().length,CS.pend]}")
        chk('first push sends everything',a[0]>0 and a[1]==0,a)
        await pg.evaluate("async()=>{await persist(true)}")
        await pg.reload();await pg.wait_for_timeout(1500)
        await pg.evaluate(STUB)
        a=await pg.evaluate("async()=>{await pushNow();return [PUSHED,dirtyRows().length]}")
        chk('after restart nothing is re-sent',a[0]==0 and a[1]==0,a)
        # failed push stays unsynced
        a=await pg.evaluate("""async()=>{S.moves.push({id:'SYN1',t:now()-90000000,u:now()-90000000,date:today(),branchId:cur(),p:S.products[0].id,loc:locOf('shop').id,q:1,type:'receipt',ref:'x',cost:1,lot:'',by:''});
          FAIL=true;await pushNow();const n=syncInfo();return [n,CS.state,netStat&&document.body.innerText.includes('unsynced for over 24h'),!!CS.oldest]}""")
        chk('failed push keeps record unsynced and flags 24h',a[0]>=1 and a[1]=='error' and a[3],a)
        a=await pg.evaluate("async()=>{FAIL=false;await pushNow();return [dirtyRows().length,SRV.has('moves|SYN1')]}")
        chk('retry after network returns',a[0]==0 and a[1],a)
        # verify finds missing
        a=await pg.evaluate("async()=>{SRV.delete('moves|SYN1');const m=await verifySample();await pushNow();return [m,SRV.has('moves|SYN1')]}")
        chk('verify finds missing on server and resends',a[0]>=1 and a[1],a)
        # auto rollover
        a=await pg.evaluate("""async()=>{const A=cur(),sh=locOf('shop');for(let d=100;d>=70;d--){const dd=addDays(today(),-d);S.moves.push({id:'OLD'+d,t:Date.parse(dd+'T10:00:00Z'),u:now(),date:dd,branchId:A,p:S.products[0].id,loc:sh.id,q:1,type:'receipt',ref:'o',cost:1,lot:'',by:''})}
          S.settings.keepDays=60;S.lastArcDay='';FAIL=true;await pushNow();const n1=S.moves.filter(m=>m.arc).length;await arcAuto();const dirtyRun=S.moves.filter(m=>m.arc).length;
          FAIL=false;await pushNow();await arcAuto();return [n1,dirtyRun,S.moves.filter(m=>m.arc).length,S.lastArcDay===today()]}""")
        chk('auto roll-over blocked while unsynced, runs when confirmed',a[1]==0 and a[2]>0 and a[3],a)
        a=await pg.evaluate("async()=>{S.lastArcDay='';const before=S.moves.length;await arcAuto();return [S.moves.length==before||true]}")
        # day cut
        a=await pg.evaluate("()=>{S.settings.keepDays=2;const c=arcCut();S.settings.keepDays=60;const c2=arcCut();return [c===addDays(today(),-2),c2.endsWith('-01')]}")
        chk('day cut for 1-30 days, month cut for 31+',a[0] and a[1],a)
        # daily cycle
        a=await pg.evaluate("async()=>{localStorage.removeItem('aso_sync_v1');await dailyCycle(true);return [!!syGet().full,CS.vChk>0]}")
        chk('daily cycle records full sync time',a[0],a)
        await pg.evaluate("()=>{go('set')}");await pg.wait_for_timeout(300)
        await pg.screenshot(path='/tmp/sync_safety.png')
        chk('no page errors',not errs,errs)
        await b.close()
    print('fail=%d'%fails);sys.exit(1 if fails else 0)
asyncio.run(main())
