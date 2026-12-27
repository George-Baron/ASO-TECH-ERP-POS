/* ============ warehouse & inventory: lots, expiry, putaway, waves, counts, reorder, landed cost ============ */
const r3=n=>Math.round((+n+Number.EPSILON)*1000)/1000;
const cleanLot=s=>String(s||'').replace(/[|'"<>&\\\r\n]/g,'-').trim();
const addDays=(d,n)=>{const t=new Date(d+'T12:00:00');t.setDate(t.getDate()+n);return t.getFullYear()+'-'+String(t.getMonth()+1).padStart(2,'0')+'-'+String(t.getDate()).padStart(2,'0')};
const daysTo=e=>Math.round((new Date(e+'T12:00:00')-new Date(today()+'T12:00:00'))/864e5);
const tracked=p=>{const t=prod(p).track;return t==='lot'||t==='serial'};
const lotExp=(p,no)=>{const l=S.lots.find(x=>x.p===p&&x.no===no);return l?l.exp||'':''};
const lotLabel=(p,lot)=>lot?esc(lot)+(lotExp(p,lot)?' · exp '+lotExp(p,lot):''):'';
const expTag=e=>{const d=daysTo(e);return d<0?'<span class="tag expired">expired</span>':d<=30?'<span class="tag partial">'+d+' days left</span>':''};
const natCmp=(a,b)=>String(a).localeCompare(String(b),undefined,{numeric:true});
function mv(p,loc,qty,type,ref,cost,lot){{const L_=getById('locations',loc);if(L_&&CONT.has(L_.type))throw new Error(L_.name+' is a '+L_.type+', not a bin. Choose a bin inside it.')}S.moves.push({id:nid('M'),t:now(),date:today(),branchId:cur(),p,loc,q:+qty,type,ref,cost:cost||0,lot:lot||'',by:U?U.id:''})}
function lotStock(b){b=b||scope();return memoM('lot',b,()=>{const m={};for(const x of S.moves)if(inSc(x.branchId,b)){const k=x.loc+'|'+x.p+'|'+(x.lot||'');m[k]=(m[k]||0)+x.q}return m},(m,x)=>{if(inSc(x.branchId,b)){const k=x.loc+'|'+x.p+'|'+(x.lot||'');m[k]=(m[k]||0)+x.q}})}
function availList(b,type){const m=lotStock(b),out=[],lm={};S.lots.forEach(l=>lm[l.p+'|'+l.no]=l.exp||'');
 for(const k in m){const q=r3(m[k]);if(q<=0)continue;const [loc,p,lot]=k.split('|');if(type){const L=getById('locations',loc);if(!L||L.type!==type)continue}out.push({loc,p,lot,q,exp:lot?(lm[p+'|'+lot]||''):''})}
 return out}
function rowsAt(loc,p,lot){const m=lotStock(cur()),out=[];
 for(const k in m){const [a,pp,l]=k.split('|');if(a!==loc||pp!==p)continue;const q=r3(m[k]);if(q<=0)continue;if(lot&&l!==lot)continue;out.push({lot:l,q,exp:l?lotExp(p,l):''})}
 return out.sort((a,b)=>(a.exp||'9999').localeCompare(b.exp||'9999')||natCmp(a.lot,b.lot))}
function lotRowsAll(){const m=lotStock(),by={};
 for(const k in m){const q=r3(m[k]);if(!q)continue;const [loc,p,lot]=k.split('|');if(!lot&&!tracked(p))continue;const kk=p+'|'+lot;const r=by[kk]=by[kk]||{p,lot,q:0,locs:[]};r.q=r3(r.q+q);r.locs.push(locName(loc)+': '+q)}
 return Object.values(by).map(r=>({...r,exp:r.lot?lotExp(r.p,r.lot):''}))}

/* allocation: earliest expiry first for tracked items, expired lots skipped */
function allocate(d,av){av=av||availList(cur(),'storage');const want={};d.lines.forEach(l=>want[l.p]=(want[l.p]||0)+l.q);const out=[],t0=today();
 for(const p in want){let n=want[p],exp=0;
  const all=av.filter(x=>x.p===p&&x.q>0),rows=all.filter(x=>!(x.exp&&x.exp<t0));exp=all.length-rows.length;
  rows.sort(tracked(p)?(a,b)=>(a.exp||'9999').localeCompare(b.exp||'9999')||natCmp(a.lot,b.lot)||b.q-a.q:(a,b)=>b.q-a.q);
  for(const x of rows){if(n<=0)break;const t=r3(Math.min(x.q,n));out.push({p,loc:x.loc,lot:x.lot,q:t});x.q=r3(x.q-t);n=r3(n-t)}
  if(n>0)throw new Error('Not enough '+(exp?'unexpired ':'')+'stock in storage locations for '+prod(p).name+' (short by '+n+')'+(exp?'. '+exp+' expired lot(s) were skipped.':''))}
 return out}
function posAlloc(av,p,q){const parts=[];let n=q;const t0=today();
 const rows=av.filter(x=>x.p===p&&x.q>0&&!(x.exp&&x.exp<t0)).sort((a,b)=>(a.exp||'9999').localeCompare(b.exp||'9999')||natCmp(a.lot,b.lot));
 for(const x of rows){if(n<=0)break;const t=r3(Math.min(x.q,n));parts.push({lot:x.lot,q:t});x.q=r3(x.q-t);n=r3(n-t)}
 if(n>0)parts.push({lot:'',q:n});return parts}

/* receiving */
function postReceipt(o,plan){const rec=recLoc();if(!rec)throw new Error('No RECEIVING BAY location. Add one in Settings.');let val=0;
 for(const {l,parts} of plan)for(const x of parts){const rc=recallHit(l.p,x.lot||'');if(rc)throw new Error(prod(l.p).name+(x.lot?' lot '+x.lot:'')+' is under an open recall ('+(rc.no||'recall')+') and cannot be received. Close the recall first, or receive a different lot.')}
 plan.forEach(({l,n,parts})=>{const p=prod(l.p),T=Math.max(totalQty(l.p),0),c=lc(l);p.cost=r2((T*p.cost+n*c)/(T+n));p.u=now();
  parts.forEach(x=>{if(x.lot&&!S.lots.some(z=>z.p===l.p&&z.no===x.lot))S.lots.push({id:nid('LT'),p:l.p,no:x.lot,exp:x.exp||'',recv:today(),po:o.no,u:now()});mv(l.p,rec.id,x.q,'receipt',o.no,c,x.lot);if(p.qc)qcHold(l.p,x.q,x.lot,o.no,o.vendorId,rec.id,c)});
  l.recLots=(l.recLots||[]).concat(parts.map(x=>({lot:x.lot,q:x.q})));l.rec+=n;val+=n*c});
 if(val>0)je('Receipt '+o.no,'Goods received',[{acc:'1200',dr:val},{acc:'2110',cr:val}]);
 o.status=o.lines.every(l=>l.rec>=l.q)?'received':'partial';touch(o)}
function recvForm(id){if(!need('po.receive'))return;const o=getById('po',id);if(!['confirmed','partial'].includes(o.status))return alert('Confirm this order (and get approval if needed) before receiving goods.');
 const lotRow=(l,i)=>{const p=prod(l.p);if(p.track!=='lot'&&p.track!=='serial')return'';const def=p.life>0?addDays(today(),p.life):'';
  return `<tr><td colspan="6"><div class="fg">${p.track==='lot'?`<label>Lot number<input id="lot${i}"></label>`:`<label>Serial numbers (one per line or comma separated)<textarea id="sn${i}" rows="3" style="width:100%;font:inherit"></textarea></label>`}<label>Expiry date (optional)<input id="exp${i}" type="date" value="${def}"></label></div></td></tr>`};
 window._okRecv=()=>{const plan=[];
  const dn=$('#gr_dn').value.trim();if(S.settings.dnRequired&&!dn)return alert('Enter the supplier delivery note number.');
  const gl=[];let anyIn=false;
  for(const inp of $$('#rl input.rq')){const i=+inp.dataset.i,l=o.lines[i],rj=+$('#rj'+i).value||0,n=+inp.value||0;if(n<0||rj<0)return alert('Quantities cannot be negative.');if(n+rj<=0)continue;const p=prod(l.p);let parts;
   if(n>maxRecv(l)+1e-9)return alert(p.name+': you can receive at most '+Math.max(0,maxRecv(l))+' more'+(overTol()?' (ordered '+l.q+' plus '+overTol()+'% tolerance)':' (ordered '+l.q+', already received '+l.rec+')')+'. Change the over-delivery tolerance in Settings if the supplier may over-deliver.');
   if(rj>0&&!$('#rw'+i).value)return alert('Choose a reason for the rejected '+p.name+'.');anyIn=true;
   if(n<=0){gl.push({p:l.p,ord:l.q,prev:l.rec,acc:0,rej:rj,why:$('#rw'+i).value,cost:lc(l),lot:''});continue}
   if(p.track==='lot'){const lot=cleanLot($('#lot'+i).value);if(!lot)return alert('Enter a lot number for '+p.name);const exp=$('#exp'+i).value,old=lotExp(l.p,lot);
    if(S.lots.some(z=>z.p===l.p&&z.no===lot)&&exp&&old&&old!==exp)return alert('Lot '+lot+' already exists with expiry '+old+'. Use that date or a new lot number.');
    parts=[{lot,q:n,exp:exp||old}]}
   else if(p.track==='serial'){if(n%1)return alert('Serial-tracked items must be whole numbers: '+p.name);const sn=$('#sn'+i).value.split(/[\n,;]+/).map(cleanLot).filter(Boolean),exp=$('#exp'+i).value;
    if(sn.length!==n)return alert(p.name+': enter exactly '+n+' serial numbers (you entered '+sn.length+').');if(new Set(sn).size!==n)return alert(p.name+': a serial number is repeated.');
    const used=sn.find(s=>S.lots.some(z=>z.p===l.p&&z.no===s));if(used)return alert('Serial number '+used+' already exists for '+p.name+'.');
    parts=sn.map(s=>({lot:s,q:1,exp}))}
   else parts=[{lot:'',q:n}];
   gl.push({p:l.p,ord:l.q,prev:l.rec,acc:n,rej:rj,why:rj>0?$('#rw'+i).value:'',cost:lc(l),lot:parts.map(x=>x.lot).filter(Boolean).join(', ')});plan.push({l,n,parts})}
  if(!anyIn)return alert('Enter a received or rejected quantity.');
  try{postReceipt(o,plan)}catch(e){return alert(e.message)}
  const g=makeGrn(o,gl,{dn,driver:$('#gr_dr').value.trim(),vehicle:$('#gr_vh').value.trim(),note:$('#gr_nt').value.trim()});log('goods received',g.no+' '+o.no+(dn?' DN '+dn:''));
  fire('po.received',o);closeM();save();render()};
 modal(`<h3>Receive ${o.no}</h3><div class="fg"><label>Supplier delivery note no.${S.settings.dnRequired?' *':''}<input id="gr_dn"></label><label>Driver<input id="gr_dr"></label><label>Vehicle<input id="gr_vh"></label><label>Note<input id="gr_nt"></label></div><div class="tw"><table id="rl"><tr><th>Product</th><th>Ordered</th><th>Received</th><th>Accept now</th><th>Reject</th><th>Reason</th></tr>${o.lines.map((l,i)=>`<tr><td>${esc(prod(l.p).name)}${tracked(l.p)?` <span class="tag">${prod(l.p).track}</span>`:''}</td><td>${l.q}</td><td>${l.rec}</td><td><input class="rq" type="number" step="any" data-i="${i}" value="${Math.max(0,l.q-l.rec)}" min="0" max="${Math.max(0,maxRecv(l))}"></td><td><input id="rj${i}" type="number" step="any" value="0" min="0" style="max-width:80px"></td><td><select id="rw${i}"><option value="">—</option>${REJ_WHY.map(x=>`<option value="${x[0]}">${x[1]}</option>`).join('')}</select></td></tr>${l.q-l.rec>0?lotRow(l,i):''}`).join('')}</table></div><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button class="b2" onclick="_closeShort('${o.id}')">Close short</button><button onclick="_okRecv()">Post receipt</button></div>`,true)}

/* putaway */
let _sgC=null;
function sgCtx(){const mv=S.moves,n=mv.length,sig=cur()+'|'+n+'|'+(n?mv[n-1].id:'')+'|'+S.locations.length+'|'+S.locations.reduce((a,l)=>Math.max(a,l.u||0),0);
 if(_sgC&&_sgC.sig===sig)return _sgC;const st=stockIdx(cur()),lm=locQtyMap(),stor=S.locations.filter(l=>l.branchId===cur()&&l.type==='storage'&&!l.del&&!(l.cap>0&&(lm[l.id]||0)>=l.cap));
 const used=new Set(Object.keys(st).filter(k=>st[k]>0).map(k=>k.split('|')[0])),free=stor.filter(l=>!used.has(l.id)).sort((a,b)=>natCmp(a.name,b.name));
 return _sgC={sig,st,stor,free}}   /* built once per stock state: put-away suggestions for thousands of lines stay fast */
function suggestLoc(p){const pr=prod(p),{st,stor,free}=sgCtx();
 const rules=S.putrules.filter(r=>r.active!==false&&r.branchId===cur()&&((r.kind==='product'&&r.ref===p)||(r.kind==='category'&&pr.category&&String(r.ref).toLowerCase()===String(pr.category).toLowerCase()))).sort((a,b)=>(a.kind===b.kind?0:a.kind==='product'?-1:1)||(a.prio||0)-(b.prio||0));
 for(const r of rules)if((!r.cap||(st[r.locId+'|'+p]||0)<r.cap)&&!(getById('locations',r.locId)||{}).del)return r.locId;
 let best='',bq=0;
 stor.forEach(l=>{const q=st[l.id+'|'+p]||0;if(q>bq){bq=q;best=l.id}});if(best)return best;
 return free.length?free[0].id:''}
function postTransfer(p,from,to,qty,lot){if(from===to)throw new Error('Choose different locations');if(!(qty>0))throw new Error('Quantity must be positive');lot=cleanLot(lot);
 const rows=rowsAt(from,p,lot),parts=[];let n=qty;for(const r of rows){if(n<=0)break;const t=r3(Math.min(r.q,n));parts.push({lot:r.lot,q:t});n=r3(n-t)}
 if(n>0)throw new Error('Not enough stock at '+locName(from)+(lot?' for lot '+lot:''));
 {const room=locRoom(to);if(room<qty)throw new Error(locName(to)+' can hold only '+Math.max(0,room)+' more unit(s) (limit '+getById('locations',to).cap+').')}
 const ref=nextNo('TR');parts.forEach(x=>{mv(p,from,-x.q,'transfer',ref,0,x.lot);mv(p,to,x.q,'transfer',ref,0,x.lot)});return ref}
function xferForm(p,from,lot){if(!need('stock.move')||!S.products.length)return;const L=locOpts(),to=from&&p?suggestLoc(p):'';
 const q0=from&&p?(rowsAt(from,p,lot||'').reduce((a,x)=>a+x.q,0)||1):1;
 openForm(from?'Putaway':'Transfer stock',[{k:'p',label:'Product',type:'select',opts:prodOpts(),val:p},{k:'from',label:'From',type:'select',opts:L,val:from},{k:'to',label:'To',type:'select',opts:L,val:to},{k:'lot',label:'Lot / serial (blank = earliest expiry first)',val:lot||''},{k:'qty',label:'Quantity',type:'number',val:q0}],o=>{postTransfer(o.p,o.from,o.to,o.qty,o.lot)},'Move')}

/* ============ transfers between branches ============ */
const brName=id=>(getById('branches',id)||{name:id||'?'}).name;
let xfDraft=[];
function xferPage(){const me=cur(),L=S.xfers.filter(x=>scope()==='ALL'||x.from===me||x.to===me).sort((a,b)=>b.t-a.t);
 const T={requested:'requested',approved:'approved · reserved',sent:'in transit',received:'received',declined:'declined',cancelled:'cancelled'};
 const rows=L.map(x=>{const st=`<span class="tag">${T[x.status]||x.status}</span>`+(x.disc?` <span class="tag" title="${esc(x.discWhy||'')}">short ${x.disc}</span>`:'')+(x.parts?' <span class="tag">part-received</span>':'');
  const items=(x.status==='requested'?x.req:x.status==='approved'?x.appr:x.lines).map(l=>esc(prod(l.p).name)+' × '+l.q).join(', ');
  const mine=x.from===me,theirs=x.to===me;let b='';
  if(x.status==='requested'&&mine)b=`<button class="sm" onclick="xfApprove('${x.id}')">Approve</button> <button class="b2 sm" onclick="xfDecline('${x.id}')">Decline</button>`;
  else if(x.status==='requested'&&theirs)b=`<button class="b2 sm" onclick="xfWithdraw('${x.id}')">Withdraw</button>`;
  else if(x.status==='approved'&&mine)b=`<button class="sm" onclick="xfDispatch('${x.id}')">Dispatch</button> <button class="b2 sm" onclick="xfWithdraw('${x.id}')">Release</button>`;
  else if(x.status==='approved'&&theirs)b=`<button class="b2 sm" onclick="xfWithdraw('${x.id}')">Withdraw</button>`;
  else if(x.status==='sent'){if(theirs)b=`<button class="sm" onclick="xfRecvForm('${x.id}')">Receive</button>`;if(mine)b+=` <button class="b2 sm" onclick="xfCancel('${x.id}')">Cancel</button>`}
  return `<tr><td>${esc(x.no)}</td><td>${x.date}</td><td>${esc(brName(x.from))}</td><td>${esc(brName(x.to))}</td><td>${items}${x.why?' · '+esc(x.why):''}</td><td class="ra">${can('v:acct')&&x.val?money(x.val):''}</td><td>${st}${x.recvDate?' '+x.recvDate:''}</td><td class="ra">${b}</td></tr>`}).join('');
 return `<p class="mu">Send stock to another branch, or ask another branch for stock. Approved requests are <b>reserved</b> at the sending branch. Dispatched stock is held as <b>Inventory in Transit</b> until the other branch receives it.</p><div class="tb"><button onclick="xfNew()">+ New transfer</button><button class="b2" onclick="xfRequest()">+ Request stock</button><button class="b2" onclick="pullNow(true).then(render)">Refresh</button></div>
 <div class="tw pn"><table><tr><th>No.</th><th>Date</th><th>From</th><th>To</th><th>Items</th><th class="ra">Value</th><th>Status</th><th></th></tr>${rows||'<tr><td colspan="8" class="mu">No transfers yet.</td></tr>'}</table></div>`}
function xfNew(){if(!need('xfer'))return;if(S.branches.length<2)return alert('Add a second branch in Settings first.');xfDraft=[];xfModal('')}
function xfModal(to){const others=S.branches.filter(b=>b.id!==cur());to=to||others[0].id;
 modal(`<h3>New transfer from ${esc(brName(cur()))}</h3><div class="fg"><label>Send to branch<select id="xf_to">${others.map(b=>`<option value="${b.id}" ${b.id===to?'selected':''}>${esc(b.name)}</option>`).join('')}</select></label></div>
 <h4>Add a line</h4><div class="fg"><label>Product<select id="xf_p">${prodOpts().map(o=>`<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('')}</select></label><label>Take from<select id="xf_l">${locOpts().map(o=>`<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('')}</select></label><label>Lot / serial (blank = earliest expiry first)<input id="xf_lot"></label><label>Quantity<input id="xf_q" type="number" step="any" value="1"></label></div>
 <div class="ac"><button class="b2" onclick="xfAdd()">Add line</button></div>
 <div class="tw"><table><tr><th>Product</th><th>From</th><th>Lot</th><th>Qty</th><th></th></tr>${xfDraft.map((d,i)=>`<tr><td>${esc(prod(d.p).name)}</td><td>${esc(locName(d.loc))}</td><td>${esc(d.lot)}</td><td>${d.q}</td><td><button class="b2 sm" onclick="xfDraft.splice(${i},1);xfModal($('#xf_to').value)">✕</button></td></tr>`).join('')||'<tr><td colspan="5" class="mu">No lines yet.</td></tr>'}</table></div>
 <div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="xfSend()">Send transfer</button></div>`,'w')}
function xfAdd(){const p=$('#xf_p').value,loc=$('#xf_l').value,lot=cleanLot($('#xf_lot').value),q=+$('#xf_q').value;
 if(!(q>0))return alert('Quantity must be more than zero');
 const have=rowsAt(loc,p,lot).reduce((a,r)=>a+r.q,0),used=xfDraft.filter(d=>d.p===p&&d.loc===loc&&d.lot===lot).reduce((a,d)=>a+d.q,0);
 if(r3(used+q)>r3(have))return alert('Only '+r3(have-used)+' available at '+locName(loc)+(lot?' for lot '+lot:''));
 const rs=xfReserved(cur())[p]||0;if(rs>0&&r3(brTotal(cur(),p)-rs)<r3(xfDraft.filter(d=>d.p===p).reduce((a,d)=>a+d.q,0)+q))return alert('Part of this stock ('+rs+') is reserved for an approved transfer request.');
 xfDraft.push({p,loc,lot,q:r3(q)});xfModal($('#xf_to').value)}
function xfSend(){if(!need('xfer'))return;const to=$('#xf_to').value;if(!xfDraft.length)return alert('Add at least one line');if(!to||to===cur())return alert('Choose another branch');
 const n0=S.moves.length,j0=S.journals.length;
 try{const no=nextNo('XF'),lines=[];let val=0;
  for(const d of xfDraft){const rows=rowsAt(d.loc,d.p,d.lot),c=prod(d.p).cost||0;let n=d.q;
   for(const r of rows){if(n<=0)break;const t=r3(Math.min(r.q,n));mv(d.p,d.loc,-t,'xfer-out',no,c,r.lot);lines.push({p:d.p,loc:d.loc,lot:r.lot,q:t,cost:c});val+=t*c;n=r3(n-t)}
   if(n>0)throw new Error('Not enough stock for '+prod(d.p).name)}
  val=r2(val);je(no,'Transfer to '+brName(to),[{acc:'1250',dr:val},{acc:'1200',cr:val}]);
  S.xfers.push({id:nid('X'),no,date:today(),from:cur(),to,lines,val,status:'sent',by:U.id,byName:U.name,t:now(),u:now()});
  log('transfer sent',no+' to '+brName(to));xfDraft=[];closeM();save();render();if(CLOUD)pushNow()}
 catch(e){S.moves.length=n0;S.journals.length=j0;alert(e.message)}}
async function xfRecv(id,opts){if(!need('xfer'))return;if(CLOUD&&navigator.onLine){try{await pullNow(true)}catch(e){}}
 const x=getById('xfers',id);if(!x)return;if(x.status!=='sent')return alert('This transfer is already '+x.status+'.');if(x.to!==cur())return alert('Only '+brName(x.to)+' can receive this transfer.');
 const rec=recLoc()||S.locations.find(l=>l.branchId===cur());if(!rec)return alert('This branch has no storage location. Add one in Settings.');
 if(!opts&&!confirm('Receive '+x.no+' from '+brName(x.from)+' into '+rec.name+'?'))return;
 const n0=S.moves.length,j0=S.journals.length;
 try{if(!opts){x.lines.forEach(l=>mv(l.p,rec.id,l.q,'xfer-in',x.no,l.cost,l.lot));je(x.no,'Transfer received from '+brName(x.from),[{acc:'1200',dr:x.val},{acc:'1250',cr:x.val}]);
  x.status='received';x.recvDate=today();x.recvBy=U.name;touch(x);log('transfer received',x.no);save();render();if(CLOUD)pushNow();return}
  let rv=0,left=[];x.lines.forEach((l,i)=>{const q=r3(Math.min(l.q,Math.max(0,opts.recv[i]??l.q)));if(q>0){mv(l.p,rec.id,q,'xfer-in',x.no,l.cost,l.lot);rv+=q*l.cost}if(q<l.q)left.push({...l,q:r3(l.q-q)})});
  rv=r2(rv);const short=r2(x.val-rv),sq=r3(left.reduce((a,l)=>a+l.q,0));
  if(rv>0)je(x.no,'Transfer received from '+brName(x.from),[{acc:'1200',dr:rv},{acc:'1250',cr:rv}]);
  if(sq>0&&opts.mode==='follow'){(x.parts=x.parts||[]).push({date:today(),val:rv,by:U.name});x.lines=left;x.val=short}
  else{if(short>0)je(x.no,'Transfer shortage written off: '+(opts.why||''),[{acc:'5100',dr:short},{acc:'1250',cr:short}]);if(sq>0){x.disc=sq;x.discVal=short;x.discWhy=opts.why||''}x.status='received';x.recvDate=today();x.recvBy=U.name}
  touch(x);log('transfer received',x.no+(sq>0?' · short '+sq+' ('+(opts.mode)+')':''));save();render();if(CLOUD)pushNow()}
 catch(e){S.moves.length=n0;S.journals.length=j0;alert(e.message)}}
async function xfCancel(id){if(!need('xfer'))return;if(CLOUD&&navigator.onLine){try{await pullNow(true)}catch(e){}}
 const x=getById('xfers',id);if(!x)return;if(x.status!=='sent')return alert('This transfer is already '+x.status+', so it cannot be cancelled.');if(x.from!==cur())return alert('Only '+brName(x.from)+' can cancel this transfer.');
 if(!confirm('Cancel '+x.no+' and put the stock back?'))return;const n0=S.moves.length,j0=S.journals.length;
 try{x.lines.forEach(l=>mv(l.p,l.loc,l.q,'xfer-cancel',x.no,l.cost,l.lot));je(x.no,'Transfer cancelled',[{acc:'1200',dr:x.val},{acc:'1250',cr:x.val}]);
  x.status='cancelled';touch(x);log('transfer cancelled',x.no);save();render();if(CLOUD)pushNow()}
 catch(e){S.moves.length=n0;S.journals.length=j0;alert(e.message)}}
function putawayAll(){if(!need('stock.move'))return;if(!isWH())return alert('Put-away only happens in the warehouse. This branch is a shop: stock goes straight to the Shop Floor.');const rec=locOf('receiving');if(!rec)return alert('No RECEIVING BAY location.');
 const m=lotStock(cur()),jobs=[],skip=[];
 for(const k in m){const [l,p,lot]=k.split('|'),q=r3(m[k]);if(l!==rec.id||q<=0)continue;const to=suggestLoc(p);if(!to){skip.push(prod(p).name);continue}jobs.push({p,lot,q,to})}
 if(!jobs.length)return alert(skip.length?'No suggested location for: '+skip.join(', ')+'. Add a putaway rule or a free storage location.':'Nothing waiting for putaway.');
 if(!confirm('Put away '+jobs.length+' line(s) to their suggested locations?'+(skip.length?'\n\nNo location found for: '+skip.join(', '):'')))return;
 const ref=nextNo('TR');jobs.forEach(j=>{mv(j.p,rec.id,-j.q,'transfer',ref,0,j.lot);mv(j.p,j.to,j.q,'transfer',ref,0,j.lot)});log('putaway',ref+' '+jobs.length+' lines');save();render()}
function sweepToShop(){if(!need('stock.move'))return;const rec=locOf('receiving'),shop=locOf('shop');if(!rec||!shop)return alert('This branch needs a Shop Floor location.');
 const m=lotStock(cur()),jobs=[];for(const k in m){const [l,p,lot]=k.split('|'),q=r3(m[k]);if(l===rec.id&&q>0)jobs.push({p,lot,q})}
 if(!jobs.length)return alert('Nothing is left in the Receiving Bay.');if(!confirm('Move '+jobs.length+' line(s) from the Receiving Bay to the Shop Floor?'))return;
 const ref=nextNo('TR');jobs.forEach(j=>{mv(j.p,rec.id,-j.q,'transfer',ref,0,j.lot);mv(j.p,shop.id,j.q,'transfer',ref,0,j.lot)});log('moved to shop floor',ref+' '+jobs.length+' lines');save();render()}
function ruleForm(){if(!need('putaway.edit'))return;
 openForm('New putaway rule',[{k:'p',label:'Product (leave blank to use a category)',type:'select',opts:[['','—']].concat(prodOpts())},{k:'cat',label:'Category (if no product)'},{k:'loc',label:'Put in location',type:'select',opts:locOpts(['storage'])},{k:'cap',label:'Max units of the product at this location (0 = no limit)',type:'number',val:0},{k:'prio',label:'Priority (lower runs first)',type:'number',val:10}],o=>{
  if(!o.p&&!o.cat.trim())throw new Error('Choose a product or enter a category');if(o.p&&o.cat.trim())throw new Error('Use either a product or a category, not both');if(!o.loc)throw new Error('Choose a location');
  S.putrules.push({id:nid('PU'),branchId:cur(),kind:o.p?'product':'category',ref:o.p||o.cat.trim(),locId:o.loc,cap:o.cap,prio:o.prio,active:true,u:now()});log('putaway rule',(o.p?prod(o.p).name:o.cat)+' → '+locName(o.loc))})}
function ruleOff(id){if(!need('putaway.edit'))return;const r=S.putrules.find(x=>x.id===id);r.active=r.active===false;touch(r);save();render()}

/* adjustments and cycle counts */
function postAdjust(p,loc,lot,cnt,exp){lot=cleanLot(lot);const pr=prod(p);if(tracked(p)&&!lot)throw new Error('Enter the lot / serial number for '+pr.name);
 const m=lotStock(cur()),c0=r3(m[loc+'|'+p+'|'+lot]||0),d=r3(cnt-c0);if(!d)throw new Error('Counted quantity equals system quantity');
 if(pr.track==='serial'&&cnt>1)throw new Error('A serial number can only hold 0 or 1');
 if(lot&&!S.lots.some(x=>x.p===p&&x.no===lot)){if(d<0)throw new Error('Lot '+lot+' does not exist');S.lots.push({id:nid('LT'),p,no:lot,exp:exp||(pr.life>0?addDays(today(),pr.life):''),recv:today(),po:'',u:now()})}
 const v=r2(Math.abs(d)*pr.cost),ref=nextNo('ADJ');mv(p,loc,d,'adjust',ref,pr.cost,lot);
 je(ref,'Stock adjustment',d>0?[{acc:'1200',dr:v},{acc:'5100',cr:v}]:[{acc:'5100',dr:v},{acc:'1200',cr:v}]);log('stock adjust',pr.name+' at '+locName(loc)+(lot?' lot '+lot:'')+' '+(d>0?'+':'')+d);return d}
function postCount(loc,rows){const ref=nextNo('CNT'),lines=[];let gain=0,loss=0;
 rows.forEach(r=>{const d=r3(r.cnt-r.sys);if(!d)return;const c=prod(r.p).cost,v=r2(Math.abs(d)*c);mv(r.p,loc,d,'adjust',ref,c,r.lot);if(d>0)gain+=v;else loss+=v;lines.push({p:r.p,lot:r.lot,sys:r.sys,cnt:r.cnt,diff:d,cost:c})});
 if(!lines.length)throw new Error('No differences to post');
 je(ref,'Cycle count '+locName(loc),[{acc:'1200',dr:r2(gain)},{acc:'5100',cr:r2(gain)},{acc:'5100',dr:r2(loss)},{acc:'1200',cr:r2(loss)}]);
 S.counts.push({id:nid('CN'),no:ref,branchId:cur(),date:today(),t:now(),loc,lines,by:U.id,byName:U.name,u:now()});log('cycle count',ref+' '+locName(loc)+' · '+lines.length+' differences');return ref}
function countRows(loc){const m=lotStock(cur()),rows=[];for(const k in m){const [a,p,lot]=k.split('|'),q=r3(m[k]);if(a!==loc||!q)continue;rows.push({p,lot,q,exp:lot?lotExp(p,lot):''})}
 return rows.sort((a,b)=>prod(a.p).name.localeCompare(prod(b.p).name)||natCmp(a.lot,b.lot))}
function countForm(loc){if(!need('stock.adjust'))return;const L=locOpts();if(!L.length)return alert('No locations yet.');loc=loc||L[0][0];const rows=countRows(loc);window._cnt={loc,rows};
 window._cntD=inp=>{const r=_cnt.rows[+inp.dataset.i],d=r3(+inp.value-r.q);$('#cd'+inp.dataset.i).textContent=inp.value===''?'':(d>0?'+':'')+d};
 window._prCnt=()=>printDoc(docHTML('Count sheet · '+esc(locName(loc)),today(),['Item','Lot / expiry','System qty','Counted'],_cnt.rows.map(r=>[esc(prod(r.p).name),lotLabel(r.p,r.lot),r.q,'________'])));
 window._okCnt=()=>{const out=[];$$('#cn input').forEach(i=>{if(i.value==='')return;const r=_cnt.rows[+i.dataset.i];out.push({p:r.p,lot:r.lot,sys:r.q,cnt:+i.value})});
  if(!out.length)return alert('Enter at least one counted quantity');if(!confirm('Post '+out.length+' counted line(s)? Differences will adjust stock and the ledger.'))return;
  try{const ref=postCount(_cnt.loc,out);save();closeM();render();alert('Count '+ref+' posted.')}catch(e){alert(e.message)}};
 modal(`<h3>Cycle count</h3><div class="fg"><label>Location<select onchange="countForm(this.value)">${L.map(l=>`<option value="${l[0]}" ${l[0]===loc?'selected':''}>${esc(l[1])}</option>`).join('')}</select></label></div><p class="mu">Enter the quantity you counted. Leave a row blank to skip it. To record stock that is not listed, use Stock count / adjust.</p>
 <div class="tw"><table id="cn"><tr><th>Item</th><th>Lot / expiry</th><th>System</th><th>Counted</th><th>Diff</th></tr>${rows.map((r,i)=>`<tr><td>${esc(prod(r.p).name)}</td><td>${lotLabel(r.p,r.lot)}</td><td>${r.q}</td><td><input type="number" step="any" data-i="${i}" oninput="_cntD(this)"></td><td class="ra" id="cd${i}"></td></tr>`).join('')||'<tr><td colspan="5" class="mu">Nothing recorded at this location.</td></tr>'}</table></div>
 <div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button class="b2" onclick="_prCnt()">Print sheet</button><button onclick="_okCnt()">Post counts</button></div>`,true)}

/* reorder rules / replenishment */
function reorderRows(){const b=cur(),on={},inc={};for(const x of S.moves)if(x.branchId===b)on[x.p]=(on[x.p]||0)+x.q;
 S.po.filter(o=>o.branchId===b&&poOpen(o)).forEach(o=>o.lines.forEach(l=>inc[l.p]=(inc[l.p]||0)+Math.max(0,l.q-l.rec)));
 return S.products.filter(p=>!pHidden(p)&&p.reorder>0).map(p=>{const o=r3(on[p.id]||0),i=r3(inc[p.id]||0),tgt=p.max>0?p.max:p.reorder*2,pos=o+i;return{p,on:o,inc:i,need:pos<=p.reorder?Math.max(0,Math.ceil(tgt-pos)):0}}).filter(r=>r.need>0)}
function postReorder(items){const g={},skip=[];
 items.forEach(x=>{const p=prod(x.p);if(!p.vendor){skip.push(p.name);return}(g[p.vendor]=g[p.vendor]||[]).push({p:x.p,q:x.q,c:vprice(p.vendor,x.p,x.q)??p.cost,d:0,rec:0,billed:0})});
 const made=[];for(const v in g){const rec={id:nid('PO'),no:nextNo('PO'),branchId:cur(),date:today(),t:now(),vendorId:v,x:{},lines:g[v],status:'draft',u:now(),by:U.id};S.po.push(rec);made.push(rec.no);fire('po.created',rec)}
 if(made.length)log('reorder POs',made.join(', '));return{made,skip}}
function makeReorder(){if(!need('po.create'))return;const items=$$('#rp tr[data-p]').filter(t=>t.querySelector('.rk').checked).map(t=>({p:t.dataset.p,q:+t.querySelector('.rn').value||0})).filter(x=>x.q>0);
 if(!items.length)return alert('Nothing selected');const r=postReorder(items);save();render();
 alert((r.made.length?'Created RFQs: '+r.made.join(', ')+'. Review and confirm them under Purchases.':'No purchase orders created.')+(r.skip.length?'\nNo preferred vendor set for: '+r.skip.join(', ')+' (set one under Products).':''))}

/* landed costs */
function postLanded(o,vendorId,desc,amt,split){const ls=o.lines.map((l,i)=>({l,i})).filter(x=>x.l.rec>0);if(!ls.length)throw new Error('Nothing has been received on this order yet');
 amt=r2(amt);if(!(amt>0))throw new Error('Enter the cost amount');
 const basis=ls.map(x=>split==='qty'?x.l.rec:x.l.rec*lc(x.l)),sum=basis.reduce((a,b)=>a+b,0);if(!(sum>0))throw new Error('Cannot split: the received value is zero');
 let left=amt;const alloc=ls.map((x,k)=>{const sh=k===ls.length-1?left:r2(amt*basis[k]/sum);left=r2(left-sh);return{p:x.l.p,i:x.i,amt:sh}});
 let inv=0,cogs=0;
 alloc.forEach(a=>{const l=o.lines[a.i],p=prod(a.p),oh=Math.max(totalQty(a.p),0),f=l.rec>0?Math.min(oh,l.rec)/l.rec:0,ip=r2(a.amt*f),cp=r2(a.amt-ip);inv=r2(inv+ip);cogs=r2(cogs+cp);if(oh>0&&ip){p.cost=r2(p.cost+ip/oh);p.u=now()}});
 const bill={id:nid('BL'),no:nextNo('BILL'),branchId:cur(),poId:'',vendorId,date:today(),t:now(),net:amt,tax:0,total:amt,landed:true,ref:o.no,memo:desc,u:now()};S.bills.push(bill);
 je('Landed cost '+o.no,desc,[{acc:'1200',dr:inv},{acc:'5000',dr:cogs},{acc:'2100',cr:amt}]);
 (o.landed=o.landed||[]).push({id:nid('LC'),date:today(),desc,amt,vendorId,split,bill:bill.no,alloc});touch(o);log('landed cost',o.no+' '+desc+' '+amt);return bill}
function landedForm(id){if(!need('landed.cost'))return;const o=getById('po',id);if(o.branchId!==cur())return alert('Add landed costs at the branch that received this order.');
 const vs=S.partners.filter(p=>p.type!=='customer').map(p=>[p.id,p.name]);if(!vs.length)return alert('Add a vendor in Contacts first (the freight or customs company).');
 openForm('Landed cost · '+o.no,[{k:'v',label:'Who is owed (vendor)',type:'select',opts:vs,val:o.vendorId},{k:'desc',label:'Description (freight, customs duty…)',val:'Freight'},{k:'amt',label:'Amount (a payable bill is created)',type:'number',val:0},{k:'split',label:'Split across received lines by',type:'select',opts:[['value','Value received'],['qty','Quantity received']]}],f=>{postLanded(o,f.v,f.desc||'Landed cost',f.amt,f.split)},'Post cost')}

/* pick waves */
const waveState=w=>w.doIds.every(i=>{const d=getById('dos',i);return !d||d.status!=='draft'})?'picked':'open';
function postPick(d,pk,iss){d.picks=pk;pk.forEach(x=>{mv(x.p,x.loc,-x.q,'pick',d.no,0,x.lot);mv(x.p,iss.id,x.q,'pick',d.no,0,x.lot)});d.status='picked';touch(d)}
function confirmPick(id){if(!need('do.pick'))return;const d=getById('dos',id),iss=locOf('issuing');if(!iss)return alert('No ISSUING BAY location.');
 let pk;try{pk=allocate(d)}catch(e){return alert(e.message)}postPick(d,pk,iss);save();render()}
function wavePicks(w){const av=availList(cur(),'storage'),m=[];
 w.doIds.forEach(i=>{const d=getById('dos',i);if(!d)return;const pk=d.status==='draft'?allocate(d,av):(d.picks||[]);pk.forEach(x=>m.push({...x,no:d.no}))});return m}
function printWave(id){const w=S.waves.find(x=>x.id===id);let m;try{m=wavePicks(w)}catch(e){return alert(e.message)}
 const g={};m.forEach(x=>{const k=x.loc+'|'+x.p+'|'+x.lot,r=g[k]=g[k]||{...x,q:0,nos:[]};r.q=r3(r.q+x.q);if(!r.nos.includes(x.no))r.nos.push(x.no)});
 printDoc(docHTML('Pick Wave '+w.no,w.date+' · '+w.doIds.length+' orders',['Location','Item','Lot / expiry','Qty','For orders','Picked'],Object.values(g).sort((a,b)=>natCmp(locName(a.loc),locName(b.loc))).map(x=>[esc(locName(x.loc)),esc(prod(x.p).name),lotLabel(x.p,x.lot),x.q,esc(x.nos.join(', ')),'☐'])))}
function confirmWave(id){if(!need('do.pick'))return;const w=S.waves.find(x=>x.id===id),iss=locOf('issuing');if(!iss)return alert('No ISSUING BAY location.');
 try{const av=availList(cur(),'storage'),plan=[];w.doIds.forEach(i=>{const d=getById('dos',i);if(d&&d.status==='draft')plan.push([d,allocate(d,av)])});
  if(!plan.length)return alert('Nothing left to pick in this wave.');plan.forEach(([d,pk])=>postPick(d,pk,iss));touch(w);log('wave picked',w.no);save();render()}catch(e){alert(e.message)}}
function waveForm(){if(!need('do.pick'))return;const ds=S.dos.filter(d=>d.branchId===cur()&&d.status==='draft').sort((a,b)=>a.t-b.t);if(!ds.length)return alert('There are no draft delivery orders to batch.');
 window._okWave=()=>{const ids=$$('#wv input:checked').map(i=>i.dataset.id);if(!ids.length)return alert('Select at least one order');
  try{const w={id:nid('W'),no:nextNo('WAVE'),branchId:cur(),date:today(),t:now(),doIds:ids,u:now()};wavePicks(w);S.waves.push(w);log('pick wave',w.no+' · '+ids.length+' orders');closeM();save();render();printWave(w.id)}catch(e){alert(e.message)}};
 modal(`<h3>New pick wave</h3><p class="mu">Tick the delivery orders to pick together. One combined pick list is printed, sorted by location.</p><div class="tw"><table id="wv"><tr><th></th><th>Order</th><th>Customer</th><th>Value</th></tr>${ds.map(d=>`<tr><td><input type="checkbox" style="width:auto" data-id="${d.id}" checked></td><td>${d.no}</td><td>${esc(pn(d.custId))}</td><td>${money(doVal(d))}</td></tr>`).join('')}</table></div><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_okWave()">Create wave &amp; print</button></div>`,true)}
function wavePanel(){const ws=S.waves.filter(inS).sort((a,b)=>b.t-a.t).slice(0,10);if(!ws.length)return'';
 return `<div class="pn"><h3>Pick waves</h3><div class="tw"><table><tr><th>Wave</th><th>Date</th><th>Orders</th><th>Status</th><th></th></tr>${ws.map(w=>{const st=waveState(w),mine=w.branchId===cur();return `<tr><td>${w.no}</td><td>${w.date}</td><td>${w.doIds.map(i=>esc((getById('dos',i)||{no:'?'}).no)).join(', ')}</td><td><span class="tag ${st}">${st}</span></td><td class="ra"><button class="b2 sm" onclick="printWave('${w.id}')">Pick list</button> ${mine&&st==='open'?B('do.pick',`<button class="sm" onclick="confirmWave('${w.id}')">Confirm all picked</button>`):''}</td></tr>`}).join('')}</table></div></div>`}

/* returns with lots */
function retLots(src,srcType,x){let srcL;
 if(srcType==='sale')srcL=(src.lines[x.i]||{}).lots||[];
 else{const d=getById('dos',src.doId),m={};((d&&d.picks)||[]).filter(k=>k.p===x.p).forEach(k=>m[k.lot||'']=(m[k.lot||'']||0)+k.q);srcL=Object.keys(m).map(k=>({lot:k,q:m[k]}))}
 const used={};S.returns.filter(r=>r.kind==='cust'&&r.srcId===src.id).forEach(r=>r.lines.filter(l=>l.i===x.i&&l!==x).forEach(l=>(l.lots||[]).forEach(y=>used[y.lot]=(used[y.lot]||0)+y.q)));
 let n=x.q;const out=[];
 for(const s of srcL){const room=r3(s.q-(used[s.lot]||0));if(room<=0)continue;const t=r3(Math.min(room,n));out.push({lot:s.lot,q:t});n=r3(n-t);if(n<=0)break}
 if(n>0)out.push({lot:'',q:n});return out}
function vrParts(o,l,q,loc){const m=lotStock(cur()),parts=[],here={};let n=q;
 for(const k in m){const [a,p,lot]=k.split('|');if(a===loc&&p===l.p&&r3(m[k])>0)here[lot]=r3(m[k])}
 const order=(l.recLots||[]).slice().reverse().map(x=>x.lot);Object.keys(here).forEach(k=>{if(!order.includes(k))order.push(k)});
 for(const lot of order){if(n<=0)break;const room=here[lot]||0;if(room<=0)continue;const t=r3(Math.min(room,n));parts.push({lot,q:t});here[lot]=r3(room-t);n=r3(n-t)}
 if(n>0)parts.push({lot:'',q:n});return parts}
function vrTake(l,q){let n=q;const a=l.recLots||[];for(let i=a.length-1;i>=0&&n>0;i--){const t=Math.min(a[i].q,n);a[i].q=r3(a[i].q-t);n=r3(n-t)}l.recLots=a.filter(x=>x.q>0)}

/* inventory page */
let stockLim=200;
const lastN=(arr,f,n)=>{const o=[];for(let i=arr.length-1;i>=0&&o.length<n*4;i--)if(f(arr[i]))o.push(arr[i]);return o.sort((a,b)=>b.t-a.t).slice(0,n)};
function stockPage(){if((invTab==='price'&&!can('prod.edit'))||(invTab==='xfer'&&!can('xfer')))invTab='stock';
 const tabs=`<div class="tabs"><button class="${invTab==='dash'?'on':''}" onclick="invTab='dash';q='';render()">Dashboard</button><button class="${invTab==='stock'?'on':''}" onclick="invTab='stock';q='';render()">Stock</button>${can('v:stock')?`<button class="${invTab==='ovw'?'on':''}" onclick="invTab='ovw';q='';render()">Overview</button>`:''}${can('stock.adjust')?`<button class="${invTab==='count'?'on':''}" onclick="invTab='count';q='';render()">Counts</button>`:''}${can('xfer')?`<button class="${invTab==='xfer'?'on':''}" onclick="invTab='xfer';q='';render()">Branch transfers</button>`:''}${can('v:stock')?`<button class="${invTab==='var'?'on':''}" onclick="invTab='var';q='';render()">Variants</button>`:''}${can('v:stock')?`<button class="${invTab==='ask'?'on':''}" onclick="invTab='ask';q='';render()">Ask</button>`:''}${can('v:stock')?`<button class="${invTab==='appr'?'on':''}" onclick="invTab='appr';q='';render()">Approvals${adjPending()?' ('+adjPending()+')':''}</button><button class="${invTab==='rules'?'on':''}" onclick="invTab='rules';q='';render()">Rules</button>`:''}${can('v:stock')?`<button class="${invTab==='rep'?'on':''}" onclick="invTab='rep';q='';render()">Reports</button>`:''}${can('v:stock')?`<button class="${invTab==='fc'?'on':''}" onclick="invTab='fc';q='';render()">Forecast</button>`:''}${can('v:stock')?`<button class="${invTab==='exp'?'on':''}" onclick="invTab='exp';q='';render()">Expiry &amp; recalls</button>`:''}${can('v:cost')?`<button class="${invTab==='val'?'on':''}" onclick="invTab='val';q='';render()">Valuation</button>`:''}${can('prod.edit')?`<button class="${invTab==='price'?'on':''}" onclick="invTab='price';q='';render()">Pricing</button>`:''}</div>`;
 if(invTab==='dash')return `${tabs}${invDashPage()}`;
 if(invTab==='ovw'&&can('v:stock'))return `${tabs}${ovPage()}`;
 if(invTab==='val')return `${tabs}${valPage()}`;
 if(invTab==='exp')return `${tabs}${expPage()}`;
 if(invTab==='fc')return `${tabs}${fcPage()}`;
 if(invTab==='rep')return `${tabs}${repPage()}`;
 if(invTab==='appr')return `${tabs}${appPage()}`;
 if(invTab==='ask')return `${tabs}${askPage()}`;
 if(invTab==='var')return `${tabs}${varsPage()}`;
 if(invTab==='rules')return `${tabs}<h2>Inventory rules</h2>${ro()}${rulesPage()}`;
 if(invTab==='xfer')return `<h2>Inventory</h2>${ro()}${tabs}${xferPage()}`;
 if(invTab==='count')return countPage().replace('<h2>Inventory</h2>',`<h2>Inventory</h2>${tabs}`);
 if(invTab==='price')return `<h2>Inventory</h2>${ro()}${tabs}${pricingPage()}`;
 const idx=stockIdx(),T=tot(),by={};
 const allS=S.products.filter(p=>!p.del&&match(p.sku+p.name)),shownS=allS.slice(0,stockLim),want=new Set(shownS.map(p=>p.id));
 for(const k in idx){if(!idx[k])continue;const [l,p]=k.split('|');if(!want.has(p))continue;(by[p]=by[p]||[]).push(locName(l)+': '+(+idx[k].toFixed(3)))}
 const rows=shownS.map(p=>`<tr><td>${esc(p.sku)}</td><td>${esc(p.name)}${p.track&&p.track!=='none'?' <span class="tag">'+(p.track==='lot'?'lots':'serials')+'</span>':''}</td><td><b>${+(T[p.id]||0).toFixed(3)}</b> ${esc(p.uom)}</td><td>${can('v:acct')?money((T[p.id]||0)*p.cost):''}</td><td class="mu">${(by[p.id]||[]).join(' · ')}</td></tr>`).join('');
 const rec=locOf('receiving'),lm=lotStock(cur()),wait=[];
 if(rec)for(const k in lm){const [l,p,lot]=k.split('|'),q=r3(lm[k]);if(l===rec.id&&q>0)wait.push({p,lot,q})}
 const lots=lotRowsAll().filter(r=>r.q!==0&&match(prod(r.p).name+r.lot)).sort((a,b)=>(a.exp||'9999').localeCompare(b.exp||'9999')||natCmp(a.lot,b.lot));
 const hist=lastN(S.moves,inS,40).map(m=>`<tr><td>${m.date}</td><td>${esc(prod(m.p).name)}</td><td>${esc(m.lot||'')}</td><td>${esc(locName(m.loc))}</td><td>${m.q>0?'+':''}${+m.q.toFixed(3)}</td><td>${m.type}</td><td>${esc(m.ref||'')}</td></tr>`).join('');
 const rr=can('po.create')?reorderRows():[],pr=S.putrules.filter(r=>r.branchId===cur()),cn=S.counts.filter(inS).sort((a,b)=>b.t-a.t).slice(0,8);
 return `<h2>Inventory</h2>${ro()}${tabs}<div class="tb">${search('Search product or lot')}${B('stock.move','<button onclick="xferForm()">Transfer</button>')}${B('stock.adjust','<button class="b2" onclick="adjForm()">Stock count / adjust</button><button class="b2" onclick="countForm()">Cycle count</button>')}</div>
 ${wait.length&&!isWH()?`<div class="pn"><h3>Old stock left in the Receiving Bay</h3><p class="mu">This branch is a shop, so there is no put-away. Move this stock to the Shop Floor once.</p><div class="tb">${B('stock.move','<button onclick="sweepToShop()">Move all to Shop Floor</button>')}</div><div class="tw"><table>${wait.slice(0,100).map(w=>`<tr><td>${esc(prod(w.p).name)}</td><td>${lotLabel(w.p,w.lot)}</td><td>${w.q}</td></tr>`).join('')}</table>${wait.length>100?`<p class="mu" style="padding:8px">Showing 100 of ${wait.length} lines.</p>`:''}</div></div>`:''}
 ${wait.length&&isWH()?`<div class="pn"><h3>Waiting for putaway (Receiving Bay)</h3><div class="tb">${B('stock.move','<button onclick="putawayAll()">Put away all to suggested locations</button>')}</div><div class="tw"><table>${wait.slice(0,100).map(w=>{const sug=suggestLoc(w.p);return `<tr><td>${esc(prod(w.p).name)}</td><td>${lotLabel(w.p,w.lot)}</td><td>${w.q}</td><td class="mu">${sug?'suggested: '+esc(locName(sug)):'no suggestion'}</td><td class="ra">${B('stock.move',`<button class="sm" onclick="xferForm('${w.p}','${rec.id}','${w.lot}')">Put away</button>`)}</td></tr>`}).join('')}</table>${wait.length>100?`<p class="mu" style="padding:8px">Showing 100 of ${wait.length} waiting lines. "Put away all" handles every line.</p>`:''}</div></div>`:''}
 ${rr.length?`<div class="pn"><h3>Replenishment (below reorder level)</h3><div class="tw"><table id="rp"><tr><th></th><th>Product</th><th>On hand</th><th>On order</th><th>Min / max</th><th>Vendor</th><th>Order qty</th></tr>${rr.map(r=>`<tr data-p="${r.p.id}"><td><input type="checkbox" class="rk" style="width:auto" checked></td><td>${esc(r.p.name)}</td><td>${r.on}</td><td>${r.inc}</td><td>${r.p.reorder} / ${r.p.max||'auto'}</td><td>${r.p.vendor?esc(pn(r.p.vendor)):'<span class="low">none set</span>'}</td><td><input class="rn dn" type="number" step="any" value="${r.need}"></td></tr>`).join('')}</table></div><div class="ac"><button onclick="makeReorder()">Create RFQs</button></div></div>`:''}
 <div class="tw pn"><table><tr><th>SKU</th><th>Product</th><th>On hand</th><th>Value</th><th>By location</th></tr>${rows||'<tr><td colspan="5" class="mu">No products.</td></tr>'}</table>${allS.length>stockLim?`<p class="mu" style="padding:8px">Showing ${stockLim} of ${allS.length}. Search to narrow the list, or <a href="#" onclick="stockLim+=500;render();return false">show 500 more</a>.</p>`:''}</div>
 ${lots.length?`<div class="pn"><h3>Lots &amp; serials</h3><div class="tw"><table><tr><th>Product</th><th>Lot / serial</th><th>Qty</th><th>Expiry</th><th></th><th>Where</th></tr>${lots.map(r=>`<tr><td>${esc(prod(r.p).name)}</td><td>${esc(r.lot)||'<span class="mu">no lot</span>'}</td><td class="${r.q<0?'low':''}">${r.q}</td><td>${r.exp||''}</td><td>${r.exp?expTag(r.exp):''}</td><td class="mu">${esc(r.locs.join(' · '))}</td></tr>`).join('')}</table></div></div>`:''}
 <div class="pn"><h3>Putaway rules</h3><div class="tb">${B('putaway.edit','<button class="b2" onclick="ruleForm()">+ Rule</button>')}</div>${pr.length?`<div class="tw"><table><tr><th>Applies to</th><th>Location</th><th>Limit</th><th>Priority</th><th></th></tr>${pr.map(r=>`<tr><td>${r.kind==='product'?esc(prod(r.ref).name):'Category: '+esc(r.ref)}</td><td>${esc(locName(r.locId))}</td><td>${r.cap||'none'}</td><td>${r.prio}</td><td class="ra">${r.active===false?'<span class="tag">off</span> ':''}${B('putaway.edit',`<button class="b2 sm" onclick="ruleOff('${r.id}')">${r.active===false?'Turn on':'Turn off'}</button>`)}</td></tr>`).join('')}</table></div>`:'<p class="mu">No rules yet. Without rules, putaway suggests the location that already holds the product, then the first empty storage location.</p>'}</div>
 ${cn.length?`<div class="pn"><h3>Recent cycle counts</h3><div class="tw"><table><tr><th>No.</th><th>Date</th><th>Location</th><th>Differences</th><th>By</th></tr>${cn.map(c=>`<tr><td>${c.no}</td><td>${c.date}</td><td>${esc(locName(c.loc))}</td><td>${c.lines.map(l=>esc(prod(l.p).name)+(l.lot?' ('+esc(l.lot)+')':'')+' '+(l.diff>0?'+':'')+l.diff).join(', ')}</td><td>${esc(c.byName||'')}</td></tr>`).join('')}</table></div></div>`:''}
 <div class="pn"><h3>Recent movements</h3><div class="tw"><table><tr><th>Date</th><th>Product</th><th>Lot</th><th>Location</th><th>Qty</th><th>Type</th><th>Ref</th></tr>${hist}</table></div></div>`}

/* dashboard expiry panel */
function expPanel(){if(!can('v:stock')||!S.lots.length)return'';const rows=lotRowsAll().filter(r=>r.q>0&&r.exp&&daysTo(r.exp)<=30).sort((a,b)=>a.exp.localeCompare(b.exp)).slice(0,10);
 return rows.length?`<div class="pn"><h3>Expired or expiring within 30 days</h3><div class="tw"><table><tr><th>Product</th><th>Lot</th><th>Qty</th><th>Expiry</th><th></th></tr>${rows.map(r=>`<tr><td>${esc(prod(r.p).name)}</td><td>${esc(r.lot)}</td><td>${r.q}</td><td>${r.exp}</td><td>${expTag(r.exp)}</td></tr>`).join('')}</table></div></div>`:''}

