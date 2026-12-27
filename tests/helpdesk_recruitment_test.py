import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.tickets=S.tickets||[];S.tickets.length=0;S.jobs=S.jobs||[];S.jobs.length=0;S.applicants=S.applicants||[];S.applicants.length=0;
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 // ---- helpdesk
 ok('manager and sales_mgr have the page, cashier not',(asRole('manager','m'),can('v:desk'))&&(asRole('sales_mgr','sm'),can('v:desk'))&&(asRole('cashier','c'),!can('v:desk')),1);asRole('admin','adm');
 tkNew();$('#f_title').value='Rice was damaged';$('#f_priority').value='urgent';$('#f_ref').value='SAL-12';_ok();const t=S.tickets[0];
 ok('ticket opened with number and 2h deadline for urgent',t&&/^TKT/.test(t.no)&&t.due-t.t===2*3600000&&t.status==='new',t&&t.no);
 tkNew();$('#f_title').value='  ';msg='';_ok();ok('blank subject refused',/subject/.test(msg),msg);closeM();
 tkSet(t.id,'status','open');ok('status moves, note logged',t.status==='open'&&t.notes.length===2,t.notes.length);
 tkSet(t.id,'priority','low');ok('priority change moves deadline to 72h from opening',t.due-t.t===72*3600000,1);
 t.due=now()-1000;ok('past deadline = late',tkLate(t),1);
 tkSet(t.id,'status','solved');ok('solved after deadline stays flagged late',tkLate(t)&&t.solvedAt,1);
 tkSet(t.id,'status','open');ok('re-opening clears solved time',!t.solvedAt&&!tkDone(t),1);
 tkNew();$('#f_title').value='Wrong price';_ok();const t2=S.tickets[1];tkSet(t2.id,'status','solved');ok('solved in time is not late',!tkLate(t2),1);
 tkFilter='late';go('desk');render();ok('overdue tab shows the late one only',(rows=>rows.length===1&&rows[0].includes('Rice was damaged'))([...document.querySelectorAll('tr[onclick]')].map(r=>r.textContent)),[...document.querySelectorAll('tr[onclick]')].map(r=>r.textContent.slice(0,30)));
 tkView(t.id);$('#tk_n').value='Called customer';tkNote(t.id);ok('note added',t.notes.at(-1).txt==='Called customer',1);closeM();
 tkSla();$('#f_low').value=0;msg='';_ok();ok('zero-hour deadline refused',/above 0/.test(msg),msg);closeM();
 tkSla();$('#f_normal').value=10;_ok();ok('deadline setting saved',tkHrs('normal')===10&&S.settings.slaHrs.normal===10,1);
 asRole('cashier','c');tkNew();ok('cashier cannot open tickets',/not allowed/.test(msg),msg);asRole('admin','adm');
 // ---- recruitment
 jobNew();$('#f_title').value='Store keeper';$('#f_dept').value='Warehouse';$('#f_open').value=1;_ok();const j=S.jobs[0];ok('job created',j&&j.status==='open',1);
 jobNew();$('#f_title').value='X';$('#f_open').value=0;msg='';_ok();ok('0 positions refused',/At least 1/.test(msg),msg);closeM();
 apNew();$('#f_name').value='Ada Obi';$('#f_phone').value='0803';_ok();apNew();$('#f_name').value='Bola Ade';$('#f_email').value='b@x.com';_ok();
 ok('two applicants in New',S.applicants.length===2&&S.applicants.every(a=>a.status==='new'),1);
 apNew();$('#f_name').value='Ada again';$('#f_phone').value='0803';msg='';_ok();ok('same phone same job refused',/already applied/.test(msg),msg);closeM();
 apNew();$('#f_name').value='No contact';msg='';_ok();ok('no contact refused',/phone number or an email/.test(msg),msg);closeM();
 const a=S.applicants[0],b=S.applicants[1];apMove(a.id,'interview');ok('moved to interview with history',a.status==='interview'&&a.hist.length===2,1);
 apMove(a.id,'offer');const n0=S.employees.length;apHire(a.id);$('#f_salary').value=150000;$('#f_start').value='2027-01-05';_ok();
 const e=S.employees.at(-1);ok('hiring creates the employee with job title and salary',S.employees.length===n0+1&&e.name==='Ada Obi'&&e.title==='Store keeper'&&e.salary===150000&&a.status==='hired'&&a.emp===e.id,e);
 ok('job closes when positions are filled',j.status==='closed',j.status);
 apMove(a.id,'rejected');ok('hired person cannot be moved',a.status==='hired'&&/already hired/.test(msg),msg);
 apMove(b.id,'rejected');ok('reject works',b.status==='rejected',1);
 hrTab='rec';go('hr');render();ok('recruitment tab renders pipeline',document.body.textContent.includes('Screening')&&document.body.textContent.includes('Ada Obi'),1);
 asRole('hr','h1');ok('HR officer can use recruitment',can('hr.manage')&&can('v:hr'),1);
 asRole('warehouse','w');jobNew();ok('warehouse cannot add jobs',/not allowed/.test(msg),msg);
 ok('books balance',S.journals.every(j=>r2(j.lines.reduce((t,l)=>t+l.dr-l.cr,0))===0),1);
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
