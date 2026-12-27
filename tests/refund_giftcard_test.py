import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.sales.length=0;S.returns.length=0;S.vouchers=S.vouchers||[];S.vouchers.length=0;S.settings.posSess=false;S.settings.refundAbove=0;
 const sh=locOf('shop');S.products.push({id:'A',sku:'SA',name:'Item A',category:'Food',uom:'pcs',barcode:'',cost:50,price:100,tax:0,reorder:0,packs:[],vendor:'',u:now()});
 mv('A',sh.id,100,'opening','T',50,'');asRoleF=0;
 S.vouchers.push({id:'V1x',kind:'coupon',code:'SAVE10',mode:'pct',val:10,minSpend:0,max:1,from:'',to:'',on:true,t:now(),u:now()});
 cart=[{p:'A',q:4,d:0}];payPOS();$('#cp_c').value='SAVE10';couponApply();$('#pt').value=360;_addPay();finishPOS();const s1=S.sales.at(-1);
 ok('sale with coupon, uses 1 of 1',s1.coupon==='SAVE10'&&vUses('SAVE10')===1,vUses('SAVE10'));
 cart=[{p:'A',q:1,d:0}];payPOS();$('#cp_c').value='SAVE10';couponApply();ok('coupon used up',coupon==='',msg);closeM();
 // partial return: coupon stays used
 retForm('sale',s1.id);$$('#rl input')[0].value=1;$('#rm').value='2300';_okRet();
 ok('partial return keeps the coupon use',vUses('SAVE10')===1,vUses('SAVE10'));
 const r1=S.returns.at(-1);const g1=S.vouchers.find(v=>v.credit);
 ok('store credit card issued for 90 (1 x 100 less 10% coupon)',g1&&g1.amt===90&&r1.giftCode===g1.code,g1&&g1.amt);
 ok('return journal Cr 2300 90',S.journals.some(j=>j.ref===r1.no&&j.lines.some(l=>l.acc==='2300'&&l.cr===90)),1);ok('shows the code',document.body.textContent.includes(g1.code),1);closeM();
 // rest of the return
 retForm('sale',s1.id);$$('#rl input')[0].value=3;$('#rm').value='1000';_okRet();
 ok('full return gives the coupon use back',s1.couponVoid===true&&vUses('SAVE10')===0,vUses('SAVE10'));
 cart=[{p:'A',q:1,d:0}];payPOS();$('#cp_c').value='SAVE10';couponApply();ok('coupon works again',coupon==='SAVE10',msg);closeM();coupon='';
 // spend store credit
 cart=[{p:'A',q:1,d:0}];payPOS();$('#pm').value='gift';$('#pg').value=g1.code;$('#pt').value=90;_addPay();$('#pm').value='cash';$('#pt').value=10;_addPay();finishPOS();
 ok('store credit spent on a sale',gBal(g1)===0&&S.sales.at(-1).method==='split',gBal(g1));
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
