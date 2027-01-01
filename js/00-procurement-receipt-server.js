/* Receiving sheet: the person at the door fills in what arrived (quantity, rejects, cost, markup for the piece and every pack) and presses
   Received. A manager reviews, then validates: only then does stock go in and the new selling prices reach the product. The server checks
   everything and works out the prices from the markups; this file only draws the sheet. */
/* In-page panel: sheets open inside the Purchases page, above the list, instead of floating over it. closeM() also closes it. */
window.inl=function(html){const host=document.getElementById('psv_body');if(!host)return modal(html,1);let d=document.getElementById('inl');
 if(!d){d=document.createElement('div');d.id='inl';d.style.cssText='border:1px solid var(--bd,#c9ced6);border-radius:10px;padding:14px;margin:10px 0 16px;background:var(--card,#fff)';host.parentNode.insertBefore(d,host)}
 d.innerHTML=html;d.scrollIntoView({block:'nearest'})};
window.inlClose=function(){const d=document.getElementById('inl');if(d)d.remove()};
if(!window._inlWrapped){window._inlWrapped=1;const c0=window.closeM;window.closeM=function(){inlClose();return c0&&c0.apply(this,arguments)}}
{const e=encodeURIComponent,f=n=>(+n||0).toLocaleString(undefined,{maximumFractionDigits:2}),X={id:'',sheet:null},
 ST={draft:'Being filled in',review:'Waiting for manager review',validated:'Validated',cancelled:'Cancelled'},
 prev=(c,m)=>m===''||m==null||!(+c>0)?'':Math.round(c*(1+m/100)*100)/100,
 draw=()=>{const o=X.sheet,ed=o.status==='draft',shop=o.destKind==='shop',mgr=['admin','manager'].includes(U.role);
  const rows=o.lines.map((l,i)=>{const inp=(k,v,w,t)=>ed?`<input data-k="${k}" data-i="${l.i}" ${t==='t'?'':'type="number" step="any"'} value="${esc(v==null?'':v)}" style="width:${w}px">`:esc(v==null||v===''?'–':v);
   return `<tr data-line="${l.i}"><td><b>${esc(l.name)}</b><br><small class="mu">${esc(l.sku)} ${l.barcode?'· '+esc(l.barcode):''}</small></td><td>${f(l.ordered)}<br><small class="mu">${f(l.open)} due</small></td>`
    +`<td>${inp('accept',l.accept,80)}</td><td>${inp('reject',l.reject,60)}${ed?`<br><input data-k="why" data-i="${l.i}" value="${esc(l.why)}" placeholder="Why?" style="width:110px">`:(l.why?'<br><small>'+esc(l.why)+'</small>':'')}</td>`
    +`<td>${inp('cost',l.cost,80)}${Math.abs(l.cost-l.poCost)>0.005?`<br><small style="color:#b42318">order ${f(l.poCost)}</small>`+(ed?`<br><input data-k="costWhy" data-i="${l.i}" value="${esc(l.costWhy)}" placeholder="Reason" style="width:110px">`:'<br><small>'+esc(l.costWhy)+'</small>'):''}</td>`
    +(shop?`<td>${inp('mk',l.mk,60)}<br><small class="mu">now ${f(l.oldPrice)}</small></td><td><b>${l.price?f(l.price):'–'}</b>${l.belowCost?'<br><small style="color:#b42318">below cost</small>':''}</td><td>${(l.packs||[]).map(k=>`<div style="white-space:nowrap">${k.n}× ${ed?`<input data-k="pk" data-n="${k.n}" data-i="${l.i}" type="number" step="any" value="${esc(k.mk)}" style="width:55px">`:esc(k.mk===''?'–':k.mk)}% = <b>${k.price?f(k.price):'–'}</b></div>`).join('')||'<small class="mu">no packs</small>'}</td>`:'')
    +(l.track==='lot'&&ed?`<td><input data-k="lot" data-i="${l.i}" value="${esc(l.lot)}" placeholder="Lot" style="width:80px"><input data-k="expiry" data-i="${l.i}" type="date" value="${esc(l.expiry)}"></td>`:'<td>'+esc(l.lot||'')+'</td>')+'</tr>'}).join('');
  inl(`<h3>${esc(o.no)} <small class="mu">${esc(ST[o.status]||o.status)}</small></h3><p class="mu">Order ${esc(o.poNo)} · goes to <b>${shop?'Shop floor':'Warehouse'}${o.destName?' · '+esc(o.destName):''}</b>${o.submittedByName?' · received by '+esc(o.submittedByName):''}</p>`
   +(o.sentBack&&ed?`<p style="color:#b42318">Sent back: ${esc(o.sentBack)}</p>`:'')
   +(ed?`<div class="tb"><input id="rc_scan" placeholder="Scan a barcode to jump to its line" style="flex:1" onkeydown="if(event.key==='Enter')rctScan(this.value,this)"><input id="rc_dn" placeholder="Supplier delivery note" value="${esc(o.dn)}"></div>`:`<p class="mu">Delivery note ${esc(o.dn||'–')}</p>`)
   +`<div class="tw" style="max-height:50vh;overflow:auto"><table><tr><th>Product</th><th>Ordered</th><th>Received</th><th>Rejected</th><th>Cost</th>${shop?'<th>Markup % (piece)</th><th>Sells at</th><th>Packs: markup % = price</th>':''}<th>Lot</th></tr>${rows}</table></div>`
   +(o.priceChanges&&o.priceChanges.length?`<p class="mu">Prices updated on ${o.priceChanges.length} product(s).</p>`:'')
   +`<div class="tb">`+(ed?`<button class="b2" onclick="rctSave()">Save</button><button onclick="rctSubmit()">Received</button><button class="b2" onclick="rctCancel()">Cancel sheet</button>`:'')
   +(o.status==='review'&&mgr?`<button onclick="rctValidate()">Validate and post</button><button class="b2" onclick="rctBack()">Send back</button>`:'')+`<button class="b2" onclick="closeM()">Close</button></div>`)};
 const grab=()=>{const lines={};document.querySelectorAll('[data-k]').forEach(n=>{const i=n.dataset.i,k=n.dataset.k;const L=lines[i]=lines[i]||{i:+i};if(k==='pk'){(L.packs=L.packs||[]).push({n:+n.dataset.n,mk:n.value})}else L[k]=n.value});
  const dn=document.getElementById('rc_dn');return {lines:Object.values(lines),dn:dn?dn.value:undefined}},
 run=async(fn,ok)=>{try{const r=await fn();if(r&&r.sheet)X.sheet=r.sheet;if(ok)toast(ok(r));draw();if(window.SG&&SG.mods&&SG.mods.prf)SG.load('prf')}catch(x){toast(x.message);try{const g=await API.get('/procurement/receipts/'+e(X.id));X.sheet=g.sheet;draw()}catch(y){}}};
 window.rctShow=async id=>{try{X.id=id;X.sheet=(await API.get('/procurement/receipts/'+e(id))).sheet;draw()}catch(x){toast(x.message)}};
 window.rctStart=async po=>{try{const r=await API.post('/procurement/receipts',{poId:po});X.id=r.sheet.id;X.sheet=r.sheet;draw()}catch(x){if(/still open/.test(x.message)){const l=await API.get('/procurement/receipts?po='+e(po));const o=l.rows.find(r=>['draft','review'].includes(r.status));if(o)return rctShow(o.id)}toast(x.message)}};
 window.rctSave=()=>run(()=>API.post('/procurement/receipts/'+e(X.id)+'/save',grab()),()=>'Saved.');
 window.rctSubmit=async()=>{try{await API.post('/procurement/receipts/'+e(X.id)+'/save',grab())}catch(x){return toast(x.message)}run(()=>API.post('/procurement/receipts/'+e(X.id)+'/submit',{}),()=>'Sent to the manager for review.')};
 window.rctValidate=()=>SG.form('Post this receipt? Stock goes in and the new prices go live.',[],()=>run(()=>API.post('/procurement/receipts/'+e(X.id)+'/validate',{}),r=>'Posted. '+(r.priceChanges||[]).length+' price change(s).'),'Post receipt');
 window.rctBack=()=>SG.form('Send back',[{label:'Reason'}],v=>run(()=>API.post('/procurement/receipts/'+e(X.id)+'/send-back',{reason:v[0]}),()=>'Sent back.'));
 window.rctCancel=()=>SG.form('Cancel this sheet',[{label:'Reason'}],v=>run(()=>API.post('/procurement/receipts/'+e(X.id)+'/cancel',{reason:v[0]}),()=>'Sheet cancelled.'));
 window.rctScan=(code,box)=>{code=(code||'').trim();if(!code)return;const o=X.sheet;const l=o.lines.find(x=>x.barcode===code||x.sku===code||(x.packs||[]).some(k=>k.barcode===code));
  if(!l){toast('That code is not on this order.');box.value='';return}const n=document.querySelector('[data-k="accept"][data-i="'+l.i+'"]');if(n){n.focus();n.select();n.scrollIntoView({block:'center'})}box.value=''};
}
