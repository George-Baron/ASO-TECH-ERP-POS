import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.csess.length=0;S.counts.length=0;
 const sh=locOf('shop');const mkp=(id,c)=>S.products.push({id,sku:id,name:'N'+id,category:'c',uom:'pcs',barcode:'',cost:c||10,price:15,tax:0,reorder:0,packs:[],u:now()});
 mkp('A',10);mkp('B',10);mkp('C',10);mkp('D',100);
 const mvq=(p,q,type,date)=>{mv(p,sh.id,q,type||'opening','T',10,'');if(date)S.moves[S.moves.length-1].date=date};
 mvq('A',100);mvq('B',100);mvq('C',100);mvq('D',10);
 mvq('A',-50,'sale',addDays(today(),-5));mvq('B',-5,'sale',addDays(today(),-5));mvq('D',-1,'sale',addDays(today(),-5));
 const abc=abcMap();ok('ABC classes by sales value',abc.A==='A'&&abc.B==='B',abc);
 // blind count session
 csNew();$('#f_loc').value=sh.id;$('#f_mode').value='all';$('#f_blind').value='1';_ok();
 const c=S.csess[0];csOpen(c.id);ok('session created blind with frozen quantities',c&&c.blind&&c.lines.length===4&&c.lines.find(l=>l.p==='A').sys===50,c&&c.lines.map(l=>[l.p,l.sys]));
 ok('blind hides system quantity while counting',document.body.textContent.includes('hidden until you submit')&&![...document.querySelectorAll('th')].some(t=>t.textContent==='System'),1);
 const ln=p=>c.lines.findIndex(l=>l.p===p);
 _csSet(ln('A'),'48');_csSet(ln('B'),'95');_csSet(ln('C'),'100');_csSet(ln('D'),'8');
 try{_csSet(ln('D'),'-3')}catch(e){}ok('negative count refused',c.lines[ln('D')].cnt===8&&/positive/.test(msg),msg);
 // a sale during counting must survive the adjustment
 mvq('A',-2,'sale');
 _csSubmit();ok('submitted for review, differences now visible',c.status==='review'&&document.body.textContent.includes('Difference'),c.status);
 _csPost();ok('post refused without reasons',/reason/.test(msg)&&c.status==='review',msg);
 c.lines.forEach((l,i)=>{if(r3(l.cnt-l.sys)!==0)_csWhy(i,'miscount')});
 // recount request
 _csRecount(ln('B'),true);_csPost();ok('post refused while a recount is pending',/recount/.test(msg),msg);
 _csReopen();ok('recount sends line back and keeps history',c.status==='counting'&&c.lines[ln('B')].cnt===null&&c.lines[ln('B')].hist[0]===95,c.lines[ln('B')]);
 _csSet(ln('B'),'96');_csSubmit();c.lines.forEach((l,i)=>{if(r3(l.cnt-l.sys)!==0)_csWhy(i,'miscount')});
 // approval limit: differences >= 100 need a second person
 S.settings.countLimit=100;const me=U.id;c.lines.find(l=>l.p==='D').by=me;_csPost();ok('large difference must be posted by another person',/someone who did not count/.test(msg)&&c.status==='review',msg);
 S.settings.countLimit=0;
 const before=tot();_csPost();
 const after=tot();ok('posted: stock adjusted by (counted - frozen system), sale during count kept',c.status==='posted'&&after.A===46&&after.B===96&&after.C===100&&after.D===8,after);
 ok('A: 50 frozen, counted 48 -> -2; plus the -2 sale = 46',after.A===46,after.A);
 ok('journal for loss exists and books balance',S.journals.every(j=>j.lines.reduce((a,l)=>a+l.dr-l.cr,0)===0)&&S.journals.some(j=>j.lines.some(l=>l.acc==='5100'&&l.dr>0)),1);
 const L=ledgerCheck();ok('ledger check clean',!L.issues.some(i=>/Negative|differs|Unbalanced/.test(i.kind)),L.issues.map(i=>i.kind));
 const a=countAccuracy();ok('accuracy: 1 of 4 lines exact (C)',a.lines===4&&a.exact===1&&a.pct===25,a);
 // unlisted item and cancel
 csNew();$('#f_loc').value=sh.id;$('#f_mode').value='random';$('#f_n').value=2;$('#f_blind').value='0';_ok();const c2=S.csess[1];csOpen(c2.id);ok('random sample of 2 lines',c2.lines.length===2&&!c2.blind,c2.lines.length);
 mkp('E');window._csCur=c2.id;_csAdd();$('#f_p').value='E';$('#f_loc').value=sh.id;$('#f_cnt').value=3;_ok();ok('unlisted item added with system 0',c2.lines.some(l=>l.p==='E'&&l.sys===0&&l.cnt===3),1);
 _csCancel();ok('cancelled count changes nothing',c2.status==='cancelled'&&tot().E===undefined||tot().E===0||!tot().E,tot().E);
 // due by schedule: everything just counted is not due, E never counted is
 const due=dueItems();ok('counted items are not due; others are',!due.has('A')&&!due.has('D')&&due.has('E'),[...due]);
 // stock moved so adjustment would go negative is refused
 csNew();$('#f_loc').value=sh.id;$('#f_mode').value='all';$('#f_blind').value='0';_ok();const c3=S.csess[2];csOpen(c3.id);const i3=c3.lines.findIndex(l=>l.p==='C');_csSet(i3,'100');
 c3.lines.forEach((l,i)=>{if(l.p!=='C')_csSet(i,String(l.sys))});_csSet(c3.lines.findIndex(l=>l.p==='D'),'0');mvq('D',-7,'sale');_csSubmit();c3.lines.forEach((l,i)=>{if(r3(l.cnt-l.sys)!==0)_csWhy(i,'theft')});_csPost();ok('adjustment that would go below zero refused',/moved since/.test(msg)&&c3.status==='review',msg);
 invTab='count';go('stock');render();ok('counts tab renders',document.body.textContent.includes('Count accuracy')&&document.body.textContent.includes('New count'),1);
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
