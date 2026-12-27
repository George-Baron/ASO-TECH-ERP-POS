import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.bills.length=0;S.analytics=S.analytics||[];S.analytics.length=0;S.settings.posSess=false;S.settings.anBranch={};
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};asRole('admin','adm');
 anNew();$('#f_code').value='proj-a';$('#f_name').value='Lekki project';_ok();anNew();$('#f_code').value='PROJ-B';$('#f_name').value='Ikeja shop fit-out';_ok();
 const A=S.analytics.find(a=>a.code==='PROJ-A'),B2=S.analytics.find(a=>a.code==='PROJ-B');ok('two analytic accounts, code upper-cased',A&&B2,S.analytics.length);
 anNew();$('#f_code').value='PROJ-A';$('#f_name').value='dup';msg='';_ok();ok('duplicate code refused',/already used/.test(msg),msg);closeM();
 // expense tagged to A
 expForm();$('#f_acc').value='6000';$('#f_memo').value='Cement';$('#f_amt').value=1000;$('#f_vat').value=0;$('#f_an').value=A.id;$('#f_vendor').value='';$('#f_pay').value='1000';_ok();
 ok('expense line carries the tag',S.journals.some(j=>j.lines.some(l=>l.acc==='6000'&&l.dr===1000&&l.an===A.id)),1);
 // manual journal: income 5000 to B, expense 800 to B
 jeForm();$('#jm').value='Fit-out revenue';const ac=[...$$('.ja')[0].options].map(o=>o.value);
 $('.ja').value='1000';$('.jd').value=5000;$('.jc').value='';_addJ();const rows=$$('#jl tr');rows[1].querySelector('.ja').value='4000';rows[1].querySelector('.jc').value=5000;rows[1].querySelector('.jn').value=B2.id;_okJ();
 ok('manual journal line tagged B',S.journals.some(j=>j.lines.some(l=>l.acc==='4000'&&l.cr===5000&&l.an===B2.id)),msg);
 anFrom='';anTo='';let D=anData('','');const a=D.find(x=>x.id===A.id),b=D.find(x=>x.id===B2.id);
 ok('A: expense 1000, income 0, profit -1000',a&&a.exp===1000&&a.inc===0&&a.net===-1000,a);ok('B: income 5000, profit 5000',b&&b.inc===5000&&b.net===5000,b);
 // branch default
 anBranch(A.id);je('T','sale',[{acc:'1000',dr:300},{acc:'4000',cr:300}]);D=anData('','');ok('branch default tags P&L lines only',S.journals.at(-1).lines.find(l=>l.acc==='4000').an===A.id&&!S.journals.at(-1).lines.find(l=>l.acc==='1000').an,S.journals.at(-1).lines);
 je('T2','tagged line wins',[{acc:'1000',dr:100},{acc:'4000',cr:100,an:B2.id}]);ok('explicit tag beats the default',S.journals.at(-1).lines.find(l=>l.acc==='4000').an===B2.id,1);
 anBranch('');je('T3','x',[{acc:'1000',dr:50},{acc:'4000',cr:50}]);ok('default switched off: untagged',!S.journals.at(-1).lines.find(l=>l.acc==='4000').an,1);
 D=anData('','');const un=D.find(x=>x.id==='');ok('untagged group exists',!!un,D.map(x=>x.id));
 const tot=r2(D.reduce((t,x)=>t+x.inc,0));ok('totals across tags = total income in books',tot===r2(S.journals.reduce((t,j)=>t+j.lines.filter(l=>l.acc==='4000').reduce((u,l)=>u+l.cr-l.dr,0),0)),tot);
 ok('date filter excludes everything outside range',anData('2000-01-01','2000-01-02').length===0,1);
 // page and drill
 acct='ana';go('acct');render();ok('page renders tags',document.body.textContent.includes('Lekki project'),1);anView(A.id);ok('drill-down lists the cement line',document.body.textContent.includes('Cement')||document.body.textContent.includes('6000'),1);closeM();
 anDel(A.id);ok('account with postings cannot be deleted',!A.del&&/postings/.test(msg),msg);
 anNew(A.id);$('#f_off').value='1';_ok();ok('can be closed instead; closed hidden from pickers',A.off===true&&!anOpts().some(o=>o[0]===A.id),1);
 asRole('cashier','c1');anNew();ok('cashier cannot create',/not allowed/.test(msg),msg);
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
