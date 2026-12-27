import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.jobs.length=0;S.applicants.length=0;S.rlinks=S.rlinks||[];S.rlinks.length=0;
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 jobNew();$('#f_title').value='Cashier';$('#f_open').value=2;_ok();const j=S.jobs[0];
 jobLinkNew(j.id);$('#f_label').value='Facebook';$('#f_max').value=0;_ok();await new Promise(r=>setTimeout(r,20));
 const L=S.rlinks[0];ok('apply link made, 32 hex token',L&&L.kind==='apply'&&/^[0-9a-f]{32}$/.test(L.tok)&&L.job===j.id,L&&L.tok);
 ok('url points at apply.html',/apply\.html\?t=[0-9a-f]{32}$/.test(rlUrl(L)),rlUrl(L));
 ok('link dialog shows the url',!!document.querySelector('#rl_u')&&document.querySelector('#rl_u').value===rlUrl(L),1);closeM();
 jobLinkNew(j.id);$('#f_exp').value='2020-01-01';msg='';_ok();ok('past end date refused',/past/.test(msg),msg);closeM();
 jobLinkNew(j.id);$('#f_max').value=-1;msg='';_ok();ok('negative max refused',/negative/.test(msg),msg);closeM();
 ok('two links not created by failures',S.rlinks.length===1,S.rlinks.length);
 rlOff(L.id);ok('turn off',L.off&&!rlLive(L),1);rlOff(L.id);ok('turn on',!L.off&&rlLive(L),1);
 const L2={...L,id:'x',tok:'a'.repeat(32),exp:'2020-01-01'};ok('expired link not live',!rlLive(L2),1);
 // web applicant arrives (as the database function would write it)
 const a={id:'AP_W1',job:j.id,name:'Chidi Eze',phone:'0802',email:'c@x.com',status:'new',web:true,linkTok:L.tok,docs:[{label:'CV',name:'cv.pdf',path:L.tok+'/abc/cv.pdf'}],hist:[{t:now(),by:'web',txt:'Applied online'}],u:now()};S.applicants.push(a);
 ok('uses counted',rlUses(L)===1,rlUses(L));
 hrTab='rec';go('hr');render();ok('card shows online tag',document.body.textContent.includes('Chidi Eze')&&document.body.textContent.includes('online'),1);
 ok('stage list has Final documents between Offer and Hired',RC_ST.map(x=>x[0]).join()==='new,screen,interview,offer,onboarding,hired,rejected',1);
 apView(a.id);ok('view lists the CV with Open',document.body.textContent.includes('cv.pdf')&&!!document.querySelector('button[onclick^="rcOpen"]'),1);closeM();
 msg='';await rcOpen(a.docs[0].path);ok('offline open explains',/online/.test(msg),msg);
 // final documents
 apMove(a.id,'offer');ok('offer button shows',(go('hr'),render(),document.body.textContent.includes('Final documents link')),1);
 apOnboard(a.id);ok('default documents prefilled',$('#f_docs').value.split('\n').length===4,$('#f_docs').value);
 $('#f_docs').value='  ';msg='';_ok();ok('empty list refused',/at least one/i.test(msg),msg);
 $('#f_docs').value='ID\nPhoto\nID';_ok();await new Promise(r=>setTimeout(r,20));
 const O=S.rlinks.find(l=>l.kind==='onboard');ok('onboard link, deduped docs, applicant moved',O&&O.docs.length===2&&O.applicant===a.id&&a.status==='onboarding'&&/^[0-9a-f]{32}$/.test(O.tok),O);closeM();
 apOnboard(a.id);$('#f_docs').value='Passport';_ok();await new Promise(r=>setTimeout(r,20));closeM();
 ok('new link switches off the old one',O.off===true&&S.rlinks.filter(l=>l.kind==='onboard'&&!l.off).length===1,1);
 a.status='offer';apMove(a.id,'onboarding');ok('moving to onboarding when not received opens link form',!!$('#f_docs'),1);closeM();
 // submission arrives
 a.onboard={dob:'1990-01-01',address:'5 Lagos Rd',nokName:'Ngozi',nokPhone:'0803',bank:'GTB',acct:'0123456789',phone:'0802',email:'c@x.com',files:[{label:'Passport',name:'p.pdf',path:'t/x/p.pdf'}],at:now()};a.onboardDone=true;
 apView(a.id);ok('view shows details and files',/5 Lagos Rd/.test(document.body.textContent)&&/Ngozi/.test(document.body.textContent)&&/p\.pdf/.test(document.body.textContent),1);closeM();
 go('hr');render();ok('documents received tag',document.body.textContent.includes('documents received'),1);
 apOnboard(a.id);ok('no second link after receipt',/already sent/.test(msg),msg);
 const n0=S.employees.length;apHire(a.id);$('#f_salary').value=90000;$('#f_start').value='2027-02-01';_ok();
 const e=S.employees.at(-1);ok('hire prefills from submitted details',S.employees.length===n0+1&&e.address==='5 Lagos Rd'&&e.kin==='Ngozi'&&e.acct==='0123456789'&&e.dob==='1990-01-01'&&a.status==='hired',e);
 // hire without docs asks
 const b={id:'AP2',job:j.id,name:'Dayo',phone:'0900',status:'offer',hist:[],u:now()};S.applicants.push(b);let asked=0;window.confirm=()=>{asked++;return false};apHire(b.id);ok('hire without documents asks and can stop',asked===1&&b.status==='offer',1);
 window.confirm=()=>true;
 asRole('cashier','c');jobLinkNew(j.id);ok('cashier cannot make links',/not allowed/.test(msg),msg);
 asRole('hr','h');ok('hr can',can('hr.manage'),1);asRole('admin','adm');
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
