/* Inventory: stock figures, reservations, adjustments, valuation, expiry, reorder and data checks, all read from and written through the server.
   The browser shows what the server says and sends requests; it does not work out availability, value or approval state itself. */
let SSK={tab:'avail',data:{},err:'',busy:false,q:''};
const SSK_TABS=[['avail','Availability'],['val','Valuation'],['adj','Adjustments'],['res','Reservations'],['lots','Expiry'],['reo','Reorder'],['chk','Data checks']];
const sskN=v=>v==null?'':(typeof v==='number'?(+v.toFixed(3)).toLocaleString():esc(String(v)));
const sskP=id=>{try{const p=S.products.find(x=>x.id===id);return p?p.name:id}catch(e){return id}};
function sskTable(rows,cols){if(!rows||!rows.length)return '<p class="mu">Nothing to show.</p>';
 return `<div class="tw pn"><table><tr>${cols.map(c=>`<th>${esc(c[1])}</th>`).join('')}</tr>${rows.map(r=>`<tr>${cols.map(c=>`<td>${c[2]?c[2](r):sskN(r[c[0]])}</td>`).join('')}</tr>`).join('')}</table></div>`}
async function sskLoad(tab){
 if(!(typeof API!=='undefined'&&API.configured())){SSK.err='The server address is not set in config.js, so server stock is not available on this device.';sskPaint();return}
 SSK.busy=true;SSK.err='';sskPaint();
 try{
  const q=new URLSearchParams({branch:cur()}).toString();
  if(tab==='val')SSK.data.val=await API.get('/inventory/valuation?'+q+'&method='+(SSK.fifo?'fifo':'avg'));
  else if(tab==='adj')SSK.data.adj=await API.get('/inventory/adjustments?'+q);
  else if(tab==='res')SSK.data.res=await API.get('/inventory/reservations?'+q+'&status=active');
  else if(tab==='lots')SSK.data.lots=await API.get('/inventory/lots?'+q+'&expiring_days=60');
  else if(tab==='reo')SSK.data.reo=await API.get('/inventory/reorder?'+q);
  else if(tab==='chk'){const [a,b]=await Promise.all([API.get('/inventory/quality?'+q),API.get('/inventory/reconcile?'+q)]);SSK.data.chk={q:a,r:b}}
 }catch(e){SSK.err=e.code==='SESSION_EXPIRED'?'Your session has ended. Sign in again.':e.message+(e.requestId?' (request '+e.requestId+')':'')}
 SSK.busy=false;sskPaint();
}
function sskPaint(){const b=document.getElementById('ssk_body');if(b)b.innerHTML=sskBody();const t=document.getElementById('ssk_tabs');if(t)t.innerHTML=sskTabs()}
function sskTabs(){return SSK_TABS.map(t=>`<button class="${SSK.tab===t[0]?'':'b2'}" onclick="sskTab('${t[0]}')">${t[1]}</button>`).join('')}
function sskTab(t){SSK.tab=t;sskPaint();if(t!=='avail')sskLoad(t)}
function sskBody(){
 const err=SSK.err?`<p class="mu" role="alert" style="color:var(--red,#b42318)">${esc(SSK.err)}</p>`:'',D=SSK.data,busy=SSK.busy?'<p class="mu">Loading…</p>':'';
 if(SSK.tab==='avail')return err+`<div class="tb"><input id="ssk_q" placeholder="Product name, SKU or barcode" value="${esc(SSK.q)}" onkeydown="if(event.key==='Enter')sskFind()"><button onclick="sskFind()">Check</button></div><div id="ssk_av">${SSK.av||'<p class="mu">Search a product to see on hand, held, reserved and available, as the server counts them.</p>'}</div>`;
 if(SSK.tab==='val'){const v=D.val;return err+busy+`<div class="tb"><button class="${SSK.fifo?'b2':''}" onclick="SSK.fifo=false;sskLoad('val')">Average cost</button><button class="${SSK.fifo?'':'b2'}" onclick="SSK.fifo=true;sskLoad('val')">First in, first out</button></div>`+(v?`<p><b>Total value: ${sskN(v.total)}</b> (${v.method==='fifo'?'FIFO':'average cost'})</p>`+sskTable(v.rows,[['product','Product',r=>esc(r.name||sskP(r.product))],['on_hand','On hand'],['avg_cost','Unit cost',r=>sskN(r.avg_cost!=null?r.avg_cost:(r.on_hand?r.value/r.on_hand:0))],['value','Value']]):'')}
 if(SSK.tab==='adj'){const a=D.adj;return err+busy+`<div class="tb"><button onclick="sskAdjNew()">New adjustment</button></div>`+(a?sskTable(a.rows,[['created_at','When',r=>new Date(r.created_at).toLocaleString()],['product','Product',r=>esc(sskP(r.product))],['qty','Qty'],['reason','Reason',r=>esc(r.reason)],['status','Status'],['id','',r=>r.status==='pending'&&r.approval_request?'<span class="mu">Waiting in approvals</span>':r.status==='approved'?`<button onclick="sskApply('${esc(r.id)}')">Apply</button>`:'']]):'')}
 if(SSK.tab==='res'){const a=D.res;return err+busy+(a?sskTable(a.rows,[['created_at','When',r=>new Date(r.created_at).toLocaleString()],['product','Product',r=>esc(sskP(r.product))],['qty','Qty'],['source_module','From'],['source_ref','Reference'],['id','',r=>`<button class="b2" onclick="sskRelease('${esc(r.id)}')">Release</button>`]]):'')}
 if(SSK.tab==='lots'){const a=D.lots;return err+busy+(a?sskTable(a.rows,[['p','Product',r=>esc(sskP(r.p||r.product))],['no','Lot',r=>esc(r.no||r.lot||'')],['exp','Expiry'],['status','Status'],['qty','On hand']]):'')}
 if(SSK.tab==='reo'){const a=D.reo;return err+busy+(a?sskTable(a.rows,[['product','Product',r=>esc(r.name||sskP(r.product))],['available','Available'],['reorder','Reorder level'],['shortage','Short by']]):'')}
 if(SSK.tab==='chk'){const c=D.chk;if(!c)return err+busy;return err+`<p><b>${c.q.ok&&c.r.ok?'All checks passed.':'Some checks need attention.'}</b></p>`+c.q.checks.map(k=>`<div class="pn"><b>${k.ok?'✓':'✗'} ${esc(k.title)}</b> <span class="mu">${k.count} found</span>${k.samples.length?`<div class="mu" style="font-size:12px">${k.samples.slice(0,5).map(s=>esc(JSON.stringify(s))).join('<br>')}</div>`:''}</div>`).join('')+`<div class="pn"><b>${c.r.ok?'✓':'✗'} Stock ledger agrees with the stock view</b> <span class="mu">${c.r.differences.length} differences</span></div>`}
 return ''}
async function sskFind(){
 const q=(document.getElementById('ssk_q')||{}).value||'';SSK.q=q;if(!q.trim())return;
 const el=document.getElementById('ssk_av');if(el)el.innerHTML='<p class="mu">Checking…</p>';
 try{
  const l=await API.get('/products/lookup?code='+encodeURIComponent(q.trim()));let p=l.product||l;
  if(!p||!p.id){const s=await API.get('/products?limit=1&q='+encodeURIComponent(q.trim()));p=(s.rows||[])[0]}
  if(!p||!p.id){SSK.av='<p class="mu">No product found.</p>';return sskPaint()}
  const a=await API.get('/inventory/available?branch='+encodeURIComponent(cur())+'&product='+encodeURIComponent(p.id));
  SSK.av=`<div class="pn"><h3>${esc(p.name)} <small class="mu">${esc(p.sku||'')}</small></h3><div class="g4"><div><span class="mu">On hand</span><br><b>${sskN(a.on_hand!=null?a.on_hand:a.sellable)}</b></div><div><span class="mu">Sellable</span><br><b>${sskN(a.sellable)}</b></div><div><span class="mu">Held for deliveries</span><br><b>${sskN(a.held_for_delivery_orders)}</b></div><div><span class="mu">Reserved</span><br><b>${sskN(a.reserved)}</b></div><div><span class="mu">Available</span><br><b>${sskN(a.available)}</b></div></div></div>`;
 }catch(e){SSK.av=`<p class="mu" style="color:var(--red,#b42318)">${esc(e.message)}</p>`}
 sskPaint()}
function sskAdjNew(){
 modal(`<h3>New stock adjustment</h3><p class="mu">The server checks your permission and may send this for approval before any stock changes.</p>
  <label>Product<select id="sa_p">${S.products.filter(p=>!p.del).slice(0,2000).map(p=>`<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('')}</select></label>
  <label>Location<select id="sa_l">${S.locations.filter(l=>l.branchId===cur()&&!l.del).map(l=>`<option value="${esc(l.id)}">${esc(l.name)}</option>`).join('')}</select></label>
  <label>Quantity (use minus to remove)<input id="sa_q" type="number" step="any"></label>
  <label>Unit cost (needed to add stock)<input id="sa_c" type="number" step="any" value="0"></label>
  <label>Reason<input id="sa_r"></label>
  <div class="tb"><button onclick="sskAdjSave()">Send</button><button class="b2" onclick="closeM()">Cancel</button></div>`)}
async function sskAdjSave(){
 const v=id=>document.getElementById(id).value,qty=+v('sa_q');if(!qty)return toast('Enter a quantity.');if(v('sa_r').trim().length<3)return toast('Write a reason.');
 try{const r=await API.post('/inventory/adjustments',{branch:cur(),product:v('sa_p'),loc:v('sa_l'),qty,unit_cost:+v('sa_c')||0,reason:v('sa_r')},{idempotencyKey:'adj-'+Date.now().toString(36)+Math.random().toString(36).slice(2,8)});
  closeM();toast(r.approval&&r.approval.required?'Sent for approval. Stock changes once it is approved.':'Adjustment posted.');sskLoad('adj')}catch(e){toast(e.message)}}
async function sskApply(id){try{await API.post('/inventory/adjustments/'+id+'/apply',{});toast('Adjustment posted.');sskLoad('adj')}catch(e){toast(e.message)}}
async function sskRelease(id){if(!confirm('Release this reservation?'))return;try{await API.post('/inventory/reservations/'+id+'/release',{});sskLoad('res')}catch(e){toast(e.message)}}
function sstockPage(){
 return `<h2 class="nx-h">Inventory</h2><p class="mu nx-h">Figures here are counted and checked on the server for branch <b>${esc((getById('branches',cur())||{}).name||cur())}</b>. Adjustments above your approval limit go to the Inbox for approval.</p><div class="tb nx-tabs" id="ssk_tabs">${sskTabs()}</div><div id="ssk_body">${sskBody()}</div>`}
