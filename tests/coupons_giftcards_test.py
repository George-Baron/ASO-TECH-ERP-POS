import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.sales.length=0;S.vouchers=S.vouchers||[];S.vouchers.length=0;S.settings.posSess=false;
 const sh=locOf('shop');S.products.push({id:'A',sku:'SA',name:'Item A',category:'Food',uom:'pcs',barcode:'',cost:50,price:100,tax:0,reorder:0,packs:[],vendor:'',u:now()});
 mv('A',sh.id,100,'opening','T',50,'');
 const me=U;const asRole=(r,id)=>{U={...me,role:r,id:id||me.id,name:r}};
 const sell=(n)=>{cart=[{p:'A',q:n,d:0}];disc=0;cust='';coupon='';payPOS();};
 const val=id=>$(id).value;
 asRole('admin','adm');
 vouchNew();$('#f_code').value='save10';$('#f_mode').value='pct';$('#f_val').value=10;$('#f_minSpend').value=200;$('#f_max').value=2;_ok();
 ok('coupon created, code upper-cased',S.vouchers.length===1&&S.vouchers[0].code==='SAVE10',S.vouchers[0]);
 vouchNew();$('#f_code').value='SAVE10';$('#f_val').value=5;msg='';_ok();ok('duplicate code refused',/already exists/.test(msg),msg);closeM();
 vouchNew();$('#f_code').value='ab';msg='';_ok();ok('bad code refused',/3 to 20/.test(msg),msg);closeM();
 vouchNew();$('#f_code').value='FIVE';$('#f_mode').value='amt';$('#f_val').value=30;_ok();
 giftNew();$('#f_amt').value=500;$('#f_pay').value='1000';_ok();const g=S.vouchers.find(v=>v.kind==='gift');
 ok('gift card issued with code and books: Dr cash, Cr 2300',g&&/^GC-/.test(g.code)&&S.journals.some(j=>j.ref===g.code&&j.lines.some(l=>l.acc==='2300'&&l.cr===500)&&j.lines.some(l=>l.acc==='1000'&&l.dr===500)),g&&g.code);closeM();
 ok('gift balance 500',gBal(g)===500,gBal(g));
 // coupon: 1 item = 100 < minSpend 200
 sell(1);$('#cp_c').value='SAVE10';couponApply();ok('below minimum spend refused',coupon===''&&/Spend at least/.test(msg),msg);
 closeM();sell(4);$('#cp_c').value='save10';couponApply();let c=calc();ok('10% coupon on 400 = 40 off, total 360',coupon==='SAVE10'&&c.cp===40&&c.total===360,[coupon,c.cp,c.total]);
 $('#pt').value=360;_addPay();finishPOS();const s1=S.sales.at(-1);
 ok('sale stores coupon, discount booked to 4010, total 360',s1.coupon==='SAVE10'&&s1.couponAmt===40&&s1.total===360&&S.journals.some(j=>j.ref===s1.no&&j.lines.some(l=>l.acc==='4010'&&l.dr===40)),[s1.total]);
 ok('coupon cleared after sale',coupon==='',coupon);
 ok('stock reduced by 4',S.moves.filter(m=>m.ref===s1.no).reduce((a,m)=>a+m.q,0)===-4,1);
 ok('use count 1',vUses('SAVE10')===1,vUses('SAVE10'));
 sell(4);$('#cp_c').value='SAVE10';couponApply();$('#pt').value=360;_addPay();finishPOS();ok('second use ok',vUses('SAVE10')===2,vUses('SAVE10'));
 sell(4);$('#cp_c').value='SAVE10';couponApply();ok('third use refused (max 2)',coupon===''&&/used up/.test(msg),msg);closeM();
 sell(2);$('#cp_c').value='FIVE';couponApply();c=calc();ok('fixed 30 off 200 = 170',c.cp===30&&c.total===170,[c.cp,c.total]);closeM();
 sell(2);$('#cp_c').value='NOPE';couponApply();ok('unknown coupon refused',/No such/.test(msg),msg);closeM();
 asRole('admin','adm');vouchToggle(S.vouchers.find(v=>v.code==='FIVE').id);sell(2);$('#cp_c').value='FIVE';couponApply();ok('switched-off coupon refused',/switched off/.test(msg),msg);closeM();
 // gift card payment
 sell(3);$('#pm').value='gift';$('#pg').value='BAD';$('#pt').value=300;_addPay();ok('bad gift code refused',/No such gift/.test(msg)&&!pays.length,msg);
 $('#pg').value=g.code.toLowerCase();$('#pt').value=300;_addPay();ok('gift payment added (case-insensitive)',pays.length===1&&pays[0].m==='gift'&&pays[0].amt===300,pays);
 $('#pm').value='cash';$('#pt').value=0;finishPOS();ok('fully paid by gift: finish works',S.sales.at(-1).total===300&&S.sales.at(-1).gifts[0].amt===300,S.sales.at(-1).gifts);
 const s2=S.sales.at(-1);ok('gift journal Dr 2300 300, books balance',S.journals.some(j=>j.ref===s2.no&&j.lines.some(l=>l.acc==='2300'&&l.dr===300))&&S.journals.every(j=>r2(j.lines.reduce((a,l)=>a+l.dr-l.cr,0))===0),1);
 ok('gift balance now 200',gBal(g)===200,gBal(g));
 ok('gift liability account = 200',Math.abs(bal()['2300']||0)===200,bal()['2300']);
 // split: gift 200 + cash 100 on a 300 sale
 sell(3);$('#pm').value='gift';$('#pg').value=g.code;$('#pt').value=250;_addPay();ok('over-balance gift payment refused',/only/.test(msg)&&!pays.length,msg);
 $('#pt').value=200;_addPay();$('#pm').value='cash';$('#pt').value=100;_addPay();finishPOS();const s3=S.sales.at(-1);
 ok('split gift 200 + cash 100',s3.method==='split'&&gBal(g)===0&&S.journals.some(j=>j.ref===s3.no&&j.lines.some(l=>l.acc==='1000'&&l.dr===100)&&j.lines.some(l=>l.acc==='2300'&&l.dr===200)),[s3.method,gBal(g)]);
 sell(1);$('#pm').value='gift';$('#pg').value=g.code;$('#pt').value=100;_addPay();ok('empty card refused',/no balance/.test(msg),msg);closeM();
 // coupon + gift together
 sell(4);$('#cp_c').value='SAVE10';couponApply();ok('coupon on 3rd use after used up still refused',coupon==='',coupon);closeM();
 // page
 asRole('admin','adm');go('vouch');render();ok('vouchers page renders',document.body.textContent.includes('Coupons and gift cards')&&document.body.textContent.includes(g.code),1);
 vouchView(g.id);ok('history shows sales',document.body.textContent.includes(s2.no),1);closeM();
 asRole('cashier','c1');ok('cashier has no vouchers page',!can('v:vouch'),1);ok('cashier cannot create coupon',(vouchNew(),/not allowed/.test(msg)),msg);
 asRole('manager','m1');ok('manager has vouchers page',can('v:vouch'),1);
 ok('books balance',S.journals.every(j=>r2(j.lines.reduce((a,l)=>a+l.dr-l.cr,0))===0),1);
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
