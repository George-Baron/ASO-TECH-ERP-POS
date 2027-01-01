/* Purchases: purchase orders, vendor bills with 3-way match, vendor prices and purchase requests.
   Totals, numbers, approval and matching are decided on the server. This page sends requests and shows the answers. */
let PSV={tab:'po',data:{},err:'',busy:false,filter:''};
const PSV_TABS=[['po','Purchase orders'],['bill','Vendor bills'],['ret','Returns to vendor'],['vp','Vendor prices'],['rq','Requests'],['cl','Claims, subcontracting & import'],['prf','Requisitions, RFQs & product master']];
const PSV_ST={draft:'Draft',awaiting:'Needs approval',confirmed:'Confirmed',partial:'Partly received',received:'Received',cancelled:'Cancelled'};
const psvN=v=>v==null?'':(typeof v==='number'?(+v.toFixed(2)).toLocaleString():esc(String(v)));
const psvV=id=>{try{const p=S.partners.find(x=>x.id===id);return p?p.name:id}catch(e){return id}};
const psvP=id=>{try{const p=S.products.find(x=>x.id===id);return p?p.name:id}catch(e){return id}};
function psvTable(rows,cols){if(!rows||!rows.length)return '<p class="mu">Nothing to show.</p>';return `<div class="tw pn"><table><tr>${cols.map(c=>`<th>${esc(c[1])}</th>`).join('')}</tr>${rows.map(r=>`<tr>${cols.map(c=>`<td>${c[2]?c[2](r):psvN(r[c[0]])}</td>`).join('')}</tr>`).join('')}</table></div>`}
async function psvLoad(tab){
 if(!(typeof API!=='undefined'&&API.configured())){PSV.err='The server address is not set in config.js, so server purchasing is not available on this device.';psvPaint();return}
 PSV.busy=true;PSV.err='';psvPaint();
 try{
  const b='branch='+encodeURIComponent(cur());
  if(tab==='po')PSV.data.po=await API.get('/procurement/pos?'+b+(PSV.filter?'&status='+PSV.filter:''));
  else if(tab==='bill')PSV.data.bill=await API.get('/procurement/bills');
  else if(tab==='ret')PSV.data.ret=await API.get('/procurement/returns');
  else if(tab==='vp')PSV.data.vp=await API.get('/procurement/prices');
  else if(tab==='rq')PSV.data.rq=await API.get('/procurement/requests');
 }catch(e){PSV.err=e.code==='SESSION_EXPIRED'?'Your session has ended. Sign in again.':e.message+(e.requestId?' (request '+e.requestId+')':'')}
 PSV.busy=false;psvPaint();
}
function psvPaint(){const b=document.getElementById('psv_body');if(b)b.innerHTML=psvBody();const t=document.getElementById('psv_tabs');if(t)t.innerHTML=psvTabs()}
function psvTabs(){return PSV_TABS.map(t=>`<button class="${PSV.tab===t[0]?'':'b2'}" onclick="psvTab('${t[0]}')">${t[1]}</button>`).join('')}
function psvTab(t){PSV.tab=t;psvPaint();if(t!=='cl'&&t!=='prf')psvLoad(t)}
function psvBody(){
 if(PSV.tab==='cl')return window.pclPage?window.pclPage():'';
 if(PSV.tab==='prf')return window.prfPage?window.prfPage():'';
 const err=PSV.err?`<p class="mu" role="alert" style="color:var(--red,#b42318)">${esc(PSV.err)}</p>`:'',D=PSV.data,busy=PSV.busy?'<p class="mu">Loading…</p>':'';
 if(PSV.tab==='po'){const a=D.po;return err+busy+`<div class="tb"><button onclick="psvNew()">New purchase order</button><select onchange="PSV.filter=this.value;psvLoad('po')"><option value="">All statuses</option>${Object.keys(PSV_ST).map(k=>`<option value="${k}"${PSV.filter===k?' selected':''}>${PSV_ST[k]}</option>`).join('')}</select></div>`+(a?psvTable(a.rows,[['no','Order'],['date','Date'],['vendorId','Vendor',r=>esc(psvV(r.vendorId))],['lines','Lines'],['total','Total'],['status','Status',r=>esc(PSV_ST[r.status]||r.status)],['id','',r=>`<button class="b2" onclick="psvOpen('${esc(r.id)}')">Open</button>`]]):'')}
 if(PSV.tab==='bill'){const a=D.bill;return err+busy+(a?psvTable(a.rows,[['no','Bill'],['date','Date'],['vendorId','Vendor',r=>esc(psvV(r.vendorId))],['vref','Vendor invoice'],['total','Total'],['variance','Price variance'],['match','Match']]):'')}
 if(PSV.tab==='ret'){const a=D.ret;return err+busy+(a?psvTable(a.rows,[['no','Return'],['date','Date'],['partnerId','Vendor',r=>esc(psvV(r.partnerId))],['srcNo','Order'],['total','Total'],['reason','Reason'],['method','Settlement',r=>r.method==='credit'?'Debit note':'Refund']]):'')}
 if(PSV.tab==='vp'){const a=D.vp;return err+busy+`<div class="tb"><button onclick="psvVp()">New vendor price</button></div>`+(a?psvTable(a.rows,[['vendorId','Vendor',r=>esc(psvV(r.vendorId))],['p','Product',r=>esc(psvP(r.p))],['price','Price'],['minq','Min qty'],['from','From'],['to','Until']]):'')}
 if(PSV.tab==='rq'){const a=D.rq;return err+busy+(a?psvTable(a.rows,[['no','Request'],['date','Date'],['byName','From'],['lines','Items',r=>r.lines.length],['status','Status'],['id','',r=>r.status==='pending'?`<button onclick="psvDec('${esc(r.id)}','approve')">Approve</button> <button class="b2" onclick="psvDec('${esc(r.id)}','reject')">Reject</button>`:r.status==='approved'?`<button onclick="psvToPo('${esc(r.id)}')">Make orders</button>`:'']]):'')}
 return ''}
const psvDo=async(fn,ok)=>{try{const r=await fn();if(ok)toast(typeof ok==='function'?ok(r):ok);closeM();psvLoad(PSV.tab);return r}catch(e){toast(e.message+(e.requestId?' (request '+e.requestId+')':''))}};
function psvNew(){
 const vs=S.partners.filter(p=>p.type!=='customer'&&!p.del);
 window._psvRow=()=>`<div class="tb psv_l"><select class="psv_p">${S.products.filter(p=>!p.del).slice(0,2000).map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select><input class="psv_q" type="number" step="any" placeholder="Qty" style="width:90px"><input class="psv_c" type="number" step="any" placeholder="Unit cost (blank = vendor price)" style="width:200px"></div>`;
 const dest=(S.branches||[]).filter(b=>!b.inactive&&!b.del).map(b=>`<option value="${esc(b.id)}" data-kind="${b.kind==='warehouse'?'warehouse':'shop'}"${b.id===cur()?' selected':''}>${b.kind==='warehouse'?'Warehouse':'Shop floor'}: ${esc(b.name)}</option>`).join('');
 inl(`<h3>New purchase order</h3><label>Deliver to<select id="pn_d">${dest}</select></label><label>Vendor<select id="pn_v">${vs.map(v=>`<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('')}</select></label><div id="pn_l">${window._psvRow()}</div><div class="tb"><button class="b2" onclick="document.getElementById('pn_l').insertAdjacentHTML('beforeend',window._psvRow())">Add line</button></div><label>Note<input id="pn_n"></label><div class="tb"><button onclick="psvCreate()">Save as draft</button><button class="b2" onclick="closeM()">Cancel</button></div>`)}
function psvCreate(){
 const lines=[...document.querySelectorAll('.psv_l')].map(r=>({p:r.querySelector('.psv_p').value,q:+r.querySelector('.psv_q').value,c:r.querySelector('.psv_c').value})).filter(l=>l.q);
 if(!lines.length)return toast('Enter a quantity on at least one line.');
 psvDo(()=>API.post('/procurement/pos',{branch:document.getElementById('pn_d').value,destKind:document.getElementById('pn_d').selectedOptions[0].dataset.kind,vendorId:document.getElementById('pn_v').value,lines,note:document.getElementById('pn_n').value},{idempotencyKey:'po-'+Date.now().toString(36)+Math.random().toString(36).slice(2,8)}),r=>'Saved '+r.order.no+'. Total '+psvN(r.order.total))}
async function psvOpen(id){
 try{const g=await API.get('/procurement/pos/'+id),o=g.order,ed=['draft'].includes(o.status);
  inl(`<h3>${esc(o.no)} <small class="mu">${esc(PSV_ST[o.status]||o.status)}</small></h3><p class="mu">Goes to <b>${o.destKind==='shop'?'Shop floor':o.destKind==='warehouse'?'Warehouse':'–'}${o.destName?' · '+esc(o.destName):''}</b> · Vendor ${esc(psvV(o.vendorId))} · total <b>${psvN(o.total)}</b> · received value ${psvN(o.received_value)}</p>
  <div class="tw pn"><table><tr><th>Product</th><th>Ordered</th><th>Unit cost</th><th>Disc %</th><th>Received</th><th>Billed</th></tr>${o.lines.map(l=>`<tr><td>${esc(psvP(l.p))}</td><td>${psvN(l.q)}</td><td>${psvN(l.c)}</td><td>${l.d||0}</td><td>${psvN(l.rec||0)}</td><td>${psvN(l.billed||0)}</td></tr>`).join('')}</table></div>
  <div class="tb">${o.status==='draft'?`<button onclick="psvAct('${esc(id)}','submit')">Confirm order</button>`:''}${['confirmed','partial'].includes(o.status)&&window.rctStart?`<button onclick="rctStart('${esc(id)}')">Receive goods</button>`:''}${o.status==='awaiting'?`<button onclick="psvAct('${esc(id)}','settle')">Check approval</button>`:''}${['confirmed','partial','received'].includes(o.status)&&o.lines.some(l=>(l.rec||0)>(l.billed||0))?`<button onclick="psvBill('${esc(id)}')">Enter vendor bill</button>`:''}${o.lines.some(l=>(l.rec||0)>0)&&o.status!=='cancelled'?`<button class="b2" onclick="psvRet('${esc(id)}')">Return to vendor</button>`:''}${o.status==='partial'?`<button class="b2" onclick="psvAct('${esc(id)}','close')">Close short</button>`:''}${['draft','awaiting','confirmed'].includes(o.status)?`<button class="b2" onclick="psvAct('${esc(id)}','cancel')">Cancel order</button>`:''}${['confirmed','partial'].includes(o.status)?`<button class="b2" onclick="SG.docMail('/procurement/pos/'+encodeURIComponent('${esc(id)}')+'/email')">Email supplier</button>`:''}<button class="b2" onclick="SG.docPrint('/procurement/pos/'+encodeURIComponent('${esc(id)}')+'/print')">Print / PDF</button><button class="b2" onclick="closeM()">Close window</button></div>`)
 }catch(e){toast(e.message)}}
function psvAct(id,a){
 const go=body=>psvDo(()=>API.post('/procurement/pos/'+id+'/'+a,body),r=>a==='submit'?(r.approval&&r.approval.required?'Sent for approval. Check it in your Inbox.':'Order confirmed.'):a==='settle'?(r.order.status==='confirmed'?'Approved and confirmed.':'Back to draft.'):'Done.');
 if(a==='cancel'||a==='close')return SG.form(a==='cancel'?'Cancel this order':'Close this order short',[{label:a==='cancel'?'Reason for cancelling':'Reason for closing short'}],v=>go({reason:v[0]}));
 go({})}
async function psvBill(id){
 try{const o=(await API.get('/procurement/pos/'+id)).order;const ls=o.lines.map((l,i)=>({l,i,open:(l.rec||0)-(l.billed||0)})).filter(x=>x.open>0);
  inl(`<h3>Vendor bill for ${esc(o.no)}</h3><label>Vendor invoice number<input id="pb_r"></label><label>Date<input id="pb_d" type="date" value="${new Date().toISOString().slice(0,10)}"></label><div class="tw pn"><table><tr><th>Product</th><th>Left to bill</th><th>Bill qty</th><th>Unit price (order ${''})</th></tr>${ls.map(x=>`<tr><td>${esc(psvP(x.l.p))}</td><td>${psvN(x.open)}</td><td><input id="pbq${x.i}" type="number" step="any" value="${x.open}" style="width:90px"></td><td><input id="pbp${x.i}" type="number" step="any" value="${x.l.c*(1-(x.l.d||0)/100)}" style="width:110px"></td></tr>`).join('')}</table></div><label>Reason (only if the price differs from the order)<input id="pb_o"></label><div class="tb"><button onclick="psvBillSave('${esc(id)}',[${ls.map(x=>x.i).join(',')}])">Post bill</button><button class="b2" onclick="closeM()">Cancel</button></div>`)
 }catch(e){toast(e.message)}}
function psvBillSave(id,idx){
 const v=k=>document.getElementById(k).value,lines=idx.map(i=>({i,q:+v('pbq'+i),price:+v('pbp'+i)})).filter(l=>l.q>0);
 if(!v('pb_r').trim())return toast("Enter the vendor's invoice number.");
 psvDo(()=>API.post('/procurement/bills',{poId:id,vref:v('pb_r'),date:v('pb_d'),lines,override_reason:v('pb_o')}),r=>'Posted '+r.bill.no+', total '+psvN(r.bill.total))}
async function psvRet(id){
 try{const o=(await API.get('/procurement/pos/'+id)).order;const ls=o.lines.map((l,i)=>({l,i})).filter(x=>(x.l.rec||0)>0);
  inl(`<h3>Return to vendor · ${esc(o.no)}</h3><div class="tw pn"><table><tr><th>Product</th><th>Received</th><th>Return qty</th></tr>${ls.map(x=>`<tr><td>${esc(psvP(x.l.p))}</td><td>${psvN(x.l.rec)}</td><td><input id="pr${x.i}" type="number" step="any" min="0" max="${x.l.rec}" value="0" style="width:90px"></td></tr>`).join('')}</table></div>
  <label>Take stock from<select id="pr_l">${S.locations.filter(l=>l.branchId===o.branchId&&!l.del).map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}</select></label>
  <label>Reason<select id="pr_r"><option>Defective</option><option>Wrong item</option><option>Damaged in transit</option><option>Over-supplied</option><option>Other</option></select></label>
  <label>Settlement<select id="pr_m"><option value="credit">Debit note: reduce what we owe</option><option value="1000">Vendor refunded in cash</option><option value="1010">Vendor refunded to bank</option></select></label>
  <div class="tb"><button onclick="psvRetSave('${esc(id)}',[${ls.map(x=>x.i).join(',')}])">Post return</button><button class="b2" onclick="closeM()">Cancel</button></div>`)
 }catch(e){toast(e.message)}}
function psvRetSave(id,idx){const v=k=>document.getElementById(k).value,lines=idx.map(i=>({i,k:+v('pr'+i)})).filter(l=>l.k>0);if(!lines.length)return toast('Enter a quantity to return.');
 psvDo(()=>API.post('/procurement/returns',{poId:id,loc:v('pr_l'),reason:v('pr_r'),method:v('pr_m'),lines}),r=>'Posted '+r.return.no+(r.refund?'. Refund due '+psvN(r.refund):''))}
function psvVp(){
 const vs=S.partners.filter(p=>p.type!=='customer'&&!p.del);
 inl(`<h3>New vendor price</h3><label>Vendor<select id="vp_v">${vs.map(v=>`<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('')}</select></label><label>Product<select id="vp_p">${S.products.filter(p=>!p.del).slice(0,2000).map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label><label>Unit price<input id="vp_c" type="number" step="any"></label><label>Minimum quantity<input id="vp_m" type="number" step="any" value="1"></label><label>Valid from<input id="vp_f" type="date"></label><label>Valid until<input id="vp_t" type="date"></label><div class="tb"><button onclick="psvVpSave()">Save</button><button class="b2" onclick="closeM()">Cancel</button></div>`)}
function psvVpSave(){const v=k=>document.getElementById(k).value;psvDo(()=>API.post('/procurement/prices',{vendorId:v('vp_v'),p:v('vp_p'),price:+v('vp_c'),minq:+v('vp_m'),from:v('vp_f'),to:v('vp_t')}),'Vendor price saved.')}
function psvDec(id,d){const go=c=>psvDo(()=>API.post('/procurement/requests/'+id+'/decide',{decision:d,comment:c}),'Done.');if(d==='reject')return SG.form('Reject this request',[{label:'Reason for rejecting'}],v=>go(v[0]));go('')}
function psvToPo(id){psvDo(()=>API.post('/procurement/requests/'+id+'/orders',{}),r=>'Created: '+r.orders.join(', '))}
function psrvPage(){return `<h2 class="nx-h">Purchases</h2><p class="mu nx-h">Orders, bills and prices are checked and numbered on the server. Orders above your approval limit go to the Inbox.</p><div class="tb nx-tabs" id="psv_tabs">${psvTabs()}</div><div id="psv_body">${psvBody()}</div>`}
