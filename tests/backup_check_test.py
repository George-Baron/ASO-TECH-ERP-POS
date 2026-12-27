import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 // ---- backup check
 const snap=JSON.parse(JSON.stringify(S));let cb;window.pick=f=>{cb=f};
 backupVerify();cb(JSON.parse(JSON.stringify(S)));ok('identical copy matches in every type',document.body.textContent.includes('matches the live data'),document.querySelector('.md,.modal,#modal')&&document.body.textContent.slice(-300));closeM();
 const before=JSON.stringify(S);
 const d=JSON.parse(JSON.stringify(S));d.products=d.products.slice(1);d.partners.push({id:'ZZ',name:'Extra'});delete d.sales;
 backupVerify();cb(d);const t=document.body.textContent;
 ok('differences listed: products, partners, sales',/differs from the live data in 3 of/.test(t)&&t.includes('products')&&t.includes('partners')&&t.includes('missing'),t.slice(-400));closeM();
 ok('check changed nothing',JSON.stringify(S)===before,1);
 backupVerify();msg='';cb({foo:1});ok('non-backup file refused',/not a backup/.test(msg),msg);
 const dd=JSON.parse(JSON.stringify(S));dd.products.forEach(p=>p.del=true);const rows=backupDiff(dd);ok('deleted records are not counted',rows.find(r=>r.c==='products').file===0,rows.find(r=>r.c==='products'));
 // ---- database check
 window.webSB=()=>({rpc:async n=>({data:[{file:'supabase_setup.sql',ok:true,why:'records'},{file:'supabase_recruit.sql',ok:false,why:'recruitment links'},{file:'supabase_approvals.sql',ok:false,why:'approvals'}]})});
 await dbCheck();ok('lists what is missing',/2 files still to run/.test(document.body.textContent)&&document.body.textContent.includes('Not run'),document.body.textContent.slice(-300));closeM();
 window.webSB=()=>({rpc:async n=>({data:[{file:'supabase_setup.sql',ok:true,why:'records'}]})});await dbCheck();ok('all done message',document.body.textContent.includes('Every setup file has been run'),1);closeM();
 window.webSB=()=>({rpc:async n=>({error:{message:'Could not find the function public.schema_status'}})});msg='';await dbCheck();ok('missing function explained',/supabase_version\.sql/.test(msg),msg);
 window.webSB=()=>({rpc:async n=>({error:{message:'Only an administrator can check the setup.'}})});msg='';await dbCheck();ok('other error shown as is',/administrator/.test(msg),msg);
 asRole('cashier','c');msg='';await dbCheck();ok('cashier cannot run the setup check',/not allowed/.test(msg),msg);asRole('admin','adm');
 hrTab='';go('set');render();ok('settings shows the buttons',document.body.textContent.includes('Check a backup file'),1);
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
