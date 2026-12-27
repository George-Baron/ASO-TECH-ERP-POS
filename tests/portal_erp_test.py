import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 S.partners.push({id:'C9',name:'Ada Stores',type:'customer',phone:'1',email:'',disc:0,u:now()},{id:'V9x',name:'Sup',type:'vendor',phone:'',email:'',disc:0,u:now()});
 go('partners');render();ok('Contacts page has Portal buttons',document.body.textContent.includes('Portal'),1);
 portalShow('C9');ok('no link yet',document.body.textContent.includes('no portal link yet'),1);closeM();
 portalMake('C9');const c=getById('partners','C9');ok('token is 32 hex',/^[0-9a-f]{32}$/.test(c.portalTok),c.portalTok);
 ok('link shown ends with portal.html?t=token',$('#pl_u').value.endsWith('portal.html?t='+c.portalTok),$('#pl_u').value);
 const t1=c.portalTok;portalMake('C9');ok('new link replaces the old token',c.portalTok!==t1&&/^[0-9a-f]{32}$/.test(c.portalTok),1);
 portalMake('V9x');ok('tokens differ per contact',getById('partners','V9x').portalTok!==c.portalTok,1);
 portalOff('C9');ok('turning off removes the token',!c.portalTok,1);
 portalShow('P_walkin');ok('walk-in customer gets no portal',!document.querySelector('#pl_u'),1);closeM();
 asRole('cashier','c1');portalMake('C9');ok('cashier cannot create links',!c.portalTok&&/not allowed/.test(msg),msg);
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
