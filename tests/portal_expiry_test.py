import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 const c=S.partners.find(p=>p.type==='customer'&&!p.del&&p.id!=='P_walkin');
 portalMake(c.id);ok('new link gets a 90 day end date',/^\d{4}-\d\d-\d\d$/.test(c.portalExp)&&c.portalExp===addDays(today(),90),c.portalExp);
 ok('dialog shows the end date',document.body.textContent.includes('works until '+c.portalExp),1);closeM();
 portalExpiry(c.id);ok('end date form prefilled',$('#f_d').value===c.portalExp,$('#f_d').value);
 $('#f_d').value='2020-01-01';msg='';_ok();ok('past date refused',/past/.test(msg),msg);closeM();
 portalExpiry(c.id);$('#f_d').value='2027-06-30';_ok();await new Promise(r=>setTimeout(r,20));ok('new end date saved',c.portalExp==='2027-06-30',c.portalExp);closeM();
 portalExpiry(c.id);$('#f_d').value='';_ok();await new Promise(r=>setTimeout(r,20));ok('empty = no end date',c.portalExp==='',1);
 ok('dialog says no end date',document.body.textContent.includes('no end date'),1);closeM();
 c.portalExp='2020-01-01';portalShow(c.id);ok('expired link is flagged in the dialog',document.body.textContent.includes('expired on 2020-01-01'),1);closeM();
 asRole('cashier','c');portalExpiry(c.id);ok('cashier cannot change it',/not allowed/.test(msg),msg);asRole('admin','adm');
 portalOff(c.id);ok('turning off still removes the token',!c.portalTok,1);
 ok('form labels are escaped',(openForm('<b>x</b>',[{k:'z',label:'A <i>b</i> & c'}],()=>{},'Ok'),$('#f_z').parentElement.innerHTML.includes('&lt;i&gt;')),$('#f_z').parentElement.innerHTML);closeM();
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
