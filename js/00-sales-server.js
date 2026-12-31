/* Sales: quotations, delivery orders, invoices, price rules and the sales report, through the server.
   Prices, discount limits, tax, credit limit and numbering are decided on the server; delivery moves stock, numbers the invoice and posts the journals in one step. */
{const e=encodeURIComponent,rid=r=>r.id||'',
 prods=()=>(typeof S!=='undefined'?S.products.filter(p=>!p.del).slice(0,1500).map(p=>[p.id,p.name+(p.sku?' · '+p.sku:'')]):[]),
 custs=()=>(typeof S!=='undefined'?S.partners.filter(p=>!p.del&&p.type!=='vendor'&&p.id!=='P_walkin').map(p=>[p.id,p.name]):[]),
 who=r=>{const p=typeof S!=='undefined'?S.partners.find(x=>x.id===r.custId):null;return Object.assign({},r,{customer:p?p.name:r.custId})},
 D0=()=>new Date().toISOString().slice(0,10),D1=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10);
 SG.reg('sl',{title:'Sales',version:'erp/v1',intro:'Prices, discount limits, tax and credit limits are decided on the server. Quotations become delivery orders; the warehouse picks and loads them; delivering posts the invoice and the accounts.',
 tabs:[
 {id:'qu',label:'Quotations',get:{rows:'/sales/quotes'},post:{rows:rs=>rs.rows?rs.rows.map(who):rs},
  cols:{rows:['no','date','customer','status','valid','total']},
  row:{rows:[
   {label:'Send',when:r=>r.status==='draft',path:r=>'/sales/quotes/'+e(rid(r))+'/send',ok:r=>'Quotation sent.'},
   {label:'Email',when:r=>['sent','accepted'].includes(r.status),fn:r=>SG.docMail('/sales/quotes/'+e(rid(r))+'/email')},
   {label:'Print / PDF',fn:r=>SG.docPrint('/sales/quotes/'+e(rid(r))+'/print')},
   {label:'Check approval',when:r=>r.status==='awaiting',path:r=>'/sales/quotes/'+e(rid(r))+'/settle',ok:'Approval result applied.'},
   {label:'Accepted',when:r=>r.status==='sent',path:r=>'/sales/quotes/'+e(rid(r))+'/decide',body:()=>({decision:'accept'}),ok:'Marked accepted.'},
   {label:'Rejected',when:r=>r.status==='sent',fields:[{label:'Reason (optional)'}],path:r=>'/sales/quotes/'+e(rid(r))+'/decide',body:(r,v)=>({decision:'reject',reason:v[0]}),ok:'Marked rejected.'},
   {label:'Print',fn:r=>SLprint(r)},
   {label:'Make order',when:r=>r.status==='accepted'||r.status==='sent',path:r=>'/sales/quotes/'+e(rid(r))+'/convert',ok:r=>'Delivery order '+((r&&r.order&&r.order.no)||'')+' created.'}]},
  make:[{label:'New quotation',path:'/sales/quotes',fields:[{label:'Customer',sel:custs},{label:'Valid until',type:'date',val:D1(14)},{label:'Lines',lines:prods}],body:v=>({customer:v[0],valid:v[1],lines:v[2]}),ok:r=>'Quotation '+((r&&r.quote&&r.quote.no)||'')+' saved.'}]},
 {id:'or',label:'Delivery orders',get:{rows:'/sales/orders'},post:{rows:rs=>rs.rows?rs.rows.map(who):rs},
  cols:{rows:['no','date','customer','status','total','invoiceNo']},
  note:'Pick and load the order in Warehouse, then deliver it here. Delivering takes the stock out, numbers the invoice and posts the accounts.',
  row:{rows:[
   {label:'Deliver',when:r=>r.status==='loaded',fields:[{label:'Gift card code (optional)'},{label:'Amount from the gift card',type:'number'}],body:(r,v)=>({gifts:v[0]&&+v[1]>0?[{code:v[0],amt:+v[1]}]:[]}),path:r=>'/sales/orders/'+e(rid(r))+'/deliver',ok:r=>'Delivered. Invoice '+((r&&r.invoice&&r.invoice.no)||'')+' created.'},
   {label:'Cancel',when:r=>r.status==='draft',fields:[{label:'Reason'}],path:r=>'/sales/orders/'+e(rid(r))+'/cancel',body:(r,v)=>({reason:v[0]}),ok:'Order cancelled.'}]},
  make:[{label:'New delivery order',path:'/sales/orders',fields:[{label:'Customer',sel:custs},{label:'Delivery fee (optional)',type:'number'},{label:'Coupon code (optional)'},{label:'Lines',lines:prods}],body:v=>({customer:v[0],fee:+v[1]||0,coupon:v[2],lines:v[3]}),ok:r=>'Order '+((r&&r.order&&r.order.no)||'')+' saved.'}]},
 {id:'iv',label:'Invoices',get:{rows:'/sales/invoices'},post:{rows:rs=>rs.rows?rs.rows.map(who):rs},
  cols:{rows:['no','date','customer','total','due','status']},
  row:{rows:[{label:'Return / credit note',fields:[{label:'Reason',sel:['Defective','Wrong item','Customer changed mind','Damaged in transit','Other']},{label:'Goods condition',sel:[['resale','Resellable: back to stock'],['inspect','Inspect first: hold in quarantine'],['damaged','Damaged: write off']]},{label:'Settlement',sel:[['credit','Credit note only'],['1000','Refund in cash'],['1010','Refund to bank']]},{label:'Lines returned',lines:prods}],path:()=>'/sales/returns',body:(r,v)=>({invoice:rid(r),reason:v[0],restock:v[1],method:v[2],lines:v[3]}),ok:r=>'Return '+((r&&r.return&&r.return.no)||'')+' posted.'},
   {label:'Record payment',when:r=>r.due>0,fields:[{label:'Amount',type:'number'},{label:'Paid into',sel:[['1000','Cash'],['1010','Bank']]}],path:()=>'/accounting/payments',body:(r,v)=>({kind:'inv',doc:rid(r),amt:+v[0],acc:v[1]}),ok:'Payment recorded.'}]}},
 {id:'ow',label:'Who owes us',get:{rows:'/sales/invoices?open=1'},post:{rows:rs=>rs.rows?rs.rows.map(who):rs},cols:{rows:['no','date','customer','total','due','status']}},
 {id:'rt',label:'Returns & credit notes',get:{ret:'/sales/returns',cn:{p:'/credit-notes?status=draft',v:'wms/v1'}},titles:{ret:'Customer returns',cn:'Credit notes from goods returned to the warehouse, waiting for approval'},
  cols:{ret:['no','date','srcNo','total','restock','method','reason']},
  note:'Start a return from the Invoices tab (Return / credit note). Goods that customers bring back to the warehouse come here as credit notes to approve.',
  row:{cn:[{label:'Approve',version:'wms/v1',path:()=>'/credit-notes/decide',body:r=>({id:rid(r),decision:'approve'}),ok:'Credit note approved and posted.',confirm:'Approve this credit note? The accounts and stock are updated.'},{label:'Reject',version:'wms/v1',fields:[{label:'Reason'}],path:()=>'/credit-notes/decide',body:(r,v)=>({id:rid(r),decision:'reject',reason:v[0]}),ok:'Rejected.'}]}},
 {id:'vc',label:'Coupons & gift cards',get:{rows:'/sales/vouchers'},cols:{rows:['code','kind','mode','val','amt','balance','uses','max','from','to','on']},
  note:'Coupons take money off an order before tax. Gift cards are prepaid; the money is held as a liability until spent. Balances count tills and invoices together.',
  row:{rows:[{label:'Switch off',when:r=>r.on,path:r=>'/sales/vouchers/'+e(rid(r))+'/switch',body:()=>({on:false}),ok:'Switched off.'},{label:'Switch on',when:r=>!r.on,path:r=>'/sales/vouchers/'+e(rid(r))+'/switch',body:()=>({on:true}),ok:'Switched on.'}]},
  make:[{label:'New coupon',path:'/sales/vouchers/coupon',fields:[{label:'Code'},{label:'Type',sel:[['pct','Percent off'],['amt','Fixed amount off']]},{label:'Value',type:'number',val:10},{label:'Minimum spend (0 = none)',type:'number',val:0},{label:'Total uses (0 = unlimited)',type:'number',val:0},{label:'Valid from',type:'date'},{label:'Valid until',type:'date'}],body:v=>({code:v[0],mode:v[1],val:+v[2],minSpend:+v[3]||0,max:+v[4]||0,from:v[5],to:v[6]}),ok:'Coupon created.'},
        {label:'Sell a gift card',path:'/sales/vouchers/gift',fields:[{label:'Amount',type:'number',val:5000},{label:'Paid by',sel:[['1000','Cash'],['1010','Bank or card']]},{label:'Expires (optional)',type:'date'},{label:'For (optional)'}],body:v=>({amt:+v[0],pay:v[1],to:v[2],note:v[3],branch:(typeof cur==='function'?cur():'')}),ok:r=>'Gift card '+((r&&r.voucher&&r.voucher.code)||'')+' sold. Give the customer this code.'}]},
 {id:'rc',label:'Recurring invoices',get:{rows:'/sales/recurring'},post:{rows:rs=>rs.rows?rs.rows.map(who):rs},cols:{rows:['no','customer','every','next','end','on','runs','total']},
  note:'For services without stock (support, rent, subscriptions). Each run issues one invoice per due template and moves the date on. Only a manager can set these up.',
  row:{rows:[{label:'Run now',when:r=>r.on,path:()=>'/sales/recurring/run',body:r=>({id:rid(r)}),ok:r=>'Invoices issued: '+((r&&r.count)||0)}]},
  make:[{label:'New recurring invoice',path:'/sales/recurring',fields:[{label:'Customer',sel:custs},{label:'Repeat',sel:[['month','Every month'],['week','Every week'],['quarter','Every 3 months'],['year','Every year']]},{label:'First invoice date',type:'date',val:D0()},{label:'Stop after (optional)',type:'date'},{label:'What is charged'},{label:'Quantity',type:'number',val:1},{label:'Price',type:'number'}],body:v=>({customer:v[0],every:v[1],next:v[2],end:v[3],branch:(typeof cur==='function'?cur():''),lines:[{desc:v[4],q:+v[5],price:+v[6]}]}),ok:'Recurring invoice saved.'},
        {label:'Issue all that are due',path:'/sales/recurring/run',fields:[],body:()=>({}),ok:r=>'Invoices issued: '+((r&&r.count)||0)}]},
 {id:'wb',label:'Online orders',get:{rows:'/sales/web?status=new'},cols:{rows:['order_no','created_at','customer_name','phone','status','total','pay_status']},
  note:'New orders from the online store. Confirming one makes a delivery order here (card-paid orders arrive paid); the warehouse then picks and loads it.',
  row:{rows:[{label:'Confirm',when:r=>r.status==='new',path:r=>'/sales/web/'+e(rid(r))+'/confirm',ok:r=>'Delivery order '+((r&&r.order&&r.order.no)||'')+' created.'},{label:'Cancel',when:r=>r.status==='new',path:r=>'/sales/web/'+e(rid(r))+'/cancel',ok:'Order cancelled and stock put back.',confirm:'Cancel this online order? The stock goes back on the web shelf.'}]}},
 {id:'pr',label:'Price rules',get:{rows:'/sales/rules'},cols:{rows:['name','scope','key','minQ','kind','val','cust','from','to','on']},
  note:'Rules lower the price for a product, a category or everything, by quantity, customer and dates. The lowest live price wins. Only a manager can change them.',
  make:[{label:'New price rule',path:'/sales/rules',fields:[{label:'Name'},{label:'Applies to',sel:[['all','Everything'],['cat','A category'],['prod','One product']]},{label:'Category name or product',sel:()=>[['','(not needed for everything)']].concat(prods())},{label:'Minimum quantity',type:'number',val:1},{label:'Kind',sel:[['pct','Percent off'],['fixed','Fixed unit price']]},{label:'Value',type:'number'},{label:'Only for customer (optional)',sel:()=>[['','Any customer']].concat(custs())},{label:'From',type:'date'},{label:'To',type:'date'}],body:v=>({name:v[0],scope:v[1],key:v[2],minQ:+v[3]||1,kind:v[4],val:+v[5],cust:v[6],from:v[7],to:v[8]}),ok:'Price rule saved.'}]},
 {id:'pg',label:'Till uploads',get:{sum:()=>'/pos/summary?branch='+e(typeof cur==='function'?cur():''),ex:()=>'/pos/exceptions?status=open'},titles:{sum:'Today at this branch',ex:'Needs a manager'},
  cols:{ex:['saleNo','kind','detail','status']},
  note:'When server upload is ON, finished till sales are sent here. The server recomputes cost, posts stock and accounts, and accepts each sale once. Refunds and loyalty points go the same way, and the till takes prices and tax from the server. Odd sales (price changed, stock short, unknown gift card) are accepted and listed for a manager.',
  row:{ex:[{label:'Resolve',fields:[{label:'What was done'}],path:r=>'/pos/exceptions/'+e(rid(r))+'/resolve',body:(r,v)=>({note:v[0]}),ok:'Marked resolved.'}]},
  make:[{label:'Turn server upload on / off',fn:()=>gwToggle()},{label:'Sales waiting on this device',fn:()=>gwStatus()},{label:'Upload now',fn:async()=>{const n=await gwUpload(true);toast(n+' sale(s) uploaded.')}},{label:'Refresh prices from the server',fn:async()=>{const n=await gwCatalogue(true);toast(n?n+' price/tax change(s) applied.':'Prices already match the server.')}},{label:'Send refused sales the old way',fn:()=>gwRelease()}]},
 {id:'rp',label:'Report',get:{rep:()=>'/sales/report?from='+D0().slice(0,8)+'01&to='+D0()},titles:{rep:'This month'}}
 ]});}
function SLprint(q){const nm=id=>{const p=S.products.find(x=>x.id===id);return p?p.name:id},c=S.partners.find(x=>x.id===q.custId),w=window.open('','_blank');if(!w)return toast('Allow pop-ups to print');
 const rows=(q.lines||[]).map(l=>`<tr><td>${esc(nm(l.p))}</td><td style="text-align:right">${l.q}</td><td style="text-align:right">${money(l.price)}</td><td style="text-align:right">${l.d||0}%</td><td style="text-align:right">${money(Math.round(l.q*l.price*(1-(l.d||0)/100)*100)/100)}</td></tr>`).join('');
 w.document.write(`<!doctype html><meta charset="utf-8"><title>${esc(q.no)}</title><body style="font:14px system-ui;max-width:720px;margin:24px auto"><h2>Quotation ${esc(q.no)}</h2><p>${esc(c?c.name:q.custId)}<br>Date ${esc(q.date)} · Valid until ${esc(q.valid)}</p><table width="100%" cellspacing="0" cellpadding="6" border="1" style="border-collapse:collapse"><tr><th align="left">Item</th><th>Qty</th><th>Price</th><th>Disc</th><th>Amount</th></tr>${rows}</table><p style="text-align:right">Subtotal ${money(q.net)}<br>Tax ${money(q.tax)}<br><b>Total ${money(q.total)}</b></p><p>${esc(q.note||'')}</p><script>setTimeout(()=>print(),300)<\/script>`);w.document.close()}
function slPage(){return SG.page('sl')}
