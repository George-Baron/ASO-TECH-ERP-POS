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
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.dos.length=0;
 const sh=locOf('shop');const mkp=(id,price)=>S.products.push({id,sku:id,name:'N'+id,category:'Food',sub:'Rice',uom:'pcs',barcode:'',cost:5,price,tax:0,reorder:0,packs:[],img:'https://x.test/a.jpg',u:now()});
 mkp('A',100);mkp('B',50);mkp('C',20);
 mv('A',sh.id,20,'opening','T',5,'');mv('B',sh.id,5,'opening','T',5,'');mv('C',sh.id,9,'opening','T',5,'');
 // a draft DO reserves 3 of A
 S.dos.push({id:'DOX',no:'DO-X',branchId:cur(),status:'draft',lines:[{p:'A',q:3,price:100,d:0}],picks:[],u:now()});
 const av=webAvail(cur());ok('web availability = stock minus draft delivery orders (A 17)',av.A===17&&av.B===5,av);
 S.products[0].webShow=true;S.products[1].webShow=true;
 await webPublish();ok('publish sends ticked products only, with stock and price',DB.web_products.length===2&&DB.web_products.find(p=>p.id==='A').stock===17&&DB.web_products.find(p=>p.id==='A').price===100&&!DB.web_products.find(p=>p.id==='C'),DB.web_products.map(p=>[p.id,p.stock]));
 ok('no cost or supplier is sent',!DB.web_products.some(p=>'cost' in p||'vendor' in p),Object.keys(DB.web_products[0]));
 // an unconfirmed web order is subtracted on the next publish
 DB.web_orders.push({id:'W1',order_no:'WEB-000001',status:'new',customer_name:'Ada Obi',phone:'0803 123 4567',email:'',address:'12 Marina Road',city:'Lagos',note:'',items:[{p:'A',name:'NA',q:4,price:100},{p:'B',name:'NB',q:1,price:50}],subtotal:450,delivery_fee:500,total:950,pay_method:'paystack',pay_status:'paid',pay_ref:'REF9',erp_do:'',created_at:new Date().toISOString()});
 await webPublish();ok('open web orders are taken off the web stock (A 13, B 4)',DB.web_products.find(p=>p.id==='A').stock===13&&DB.web_products.find(p=>p.id==='B').stock===4,DB.web_products.map(p=>[p.id,p.stock]));
 // unticking hides it
 S.products[1].webShow=false;await webPublish();ok('unticked product is hidden, not deleted',DB.web_products.find(p=>p.id==='B').visible===false&&DB.web_products.find(p=>p.id==='B').stock===0,DB.web_products.find(p=>p.id==='B'));
 // confirm
 await webLoad();const dos0=S.dos.length,pt0=S.partners.length;await webConfirm('W1');
 const d=S.dos.at(-1);ok('confirm creates a draft DO with web prices and web ref',S.dos.length===dos0+1&&d.status==='draft'&&d.webNo==='WEB-000001'&&d.lines.length===2&&d.lines[0].price===100&&d.lines[0].q===4,d);
 ok('new customer created from the phone number',S.partners.length===pt0+1&&S.partners.at(-1).phone==='0803 123 4567'&&d.custId===S.partners.at(-1).id,S.partners.at(-1));
 ok('web order now confirmed and linked to the DO',DB.web_orders[0].status==='confirmed'&&DB.web_orders[0].erp_do===d.no,DB.web_orders[0].erp_do);
 ok('card payment flagged on the DO',d.webPaid==='REF9'&&/do not collect/i.test(msg),msg);
 await webConfirm('W1');ok('cannot confirm twice',S.dos.length===dos0+1,S.dos.length);
 // same phone, different formatting -> same customer
 DB.web_orders.push({id:'W2',order_no:'WEB-000002',status:'new',customer_name:'Ada O.',phone:'+234 803 123 4567',email:'',address:'Other',city:'',note:'',items:[{p:'C',name:'NC',q:1,price:20}],subtotal:20,delivery_fee:500,total:520,pay_method:'cod',pay_status:'unpaid',pay_ref:'',erp_do:'',created_at:new Date().toISOString()});
 await webLoad();const pc=S.partners.length;await webConfirm('W2');ok('repeat customer matched by phone, not duplicated',S.partners.length===pc&&S.dos.at(-1).custId===d.custId,S.partners.length-pc);
 // a failing server leaves the ERP untouched
 DB.web_orders.push({id:'W3',order_no:'WEB-000003',status:'cancelled',customer_name:'X Y',phone:'08100000000',email:'',address:'a b c d e',city:'',note:'',items:[{p:'C',name:'NC',q:1,price:20}],subtotal:20,delivery_fee:0,total:20,pay_method:'cod',pay_status:'unpaid',pay_ref:'',erp_do:'',created_at:new Date().toISOString()});
 await webLoad();const dn=S.dos.length,pn_=S.partners.length;DB.web_orders.find(o=>o.id==='W3').status='new';await webLoad();DB.web_orders.find(o=>o.id==='W3').status='cancelled';await webConfirm('W3');
 ok('server refusal rolls back the DO and the new customer',S.dos.length===dn&&S.partners.length===pn_&&/cannot become/.test(msg),[S.dos.length-dn,S.partners.length-pn_,msg]);
 // cancel returns it
 DB.web_orders.push({id:'W4',order_no:'WEB-000004',status:'new',customer_name:'Z Z',phone:'08122222222',email:'',address:'a b c d e',city:'',note:'',items:[{p:'C',name:'NC',q:2,price:20}],subtotal:40,delivery_fee:0,total:40,pay_method:'cod',pay_status:'unpaid',pay_ref:'',erp_do:'',created_at:new Date().toISOString()});
 await webLoad();await webCancel('W4');ok('web order cancelled',DB.web_orders.find(o=>o.id==='W4').status==='cancelled',1);
 // product missing in ERP
 DB.web_orders.push({id:'W5',order_no:'WEB-000005',status:'new',customer_name:'Z Z',phone:'08122222222',email:'',address:'a b c d e',city:'',note:'',items:[{p:'GONE',name:'Gone',q:1,price:1}],subtotal:1,delivery_fee:0,total:1,pay_method:'cod',pay_status:'unpaid',pay_ref:'',erp_do:'',created_at:new Date().toISOString()});
 await webLoad();const dm=S.dos.length;await webConfirm('W5');ok('order with a product the ERP no longer has is refused',S.dos.length===dm&&/no longer exists/.test(msg),msg);
 // status sync from delivery
 const od=DB.web_orders.find(o=>o.id==='W1');await webLoad();d.status='picked';await webSync();ok('picked DO -> packed',od.status==='packed',od.status);
 d.status='loaded';await webSync();ok('loaded -> out',od.status==='out',od.status);
 d.status='delivered';await webSync();ok('delivered -> delivered',od.status==='delivered',od.status);
 await webSync();ok('finished orders are left alone',od.status==='delivered',1);
 // pages render
 webTab='orders';webFilter='all';webRows=DB.web_orders.slice();go('web');render();ok('orders page renders',document.body.textContent.includes('Online store')&&document.body.textContent.includes('WEB-000001'),1);
 webTab='cat';render();ok('catalogue page renders',document.body.textContent.includes('Publish to web'),1);
 webTab='set';webCfgRow=DB.web_config[0];render();ok('settings page renders with store state',document.body.textContent.includes('Store: OPEN'),1);
 ok('books untouched by web orders',S.journals.length===0,S.journals.length);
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
