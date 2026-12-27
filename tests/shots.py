import asyncio,sys,os
from playwright.async_api import async_playwright
SEED=r"""async()=>{
S.branches.forEach(b=>b.kind='warehouse');/* test seed: the legacy flow (receive, put away, sell) needs a warehouse branch */
const su=mkUser('Administrator','admin','admin','ALL','x');S.users.push(su);U=su;S.settings.posSess=false;S.settings.taxRate=7.5;
Object.assign(S.settings,{company:'ASO-TECH SERVICES',addr:'12 Market Road, Ikeja, Lagos',phone:'0801 234 5678',email:'sales@asotech.example',tin:'RC 1234567',footer:'Thank you for shopping with us'});
S.branches.push({id:'B2',code:'LAG',name:'Lagos Island Branch',kind:'warehouse',u:now()});[['RECEIVING BAY','receiving'],['SHOP FLOOR','shop']].forEach(([a,b])=>addLoc(S.locations,'B2',a,b));
const mkC=(id,n,t,ph,l)=>S.partners.push({id,name:n,type:t,phone:ph,email:'',disc:0,terms:30,limit:l||0,u:now()});
mkC('C1','Adebayo Stores','customer','08031112222',500000);mkC('C2','Grace Supermarket','customer','08053334444',800000);mkC('C3','Musa Traders','customer','08095556666',300000);mkC('V1','Prime Distributors Ltd','vendor','01 234 5600');mkC('V2','Sunrise Wholesale','vendor','01 234 5700');
const PR=[['SKU-1001','Premium Rice 50kg','Food',34000,'kg',['6001001'],10],['SKU-1002','Vegetable Oil 5L','Food',6200,'pcs',['6001002'],20],['SKU-1003','Granulated Sugar 1kg','Food',1450,'pcs',['6001003'],40],['SKU-1004','Spaghetti 500g','Food',650,'pcs',['6001004'],50],['SKU-1005','Tomato Paste 70g','Food',230,'pcs',['6001005'],100],['SKU-2001','Bath Soap 100g','Home',320,'pcs',['6002001'],60],['SKU-2002','Detergent 1kg','Home',1350,'pcs',['6002002'],30],['SKU-2003','Toothpaste 120g','Home',690,'pcs',['6002003'],40],['SKU-3001','Bottled Water 75cl','Drinks',130,'pcs',['6003001'],200],['SKU-3002','Malt Drink 33cl','Drinks',390,'pcs',['6003002'],100],['SKU-3003','Orange Juice 1L','Drinks',980,'pcs',['6003003'],30],['SKU-4001','Notebook A5','Office',420,'pcs',['6004001'],40]];
PR.forEach(([sku,name,cat,cost,uom,bc,ro],i)=>{const id='P'+(i+1),mk=name.includes('Rice')?18:name.includes('Water')||name.includes('Malt')?35:28,price=mkPrice(cost,1,mk);
 const packs=cost<2000&&!name.includes('Rice')?[{n:6,mk:mk-6,price:mkPrice(cost,6,mk-6)},{n:12,mk:mk-10,price:mkPrice(cost,12,mk-10)}]:[];
 S.products.push({id,sku,name,category:cat,uom,barcode:bc[0],cost,mk,price,tax:cat==='Food'&&name!=='Tomato Paste 70g'?0:7.5,reorder:ro,packs,u:now()})});
// purchases
const mkPO=(vid,ids,qty,status)=>{const o={id:nid('PO'),no:nextNo('PO'),branchId:cur(),date:addDays(today(),-25),t:now(),vendorId:vid,lines:ids.map(p=>({p,q:qty,c:prod(p).cost,d:0,rec:0,billed:0})),status:status||'confirmed',u:now()};S.po.push(o);return o};
const o1=mkPO('V1',['P1','P2','P3','P4','P5','P6'],400),o2=mkPO('V2',['P7','P8','P9','P10','P11','P12'],400);
[o1,o2].forEach(o=>postReceipt(o,o.lines.map(l=>({l,n:l.q,parts:[{lot:'',q:l.q}]}))));
const o3=mkPO('V1',['P1','P3'],200);o3.date=addDays(today(),-1);
S.products.forEach(p=>postTransfer(p.id,locOf('receiving').id,locOf('shop').id,300,''));
// POS sales over 20 days
const rnd=(()=>{let x=7;return()=>{x=(x*9301+49297)%233280;return x/233280}})();
const sale=(c,custId,d)=>{const j0=S.journals.length,m0=S.moves.length;cart=c;cust=custId||'';pays=[];payModal();finishPOS();closeM();const s=S.sales.at(-1);if(!s)return;s.date=d;S.journals.slice(j0).forEach(j=>j.date=d);S.moves.slice(m0).forEach(m=>{if(m.date)m.date=d})};
for(let i=0;i<36;i++){const d=addDays(today(),-(i%20)),n=1+Math.floor(rnd()*3),c=[];for(let k=0;k<n;k++){const p=S.products[Math.floor(rnd()*S.products.length)];if(!c.some(x=>x.p===p.id))c.push({p:p.id,q:1+Math.floor(rnd()*4),d:0,n:0})}sale(c,i%7===0?'C2':'',d)}
sale([{p:'P6',q:2,d:0,n:6},{p:'P3',q:1,d:0,n:12}],'C1',addDays(today(),0));
// backend deliveries
const dEl=(no,cu,dt,lines,pay)=>{const d={id:'DO'+no,no:'DO-'+no,branchId:cur(),date:dt,t:now(),custId:cu,x:{},lines:lines.map(l=>({...l,cost:prod(l.p).cost,tr:prod(l.p).tax})),picks:[],status:'delivered',u:now()};S.dos.push(d);
 const net=r2(lines.reduce((a,l)=>a+l.q*l.price*(1-(l.d||0)/100),0)),tax=r2(lines.reduce((a,l)=>a+l.q*l.price*(1-(l.d||0)/100)*prod(l.p).tax/100,0));
 const iv={id:'IN'+no,no:'INV-'+no,branchId:cur(),doId:d.id,custId:cu,date:dt,t:now(),net,tax,total:r2(net+tax),lines:d.lines.map(l=>({p:l.p,q:l.q,price:l.price,d:l.d||0,tr:l.tr})),u:now()};S.invoices.push(iv);
 je(iv.no,'Sales invoice',[{acc:'1100',dr:iv.total},{acc:'4000',cr:net},{acc:'2200',cr:tax}],{date:dt});je(d.no,'Cost of goods',[{acc:'5000',dr:r2(lines.reduce((a,l)=>a+l.q*prod(l.p).cost,0))},{acc:'1200',cr:r2(lines.reduce((a,l)=>a+l.q*prod(l.p).cost,0))}],{date:dt});
 lines.forEach(l=>mv(l.p,locOf('shop').id,-l.q,'out',d.no,prod(l.p).cost,''));
 if(pay){S.payments.push({id:nid('PY'),kind:'inv',doc:iv.id,amt:pay,acc:'1010',date:dt,t:now(),branchId:cur()});je('Pay '+iv.no,'Receipt',[{acc:'1010',dr:pay},{acc:'1100',cr:pay}],{date:dt})}};
dEl('0001','C2',addDays(today(),-12),[{p:'P1',q:10,price:40000,d:0},{p:'P2',q:20,price:7300,d:3}],200000);dEl('0002','C1',addDays(today(),-6),[{p:'P3',q:60,price:1700,d:0},{p:'P4',q:80,price:780,d:0}],0);dEl('0003','C3',addDays(today(),-2),[{p:'P9',q:120,price:170,d:5},{p:'P10',q:100,price:520,d:0}],60000);
// quotes
const Q=(cu,st,days,lines)=>S.quotes.push({id:nid('Q'),no:nextNo('QUO'),branchId:cur(),date:addDays(today(),-days),t:now(),custId:cu,valid:addDays(today(),14-days),lines:lines.map(l=>({...l,tr:prod(l.p).tax})),status:st,u:now()});
Q('C2','sent',2,[{p:'P1',q:20,price:40000,d:2},{p:'P2',q:30,price:7300,d:0}]);Q('C3','accepted',5,[{p:'P7',q:50,price:1600,d:0}]);Q('C1','draft',0,[{p:'P11',q:40,price:1180,d:0},{p:'P12',q:60,price:520,d:0}]);Q('C2','declined',9,[{p:'P3',q:100,price:1700,d:0}]);
// returns, expenses
const s0=S.sales[2];retForm('sale',s0.id);$$('#rl input')[0].value=1;document.querySelector('#rr').value='Damaged pack';window._okRet();closeM();
const EX=[['6010','Shop rent - December',180000,0,'V2','1000'],['6030','Electricity and generator fuel',64000,0,'','1000'],['6040','Delivery van fuel',38000,0,'','1000'],['6060','Radio advert',45000,7.5,'V1','']];
EX.forEach(([acc,memo,amt,vat,v,pay],i)=>{expForm();$('#f_date').value=addDays(today(),-i*4-1);$('#f_acc').value=acc;$('#f_memo').value=memo;$('#f_amt').value=amt;$('#f_vat').value=vat;$('#f_vendor').value=v;$('#f_pay').value=pay;_ok()});
// transfer
xfNew();$('#xf_p').value='P3';$('#xf_l').value=locOf('shop').id;$('#xf_q').value=48;xfAdd();$('#xf_p').value='P9';$('#xf_q').value=120;xfAdd();xfSend();
return {sales:S.sales.length,inv:S.invoices.length,bills:S.bills.length,xf:S.xfers.length,journals:S.journals.length}}"""
async def main():
    out=sys.argv[1];os.makedirs(out,exist_ok=True)
    async with async_playwright() as pw:
        b=await pw.chromium.launch();pg=await b.new_page(viewport={'width':1440,'height':900},device_scale_factor=1)
        pg.on('dialog',lambda d:asyncio.ensure_future(d.accept()))
        async def r(route):
            u=route.request.url
            if u.startswith('file:') and not u.endswith('config.js'): await route.continue_()
            else: await route.abort()
        await pg.route('**/*',r);errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('file:///home/claude/work/index.html');await pg.wait_for_timeout(1500)
        print(await pg.evaluate(SEED));print('errors',errs)
        shots=[('01-dashboard',"page='dash'"),('02-pos',"page='pos';cart=[{p:'P1',q:1,d:0,n:0},{p:'P6',q:2,d:0,n:6},{p:'P9',q:12,d:0,n:0}];cust='C1'"),('03-sales-by-product',"page='sales';slView='prod';slF=addDays(today(),-30);slT=today()"),('04-sales-every-line',"page='sales';slView='line';slF=addDays(today(),-30);slT=today()"),
         ('05-purchases',"page='po';ptab='orders'"),('06-inventory-stock',"page='stock';invTab='stock'"),('07-inventory-branch-transfers',"page='stock';invTab='xfer'"),('08-inventory-pricing',"page='stock';invTab='price'"),('09-deliveries',"page='dos'"),('10-quotations',"page='quotes'"),('11-returns',"page='ret'"),('12-products',"page='prods'"),('13-contacts',"page='partners'"),
         ('14-accounting-profit-and-loss',"page='acct';acct='pl'"),('15-accounting-trial-balance',"page='acct';acct='tb'"),('16-accounting-expenses',"page='acct';acct='exp'"),('17-accounting-statements',"page='acct';acct='stmt';stP='C2';stF='';stT=''"),('18-accounting-ledger',"page='acct';acct='led';ledA='1000'"),('19-studio',"page='studio'"),('20-settings',"page='set'")]
        for n,js in shots:
            await pg.evaluate("()=>{"+js+";render();document.querySelector('main')&&(document.querySelector('main').scrollTop=0);window.scrollTo(0,0)}");await pg.wait_for_timeout(250)
            await pg.screenshot(path=f'{out}/{n}.png');print('shot',n)
        print('errors',errs);await b.close()
asyncio.run(main())
