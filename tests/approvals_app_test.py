import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 ok('default: enforcement off',!S.settings.adjEnforce,S.settings.adjEnforce);
 adjLimitSet();ok('form has the database switch',!!$('#f_enf')&&$('#f_enf').value==='0',1);
 $('#f_v').value=1000;$('#f_enf').value='1';_ok();ok('limit and switch saved',S.settings.adjLimit===1000&&S.settings.adjEnforce===true,S.settings);
 ok('switch travels with the shared settings',typeof sharedSet==='function'&&sharedSet().adjEnforce===true&&sharedSet().adjLimit===1000,1);
 adjLimitSet();ok('form shows switch on',$('#f_enf').value==='1',1);$('#f_enf').value='0';_ok();ok('switch off again',S.settings.adjEnforce===false,1);
 adjLimitSet();$('#f_v').value=-5;msg='';_ok();ok('negative limit refused',/0 or more/.test(msg),msg);closeM();
 ok('limit unchanged after refusal',S.settings.adjLimit===1000,S.settings.adjLimit);
 // the app flow is unchanged: a big adjustment by a non-approver still becomes a request
 S.settings.adjEnforce=true;const p=S.products[0];const loc=S.locations.find(l=>!l.del&&!['view','transit'].includes(l.type))||S.locations[0];
 asRole('warehouse','w1');p.cost=100;const n0=S.moves.length,q0=S.adjreqs.length;
 try{adjSubmit({p:p.id,loc:loc.id,lot:'',cnt:500,why:'Found stock',note:''})}catch(e){msg=e.message}
 ok('big adjustment by warehouse still sent as a request, no move',S.adjreqs.length===q0+1&&S.moves.length===n0,[S.adjreqs.length-q0,S.moves.length-n0]);
 asRole('admin','adm');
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
