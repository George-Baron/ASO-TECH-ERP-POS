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
   {label:'Check approval',when:r=>r.status==='awaiting',path:r=>'/sales/quotes/'+e(rid(r))+'/settle',ok:'Approval result applied.'},
   {label:'Accepted',when:r=>r.status==='sent',path:r=>'/sales/quotes/'+e(rid(r))+'/decide',body:()=>({decision:'accept'}),ok:'Marked accepted.'},
   {label:'Rejected',when:r=>r.status==='sent',fields:[{label:'Reason (optional)'}],path:r=>'/sales/quotes/'+e(rid(r))+'/decide',body:(r,v)=>({decision:'reject',reason:v[0]}),ok:'Marked rejected.'},
   {label:'Make order',when:r=>r.status==='accepted'||r.status==='sent',path:r=>'/sales/quotes/'+e(rid(r))+'/convert',ok:r=>'Delivery order '+((r&&r.order&&r.order.no)||'')+' created.'}]},
  make:[{label:'New quotation',path:'/sales/quotes',fields:[{label:'Customer',sel:custs},{label:'Valid until',type:'date',val:D1(14)},{label:'Lines',lines:prods}],body:v=>({customer:v[0],valid:v[1],lines:v[2]}),ok:r=>'Quotation '+((r&&r.quote&&r.quote.no)||'')+' saved.'}]},
 {id:'or',label:'Delivery orders',get:{rows:'/sales/orders'},post:{rows:rs=>rs.rows?rs.rows.map(who):rs},
  cols:{rows:['no','date','customer','status','total','invoiceNo']},
  note:'Pick and load the order in Warehouse, then deliver it here. Delivering takes the stock out, numbers the invoice and posts the accounts.',
  row:{rows:[
   {label:'Deliver',when:r=>r.status==='loaded',path:r=>'/sales/orders/'+e(rid(r))+'/deliver',ok:r=>'Delivered. Invoice '+((r&&r.invoice&&r.invoice.no)||'')+' created.',confirm:'Deliver this order now? Stock leaves and the invoice is posted.'},
   {label:'Cancel',when:r=>r.status==='draft',fields:[{label:'Reason'}],path:r=>'/sales/orders/'+e(rid(r))+'/cancel',body:(r,v)=>({reason:v[0]}),ok:'Order cancelled.'}]},
  make:[{label:'New delivery order',path:'/sales/orders',fields:[{label:'Customer',sel:custs},{label:'Delivery fee (optional)',type:'number'},{label:'Lines',lines:prods}],body:v=>({customer:v[0],fee:+v[1]||0,lines:v[2]}),ok:r=>'Order '+((r&&r.order&&r.order.no)||'')+' saved.'}]},
 {id:'iv',label:'Invoices',get:{rows:'/sales/invoices'},post:{rows:rs=>rs.rows?rs.rows.map(who):rs},
  cols:{rows:['no','date','customer','total','due','status']},
  row:{rows:[{label:'Record payment',when:r=>r.due>0,fields:[{label:'Amount',type:'number'},{label:'Paid into',sel:[['1000','Cash'],['1010','Bank']]}],path:()=>'/accounting/payments',body:(r,v)=>({kind:'inv',doc:rid(r),amt:+v[0],acc:v[1]}),ok:'Payment recorded.'}]}},
 {id:'ow',label:'Who owes us',get:{rows:'/sales/invoices?open=1'},post:{rows:rs=>rs.rows?rs.rows.map(who):rs},cols:{rows:['no','date','customer','total','due','status']}},
 {id:'pr',label:'Price rules',get:{rows:'/sales/rules'},cols:{rows:['name','scope','key','minQ','kind','val','cust','from','to','on']},
  note:'Rules lower the price for a product, a category or everything, by quantity, customer and dates. The lowest live price wins. Only a manager can change them.',
  make:[{label:'New price rule',path:'/sales/rules',fields:[{label:'Name'},{label:'Applies to',sel:[['all','Everything'],['cat','A category'],['prod','One product']]},{label:'Category name or product',sel:()=>[['','(not needed for everything)']].concat(prods())},{label:'Minimum quantity',type:'number',val:1},{label:'Kind',sel:[['pct','Percent off'],['fixed','Fixed unit price']]},{label:'Value',type:'number'},{label:'Only for customer (optional)',sel:()=>[['','Any customer']].concat(custs())},{label:'From',type:'date'},{label:'To',type:'date'}],body:v=>({name:v[0],scope:v[1],key:v[2],minQ:+v[3]||1,kind:v[4],val:+v[5],cust:v[6],from:v[7],to:v[8]}),ok:'Price rule saved.'}]},
 {id:'rp',label:'Report',get:{rep:()=>'/sales/report?from='+D0().slice(0,8)+'01&to='+D0()},titles:{rep:'This month'}}
 ]});}
function slPage(){return SG.page('sl')}
