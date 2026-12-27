import asyncio,json,re
from playwright.async_api import async_playwright
src=open('shots.py').read()
SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));let msg='';window.alert=m=>{msg=m};window.confirm=()=>true;
 // fake Supabase: tables in memory, the same rules as the SQL
 const DB={web_products:[],web_orders:[],web_config:[{id:1,enabled:true,delivery_fee:500,free_over:0,max_per_hour:300}]};const calls=[];
 const fake={from(t){const st={t,rows:null,f:[],ord:null,lim:null,upd:null,single:false};
   const run=()=>{let r=DB[t].filter(x=>st.f.every(([k,v])=>x[k]===v));if(st.upd){r.forEach(x=>Object.assign(x,st.upd));return{data:r,error:null}}if(st.single)return{data:JSON.parse(JSON.stringify(r[0])),error:null};return{data:JSON.parse(JSON.stringify(r)),error:null}};
   const q={select(){return q},order(){return q},limit(){return q},eq(k,v){st.f.push([k,v]);return q},single(){st.single=true;return q},update(u){st.upd=u;return q},
    upsert(rows){calls.push(['upsert',rows.length]);rows.forEach(r=>{const i=DB[t].findIndex(x=>x.id===r.id);if(i>=0)Object.assign(DB[t][i],r);else DB[t].push({...r})});return Promise.resolve({data:null,error:null})},
    then(a,b){return Promise.resolve(run()).then(a,b)}};return q},
  async rpc(n,a){calls.push([n,a]);if(n==='web_open_qty'){const m={};DB.web_orders.filter(o=>o.status==='new').forEach(o=>o.items.forEach(i=>m[i.p]=(m[i.p]||0)+i.q));return{data:Object.entries(m).map(([p,q])=>({p,q})),error:null}}
   if(n==='web_set_status'){const o=DB.web_orders.find(x=>x.id===a.oid);const okk=(o.status==='new'&&['confirmed','cancelled'].includes(a.st))||(o.status==='confirmed'&&['packed','out','delivered','cancelled'].includes(a.st))||(o.status==='packed'&&['out','delivered','cancelled'].includes(a.st))||(o.status==='out'&&a.st==='delivered');if(!okk)return{data:null,error:{message:'An order that is '+o.status+' cannot become '+a.st+'.'}};o.status=a.st;if(a.do_no)o.erp_do=a.do_no;return{data:null,error:null}}
   return{data:null,error:{message:'unknown'}}}};
 window.webSB=()=>fake;
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.dos.length=0;S.invoices.length=0;S.payments.length=0;S.recalls=S.recalls||[];
 const sh=locOf('shop');S.products.push({id:'A',sku:'A',name:'NA',category:'Food',sub:'',uom:'pcs',barcode:'',cost:5,price:100,tax:0,reorder:0,packs:[],img:'',u:now(),webShow:true});
 mv('A',sh.id,50,'opening','T',5,'');const dis=locOf('dispatch');
 // 1 recalled lot cannot be received
 S.recalls.push({id:'RC',no:'RCL-1',status:'open',p:'A',lots:['L1'],del:false});
 let e='';try{postReceipt({no:'PO1',vendorId:'V'},[{l:{p:'A',q:5,rec:0,c:5,price:5,d:0},n:5,parts:[{lot:'L1',q:5}]}])}catch(x){e=x.message}
 ok('receiving a recalled lot is refused before anything posts',/open recall/.test(e)&&S.moves.length===1,e);
 S.recalls[0].status='closed';e='';try{postReceipt({no:'PO1',vendorId:'V'},[{l:{p:'A',q:5,rec:0,c:5,price:5,d:0},n:5,parts:[{lot:'L1',q:5}]}])}catch(x){e=x.message}
 ok('after the recall is closed the lot is no longer blocked',!recallHit('A','L1'),1);
 // 2 delivery fee and card payment
 mv('A',dis.id,10,'load','DO-W',5,'');
 const d={id:'DW',no:'DO-W',branchId:cur(),date:today(),custId:'P_walkin',lines:[{p:'A',q:10,price:100,d:0}],picks:[{p:'A',q:10,loc:dis.id,lot:''}],status:'loaded',webNo:'W-1',webPaid:'PSK_123',webFee:500,webAmt:1500,u:now()};S.dos.push(d);
 deliver('DW');const inv=S.invoices.at(-1);
 ok('invoice = goods 1000 + fee 500 = 1500',inv.net===1000&&inv.fee===500&&inv.total===1500,[inv.net,inv.fee,inv.total]);
 const j=S.journals.find(x=>x.ref===inv.no&&x.lines.some(l=>l.acc==='4030'));ok('fee booked to 4030 Delivery Fees',j&&j.lines.find(l=>l.acc==='4030').cr===500,j&&j.lines);
 ok('card payment recorded: 1500 to bank, invoice fully paid',S.payments.some(p=>p.doc===inv.id&&p.amt===1500&&p.acc==='1010')&&invDue(inv)===0,invDue(inv));
 ok('bank (1010) debited 1500, receivable nets to 0',(bal()['1010']||0)===1500&&Math.abs(bal()['1100']||0)===0,[bal()['1010'],bal()['1100']]);
 // pay later, no fee: old behaviour unchanged
 mv('A',dis.id,2,'load','DO-N',5,'');const d2={id:'DN',no:'DO-N',branchId:cur(),date:today(),custId:'P_walkin',lines:[{p:'A',q:2,price:100,d:0}],picks:[{p:'A',q:2,loc:dis.id,lot:''}],status:'loaded',u:now()};S.dos.push(d2);deliver('DN');const i2=S.invoices.at(-1);
 ok('ordinary delivery: no fee, no payment, owed 200',i2.total===200&&!i2.fee&&invDue(i2)===200&&S.payments.length===1,[i2.total,invDue(i2)]);
 ok('books balance',S.journals.every(j=>r2(j.lines.reduce((a,l)=>a+l.dr-l.cr,0))===0),1);
 // 3 price rules online
 const WP={web_products:[]};window.webSB=()=>({async rpc(){return{data:[],error:null}},from(){return{upsert(rows){rows.forEach(r=>{const i=WP.web_products.findIndex(x=>x.id===r.id);if(i>=0)Object.assign(WP.web_products[i],r);else WP.web_products.push({...r})});return Promise.resolve({data:null,error:null})}}}});
 await webPublish();ok('no rule: online price 100',WP.web_products[0].price===100,WP.web_products[0].price);
 S.prules=S.prules||[];S.prules.push({id:'PR1',name:'10 off',scope:'prod',key:'A',kind:'pct',val:10,minQ:1,cust:'',from:'',to:'',on:true,u:now()});
 await webPublish();ok('10% price rule: online price 90',WP.web_products[0].price===90,WP.web_products[0].price);
 S.prules[0].minQ=5;await webPublish();ok('rule needing 5 units does not apply to a single item online',WP.web_products[0].price===100,WP.web_products[0].price);
 S.prules[0].minQ=1;S.prules[0].cust='SOMEONE';await webPublish();ok('customer-only rule not applied online',WP.web_products[0].price===100,WP.web_products[0].price);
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
