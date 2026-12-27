/* ============ counting: sessions, blind counts, ABC schedule, recounts, approval, accuracy ============ */
/* A count session freezes the system quantity when it starts. Counters enter what they see (blind hides the system figure). On review the
   differences show; a line can be sent for recount; every difference needs a reason; above the approval limit a second person must post it.
   Posting adjusts stock by (counted - frozen system quantity), so sales made while counting are not lost. */
if(!COLL.includes('csess'))COLL.push('csess');
const CS_WHY=[['miscount','Earlier miscount or entry error'],['theft','Suspected theft or loss'],['damage','Damage or spoilage'],['receiving','Receiving error'],['unrecorded','Unrecorded sale or issue'],['other','Other']];
const csLim=()=>Math.max(0,+S.settings.countLimit||0);
function abcMap(){const since=addDays(today(),-90),v={};for(const m of S.moves){if(m.q>=0||m.date<since||!['sale','delivery','pick','pos'].includes(m.type))continue;v[m.p]=(v[m.p]||0)-m.q*(m.cost||(getById('products',m.p)||{}).cost||0)}
 const arr=Object.entries(v).sort((a,b)=>b[1]-a[1]),tot=arr.reduce((s,x)=>s+x[1],0),map={};let run=0;for(const [p,x] of arr){run+=x;map[p]=run-x<tot*0.8?'A':run-x<tot*0.95?'B':'C'}return map}
const CS_DAYS=()=>Object.assign({A:30,B:90,C:180},S.settings.abcDays||{});
function lastCounted(){const m={};for(const c of S.csess)if(c.status==='posted'||c.status==='review')for(const l of c.lines)if(l.cnt!==null&&l.cnt!==undefined){const d=c.date;if(!m[l.p]||m[l.p]<d)m[l.p]=d}return m}
function dueItems(){const abc=abcMap(),last=lastCounted(),D=CS_DAYS(),td=today(),out=new Set();
 for(const p of S.products){if(pHidden(p))continue;const c=abc[p.id]||'C',l=last[p.id];if(!l||dayDiff(l,td)>=D[c])out.add(p.id)}return out}
function csRows(locs,mode,n){const m=lotStock(cur()),rows=[],abc=mode&&mode.startsWith('abc')?abcMap():null,due=mode==='due'?dueItems():null,set=new Set(locs);
 for(const k in m){const [l,p,lot]=k.split('|'),q=r3(m[k]);if(!set.has(l)||!q)continue;const pr=getById('products',p);if(!pr||pr.del)continue;
  if(abc&&(abc[p]||'C')!==mode.slice(4))continue;if(due&&!due.has(p))continue;rows.push({p,lot,loc:l,sys:q})}
 let out=rows.sort((a,b)=>prod(a.p).name.localeCompare(prod(b.p).name)||natCmp(a.loc,b.loc)||natCmp(a.lot,b.lot));
 if(mode==='random'){const a=out.slice();for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]]}out=a.slice(0,Math.max(1,n||20))}
 return out.map((r,i)=>Object.assign({id:i+1,cnt:null,by:'',t:0,hist:[],why:'',note:'',recount:false},r))}
function csNew(){if(!need('stock.adjust'))return;const locs=S.locations.filter(l=>l.branchId===cur()&&!l.del&&!CONT.has(l.type)&&!['receiving','quarantine'].includes(l.type));
 openForm('New count session',[{k:'loc',label:'Where',type:'select',opts:[['*','Everything in this branch']].concat(locs.map(l=>[l.id,l.name])),val:'*'},
  {k:'mode',label:'Which items',type:'select',opts:[['all','All items'],['abcA','ABC class A (top sellers, 80% of value)'],['abcB','ABC class B'],['abcC','ABC class C'],['due','Only items due by the ABC schedule'],['random','Random sample']],val:'all'},
  {k:'n',label:'How many (random sample only)',type:'number',val:20},{k:'blind',label:'Blind count (hide the system quantity from counters)',type:'select',opts:[['1','Yes, blind'],['0','No']],val:'1'}],o=>{
  const ids=o.loc==='*'?locs.map(l=>l.id):[o.loc],lines=csRows(ids,o.mode,o.n);if(!lines.length)throw new Error('No stock found for that choice, so there is nothing to count.');if(lines.length>3000)throw new Error('That is '+lines.length+' lines. Count one location at a time (limit 3000).');
  const c={id:nid('CS'),no:nextNo('CS'),branchId:cur(),date:today(),t:now(),by:U?U.id:'',byName:U?U.name:'',mode:o.mode,blind:o.blind==='1',locs:ids,status:'counting',lines,u:now()};S.csess.push(c);log('count session',c.no+' · '+lines.length+' lines'+(c.blind?' · blind':''));setTimeout(()=>csOpen(c.id),0)},'Start')}
const csLineVal=l=>r2(((l.cnt===null||l.cnt===undefined)?0:r3(l.cnt-l.sys))*((getById('products',l.p)||{}).cost||0));
function csOpen(id){const c=getById('csess',id);if(!c)return;const rev=c.status==='review',done=c.status==='posted'||c.status==='cancelled',hide=c.blind&&c.status==='counting',cc=can('v:cost');
 window._csCur=id;
 const rows=c.lines.slice(0,600).map((l,i)=>{const d=(l.cnt===null||l.cnt===undefined)?null:r3(l.cnt-l.sys),pr=getById('products',l.p)||{name:l.p};
  return `<tr${l.recount?' style="background:#fff7ed"':''}><td>${esc(pr.name)}</td><td>${lotLabel(l.p,l.lot)}</td><td>${esc(locName(l.loc))}</td>${hide?'':`<td class="ra">${l.sys}</td>`}<td>${done||rev?(l.cnt===null||l.cnt===undefined?'—':l.cnt):`<input type="number" step="any" min="0" style="max-width:90px" data-i="${i}" value="${l.cnt===null||l.cnt===undefined?'':l.cnt}" onchange="_csSet(${i},this.value)">`}</td>${hide?'':`<td class="ra ${d?'low':''}">${d===null?'':(d>0?'+':'')+d}</td>${cc?`<td class="ra">${d?money(csLineVal(l)):''}</td>`:''}<td>${rev&&d?`<select onchange="_csWhy(${i},this.value)"><option value="">Reason…</option>${CS_WHY.map(x=>`<option value="${x[0]}" ${l.why===x[0]?'selected':''}>${x[1]}</option>`).join('')}</select> <label style="white-space:nowrap"><input type="checkbox" style="width:auto" ${l.recount?'checked':''} onchange="_csRecount(${i},this.checked)"> recount</label>`:esc(l.why||'')}</td>`}<td class="mu">${l.hist.length?'was '+l.hist.join(', '):''}</td></tr>`}).join('');
 const counted=c.lines.filter(l=>l.cnt!==null&&l.cnt!==undefined).length;
 modal(`<h3>Count ${esc(c.no)} <span class="tag">${c.status}</span>${c.blind?' <span class="tag partial">blind</span>':''}</h3><p class="mu">${c.lines.length} lines · ${counted} counted · started ${c.date} by ${esc(c.byName)}${hide?'. The system quantity is hidden until you submit for review.':''}</p>
 <div class="tw" style="max-height:50vh;overflow:auto"><table><tr><th>Item</th><th>Lot</th><th>Location</th>${hide?'':'<th class="ra">System</th>'}<th>Counted</th>${hide?'':`<th class="ra">Difference</th>${cc?'<th class="ra">Value</th>':''}<th>Reason</th>`}<th></th></tr>${rows}</table></div>${c.lines.length>600?'<p class="mu">First 600 lines shown.</p>':''}
 <div class="ac"><button class="b2" onclick="closeM()">Close</button>${done?'':`<button class="b2" onclick="_csPrint()">Print sheet</button><button class="b2" onclick="_csAdd()">+ Unlisted item</button><button class="b2" style="color:var(--er)" onclick="_csCancel()">Cancel count</button>`}${c.status==='counting'?'<button onclick="_csSubmit()">Submit for review</button>':''}${rev?'<button class="b2" onclick="_csReopen()">Send recounts back</button><button onclick="_csPost()">Post adjustments</button>':''}</div>`,true)}
window.csOpen=csOpen;
const csCur=()=>getById('csess',window._csCur);
window._csSet=(i,v)=>{const c=csCur();if(!c||c.status!=='counting')return;const l=c.lines[i];if(v===''){l.cnt=null;return}const x=+v;if(!(x>=0)||(prod(l.p).track==='serial'&&x>1)){alert('Enter 0 or a positive quantity'+(prod(l.p).track==='serial'?' (a serial number holds 0 or 1)':'')+'.');return}if(l.cnt!==null&&l.cnt!==undefined&&l.cnt!==x)l.hist.push(l.cnt);l.cnt=x;l.by=U?U.id:'';l.t=now();c.u=now();save()};
window._csWhy=(i,v)=>{const c=csCur();c.lines[i].why=v;c.u=now();save()};window._csRecount=(i,on)=>{const c=csCur();c.lines[i].recount=on;c.u=now();save()};
window._csPrint=()=>{const c=csCur();printDoc(docHTML('Count sheet '+esc(c.no),c.date,['Item','Lot','Location'].concat(c.blind?[]:['System']).concat(['Counted']),c.lines.map(l=>[esc(prod(l.p).name),lotLabel(l.p,l.lot),esc(locName(l.loc))].concat(c.blind?[]:[l.sys]).concat(['________']))))};
window._csSubmit=()=>{const c=csCur();if(c.status!=='counting')return;const n=c.lines.filter(l=>l.cnt!==null&&l.cnt!==undefined).length;if(!n)return alert('Count at least one line first.');
 if(n<c.lines.length&&!confirm((c.lines.length-n)+' line(s) were not counted and will be left unchanged. Submit anyway?'))return;c.status='review';c.submitBy=U?U.id:'';c.u=now();log('count submitted',c.no);save();csOpen(c.id)};
window._csReopen=()=>{const c=csCur();const rc=c.lines.filter(l=>l.recount);if(!rc.length)return alert('Tick "recount" on the lines to send back.');rc.forEach(l=>{if(l.cnt!==null&&l.cnt!==undefined)l.hist.push(l.cnt);l.cnt=null;l.recount=false;l.why=''});c.status='counting';c.u=now();log('count recount requested',c.no+' · '+rc.length+' lines');save();csOpen(c.id)};
window._csCancel=()=>{const c=csCur();if(!confirm('Cancel this count? Nothing will be adjusted.'))return;c.status='cancelled';c.u=now();log('count cancelled',c.no);save();closeM();render()};
window._csAdd=()=>{const c=csCur();if(!c||c.status==='posted')return;openForm('Add an item that was not on the sheet',[{k:'p',label:'Product',type:'select',opts:prodOpts()},{k:'loc',label:'Location',type:'select',opts:locOpts(),val:c.locs[0]},{k:'lot',label:'Lot / serial (if tracked)'},{k:'cnt',label:'Quantity counted',type:'number',val:1}],o=>{
  const lot=cleanLot(o.lot),pr=prod(o.p);if(tracked(o.p)&&!lot)throw new Error('Enter the lot or serial number for '+pr.name);if(!(o.cnt>=0))throw new Error('Enter the quantity counted');
  if(lot&&!S.lots.some(z=>z.p===o.p&&z.no===lot))throw new Error('Lot '+lot+' does not exist yet. Receive it first.');
  if(c.lines.some(l=>l.p===o.p&&l.loc===o.loc&&l.lot===lot))throw new Error('That item is already on the sheet.');
  const sys=r3(lotStock(cur())[o.loc+'|'+o.p+'|'+lot]||0);c.lines.push({id:c.lines.length+1,p:o.p,lot,loc:o.loc,sys,cnt:o.cnt,by:U?U.id:'',t:now(),hist:[],why:'',note:'unlisted',recount:false});c.u=now();log('count unlisted item',c.no+' '+pr.name);setTimeout(()=>csOpen(c.id),0)},'Add')};
window._csPost=()=>{if(!need('stock.adjust'))return;const c=csCur();if(!c||c.status!=='review')return;const L=c.lines.filter(l=>l.cnt!==null&&l.cnt!==undefined&&r3(l.cnt-l.sys)!==0);
 if(c.lines.some(l=>l.recount))return alert('Some lines are marked for recount. Send them back first.');
 const noWhy=L.find(l=>!l.why);if(noWhy)return alert('Choose a reason for every difference ('+prod(noWhy.p).name+' has none).');
 const lim=csLim();if(lim>0){const big=L.filter(l=>Math.abs(csLineVal(l))>=lim);if(big.some(l=>l.by===(U&&U.id)||c.submitBy===(U&&U.id)))return alert('Differences of '+money(lim)+' or more must be posted by someone who did not count them or submit the count.')}
 if(!L.length){c.status='posted';c.postedAt=now();c.u=now();log('count posted',c.no+' · no differences');save();return csOpen(c.id)}
 const live=lotStock(cur());for(const l of L){const d=r3(l.cnt-l.sys);if(r3((live[l.loc+'|'+l.p+'|'+l.lot]||0)+d)<0)return alert(prod(l.p).name+' at '+locName(l.loc)+': stock has moved since the count started, so this adjustment would go below zero. Recount that line.')}
 if(!confirm('Post '+L.length+' difference(s)? Stock and the ledger will be adjusted.'))return;
 try{const byLoc={};L.forEach(l=>(byLoc[l.loc]=byLoc[l.loc]||[]).push({p:l.p,lot:l.lot,sys:l.sys,cnt:l.cnt}));const refs=[];for(const loc in byLoc)refs.push(postCount(loc,byLoc[loc]));
  c.status='posted';c.postedAt=now();c.postedBy=U?U.id:'';c.refs=refs;c.u=now();log('count posted',c.no+' · '+L.length+' differences · '+refs.join(', '));save();csOpen(c.id);render()}catch(e){alert(e.message)}};
/* accuracy over the last 365 days of posted counts */
function countAccuracy(){const since=addDays(today(),-365);let n=0,ok=0,sysV=0,absV=0;const by={};
 for(const c of S.csess){if(c.status!=='posted'||c.date<since)continue;for(const l of c.lines){if(l.cnt===null||l.cnt===undefined)continue;n++;const exact=r3(l.cnt-l.sys)===0;if(exact)ok++;const cost=(getById('products',l.p)||{}).cost||0;sysV+=l.sys*cost;absV+=Math.abs(l.cnt-l.sys)*cost;
   if(l.by){const b=by[l.by]||(by[l.by]={n:0,ok:0});b.n++;if(exact)b.ok++}}}
 return{lines:n,exact:ok,pct:n?Math.round(1000*ok/n)/10:null,valuePct:sysV>0?Math.round(1000*(1-Math.min(1,absV/sysV)))/10:null,by}}
function countPage(){const A=countAccuracy(),cs=S.csess.filter(inS).sort((a,b)=>b.t-a.t),due=dueItems(),D=CS_DAYS(),abc=abcMap(),nA=[...Object.values(abc)].filter(x=>x==='A').length;
 return `<h2>Inventory</h2>${ro()}<div class="tb">${B('stock.adjust','<button onclick="csNew()">+ New count</button>')}${B('stock.adjust','<button class="b2" onclick="countForm()">Quick count of one location</button>')}</div>
 <div class="cards"><div class="card"><small>Count accuracy, 365 days (lines exact)</small><b>${A.pct===null?'n/a':A.pct+'%'}</b></div><div class="card"><small>Value accuracy</small><b>${A.valuePct===null?'n/a':A.valuePct+'%'}</b></div><div class="card"><small>Lines counted</small><b>${A.lines}</b></div><div class="card"><small>Items due for counting</small><b>${due.size}</b></div></div>
 <p class="mu">Items are ranked by what they sold (value) in the last 90 days: A = the top 80% (${nA} items), B = the next 15%, C = the rest. Default schedule: A every ${D.A} days, B every ${D.B}, C every ${D.C}. Choose "Only items due" when starting a count. Accuracy counts only completed (posted) count sessions.</p>
 ${can('settings.edit')?`<div class="tb"><label>Second person must post differences of at least (0 = off)<input id="cl_v" type="number" min="0" value="${csLim()}" style="max-width:120px"></label><button class="b2" onclick="S.settings.countLimit=Math.max(0,+$('#cl_v').value||0);save();render()">Save</button></div>`:''}
 <div class="tw pn"><table><tr><th>Count</th><th>Date</th><th>Status</th><th class="ra">Lines</th><th class="ra">Counted</th><th class="ra">Differences</th><th>By</th><th></th></tr>${cs.map(c=>{const n=c.lines.filter(l=>l.cnt!==null&&l.cnt!==undefined).length,df=c.lines.filter(l=>l.cnt!==null&&l.cnt!==undefined&&r3(l.cnt-l.sys)!==0).length;return `<tr><td>${esc(c.no)}${c.blind?' <span class="tag partial">blind</span>':''}</td><td>${c.date}</td><td>${c.status}</td><td class="ra">${c.lines.length}</td><td class="ra">${n}</td><td class="ra">${c.status==='counting'&&c.blind?'':df}</td><td>${esc(c.byName)}</td><td class="ra"><button class="b2 sm" onclick="csOpen('${c.id}')">${c.status==='posted'||c.status==='cancelled'?'View':'Open'}</button></td></tr>`}).join('')||'<tr><td colspan="8" class="mu">No count sessions yet.</td></tr>'}</table></div>`}

/* ============ phase 6: transfer requests and reservations, partial receipt, return authorisation, inspect-first returns, damage reports ============ */
['rmas','dmgs'].forEach(c=>{if(!COLL.includes(c))COLL.push(c)});
/* ---- transfers: request -> approve (stock reserved) -> dispatch -> receive (with shortages) ---- */
function xfReserved(b){const m={};for(const x of S.xfers)if(x.status==='approved'&&x.from===b)for(const a of x.appr||[])m[a.p]=r3((m[a.p]||0)+a.q);return m}
const brTotal=(b,p)=>{const m=lotStock(b);let t=0;for(const k in m){const [l,pp]=k.split('|');if(pp!==p)continue;const L=getById('locations',l);if(L&&L.type==='quarantine')continue;t+=m[k]}return r3(t)};
let xqDraft=[];
function xfRequest(){if(!need('xfer'))return;if(S.branches.length<2)return alert('Add a second branch in Settings first.');xqDraft=[];xqModal('')}
function xqModal(from){const others=S.branches.filter(b=>b.id!==cur());from=from||others[0].id;
 modal(`<h3>Request stock for ${esc(brName(cur()))}</h3><div class="fg"><label>Ask this branch<select id="xq_from">${others.map(b=>`<option value="${b.id}" ${b.id===from?'selected':''}>${esc(b.name)}</option>`).join('')}</select></label></div>
 <div class="fg"><label>Product<select id="xq_p">${prodOpts().map(o=>`<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('')}</select></label><label>Quantity<input id="xq_q" type="number" step="any" value="1"></label></div>
 <div class="ac"><button class="b2" onclick="xqAdd()">Add line</button></div><div class="tw"><table><tr><th>Product</th><th>Qty</th><th></th></tr>${xqDraft.map((d,i)=>`<tr><td>${esc(prod(d.p).name)}</td><td>${d.q}</td><td><button class="b2 sm" onclick="xqDraft.splice(${i},1);xqModal($('#xq_from').value)">✕</button></td></tr>`).join('')||'<tr><td colspan="3" class="mu">No lines yet.</td></tr>'}</table></div>
 <div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="xqSend()">Send request</button></div>`,'w')}
window.xqAdd=()=>{const p=$('#xq_p').value,q=+$('#xq_q').value;if(!(q>0))return alert('Quantity must be more than zero');const e=xqDraft.find(d=>d.p===p);if(e)e.q=r3(e.q+q);else xqDraft.push({p,q:r3(q)});xqModal($('#xq_from').value)};
window.xqSend=()=>{if(!xqDraft.length)return alert('Add at least one line');const from=$('#xq_from').value;if(!from||from===cur())return alert('Choose another branch');
 const x={id:nid('X'),no:nextNo('XF'),date:today(),from,to:cur(),lines:[],req:xqDraft.map(d=>({p:d.p,q:d.q})),val:0,status:'requested',by:U.id,byName:U.name,t:now(),u:now()};S.xfers.push(x);log('transfer requested',x.no+' from '+brName(from));xqDraft=[];closeM();save();render();if(CLOUD)pushNow()};
window.xfApprove=id=>{if(!need('xfer'))return;const x=getById('xfers',id);if(!x||x.status!=='requested')return alert('This request is already '+(x?x.status:'gone')+'.');if(x.from!==cur())return alert('Only '+brName(x.from)+' can approve this request.');
 const rsv=xfReserved(cur());
 modal(`<h3>Approve ${esc(x.no)} for ${esc(brName(x.to))}</h3><p class="mu">Approved stock is reserved here: it cannot be sold, transferred or promised elsewhere until you dispatch or release it.</p><div class="tw"><table id="xa"><tr><th>Product</th><th>Requested</th><th>Free to give</th><th>Approve</th></tr>${x.req.map((l,i)=>{const free=Math.max(0,r3(brTotal(cur(),l.p)-(rsv[l.p]||0)));return `<tr><td>${esc(prod(l.p).name)}</td><td>${l.q}</td><td>${free}</td><td><input type="number" step="any" min="0" max="${Math.min(l.q,free)}" data-i="${i}" value="${Math.min(l.q,free)}"></td></tr>`}).join('')}</table></div><div class="ac"><button class="b2" onclick="closeM()">Close</button><button onclick="_xaOk('${id}')">Approve and reserve</button></div>`,true)};
window._xaOk=id=>{const x=getById('xfers',id);if(!x||x.status!=='requested')return;const rsv=xfReserved(cur()),appr=[];
 for(const inp of $$('#xa input')){const l=x.req[+inp.dataset.i],q=r3(+inp.value||0),free=Math.max(0,r3(brTotal(cur(),l.p)-(rsv[l.p]||0)));if(q<0||q>l.q)return alert('You cannot approve more than was requested.');if(q>free)return alert(prod(l.p).name+': only '+free+' is free to give (the rest is reserved or not in stock).');if(q>0)appr.push({p:l.p,q})}
 if(!appr.length)return alert('Approve at least one line, or decline the request.');x.appr=appr;x.status='approved';x.apprBy=U.name;x.apprDate=today();touch(x);log('transfer approved',x.no+' · reserved '+appr.length+' line(s)');closeM();save();render();if(CLOUD)pushNow()};
window.xfDecline=id=>{if(!need('xfer'))return;const x=getById('xfers',id);if(!x||x.status!=='requested')return;if(x.from!==cur())return alert('Only '+brName(x.from)+' can decline this request.');openForm('Decline '+x.no,[{k:'why',label:'Reason'}],o=>{if(!o.why.trim())throw new Error('Give a reason.');x.status='declined';x.why=o.why.trim();touch(x);log('transfer declined',x.no+' '+x.why);save();if(CLOUD)pushNow()},'Decline')};
window.xfWithdraw=id=>{if(!need('xfer'))return;const x=getById('xfers',id);if(!x||!['requested','approved'].includes(x.status))return alert('Only a request that has not been dispatched can be withdrawn.');if(x.to!==cur()&&x.from!==cur())return;
 if(!confirm((x.status==='approved'?'Release the reserved stock and cancel ':'Withdraw ')+x.no+'?'))return;x.status='cancelled';x.appr=[];touch(x);log('transfer request cancelled',x.no);save();render();if(CLOUD)pushNow()};
window.xfDispatch=id=>{if(!need('xfer'))return;const x=getById('xfers',id);if(!x||x.status!=='approved')return alert('This request is not approved.');if(x.from!==cur())return alert('Only '+brName(x.from)+' can dispatch it.');
 const n0=S.moves.length,j0=S.journals.length,lm={};S.lots.forEach(l=>lm[l.p+'|'+l.no]=l.exp||'9999');
 try{const m=lotStock(cur()),lines=[];let val=0;
  for(const a of x.appr){const c=prod(a.p).cost||0;let n=a.q;const rows=[];for(const k in m){const [l,p,lot]=k.split('|');if(p!==a.p||m[k]<=0)continue;const L=getById('locations',l);if(!L||L.type==='quarantine'||CONT.has(L.type))continue;rows.push({l,lot,q:m[k],e:lm[p+'|'+lot]||'9999'})}
   rows.sort((a,b)=>a.e.localeCompare(b.e)||b.q-a.q);
   for(const r of rows){if(n<=0)break;const t=r3(Math.min(r.q,n));mv(a.p,r.l,-t,'xfer-out',x.no,c,r.lot);lines.push({p:a.p,loc:r.l,lot:r.lot,q:t,cost:c});val+=t*c;n=r3(n-t)}
   if(n>0)throw new Error('Not enough stock for '+prod(a.p).name+' (short by '+n+'). Release the request or restock first.')}
  val=r2(val);je(x.no,'Transfer to '+brName(x.to),[{acc:'1250',dr:val},{acc:'1200',cr:val}]);x.lines=lines;x.val=val;x.status='sent';x.sentDate=today();x.dispBy=U.name;touch(x);log('transfer dispatched',x.no+' to '+brName(x.to));save();render();if(CLOUD)pushNow()}
 catch(e){S.moves.length=n0;S.journals.length=j0;alert(e.message)}};
window.xfRecvForm=id=>{const x=getById('xfers',id);if(!x||x.status!=='sent'||x.to!==cur())return xfRecv(id);
 modal(`<h3>Receive ${esc(x.no)} from ${esc(brName(x.from))}</h3><div class="tw"><table id="xr"><tr><th>Product</th><th>Lot</th><th>Sent</th><th>Received</th></tr>${x.lines.map((l,i)=>`<tr><td>${esc(prod(l.p).name)}</td><td>${esc(l.lot||'')}</td><td>${l.q}</td><td><input type="number" step="any" min="0" max="${l.q}" data-i="${i}" value="${l.q}"></td></tr>`).join('')}</table></div>
 <div class="fg"><label>If something is missing<select id="xr_m"><option value="writeoff">It is lost: write the shortage off</option><option value="follow">The rest will follow: keep it in transit</option></select></label><label>Reason for any shortage<select id="xr_w"><option value="">—</option><option>Lost in transit</option><option>Damaged in transit</option><option>Wrong item sent</option><option>Other</option></select></label></div>
 <div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_xrOk('${id}')">Receive</button></div>`,true)};
window._xrOk=id=>{const x=getById('xfers',id);if(!x)return;const recv={};let short=0;for(const inp of $$('#xr input')){const i=+inp.dataset.i,q=r3(+inp.value||0);if(q<0||q>x.lines[i].q)return alert('You cannot receive more than was sent, or less than zero.');recv[i]=q;short=r3(short+x.lines[i].q-q)}
 const mode=$('#xr_m').value,why=$('#xr_w').value;if(short>0&&!why)return alert('Choose a reason for the shortage.');if(Object.values(recv).every(q=>q===0)&&mode==='follow')return alert('Nothing received. Choose "lost" to write it off, or close this window.');
 closeM();xfRecv(id,{recv,mode,why})};
/* ---- return authorisation (RMA) ---- */
const rmaFor=src=>S.rmas.find(r=>!r.del&&r.srcId===src.id&&r.status==='approved'&&(!r.exp||r.exp>=today()));
function rmaNew(srcType,id){if(!need('return.make'))return;const src=getById(srcType==='sale'?'sales':'invoices',id);if(!src)return;
 if(S.rmas.some(r=>!r.del&&r.srcId===id&&['requested','approved'].includes(r.status)))return alert('There is already an open authorisation for '+src.no+'.');
 openForm('Request return authorisation · '+src.no,[{k:'reason',label:'Reason',type:'select',opts:['Defective','Wrong item','Customer changed mind','Damaged in transit','Other'].map(x=>[x,x])},{k:'note',label:'Note (what is being returned)'}],o=>{
  S.rmas.push({id:nid('RM'),no:nextNo('RMA'),branchId:cur(),srcType,srcId:id,srcNo:src.no,custId:src.custId||'',reason:o.reason,note:o.note||'',status:'requested',date:today(),by:U.id,byName:U.name,t:now(),u:now()});log('RMA requested',src.no);save();if(CLOUD)pushNow();render()},'Request')}
window.rmaDecide=(id,ok)=>{if(!need('return.approve'))return;const r=getById('rmas',id);if(!r||r.status!=='requested')return;
 if(!ok)return openForm('Reject '+r.no,[{k:'why',label:'Reason'}],o=>{if(!o.why.trim())throw new Error('Give a reason.');r.status='rejected';r.why=o.why.trim();r.apprBy=U.name;touch(r);log('RMA rejected',r.no);save();if(CLOUD)pushNow();render()},'Reject');
 r.status='approved';r.apprBy=U.name;r.exp=addDays(today(),+S.settings.rmaDays||14);touch(r);log('RMA approved',r.no);save();if(CLOUD)pushNow();render()};
window.rmaSet=()=>{if(!need('settings'))return;openForm('Return authorisation settings',[{k:'req',label:'Require an approved RMA before a customer return',type:'select',opts:[['0','No'],['1','Yes']],val:S.settings.rmaRequired?'1':'0'},{k:'days',label:'RMA valid for (days)',val:String(S.settings.rmaDays||14)}],o=>{S.settings.rmaRequired=o.req==='1';S.settings.rmaDays=Math.max(1,+o.days||14);save();if(CLOUD)pushNow();render()},'Save')};
function rmaTab(){const L=S.rmas.filter(r=>!r.del&&r.branchId===cur()).sort((a,b)=>b.t-a.t).slice(0,40);
 const sales=S.sales.filter(s=>s.branchId===cur()).sort((a,b)=>b.t-a.t).slice(0,10),invs=S.invoices.filter(i=>i.branchId===cur()).sort((a,b)=>b.t-a.t).slice(0,10);
 return `<p class="mu">A return authorisation (RMA) is permission to take goods back. ${S.settings.rmaRequired?'<b>Required</b> before a return is processed.':'Optional at the moment.'}</p><div class="tb">${B('settings','<button class="b2" onclick="rmaSet()">RMA settings</button>')}</div>
 <div class="pn"><h3>Authorisations</h3><div class="tw"><table><tr><th>No.</th><th>Date</th><th>Document</th><th>Reason</th><th>Status</th><th></th></tr>${L.map(r=>`<tr><td>${r.no}</td><td>${r.date}</td><td>${esc(r.srcNo)}</td><td>${esc(r.reason)}${r.note?' · '+esc(r.note):''}</td><td><span class="tag">${r.status}</span>${r.exp&&r.status==='approved'?' until '+r.exp:''}${r.ret?' '+esc(r.ret):''}</td><td class="ra">${r.status==='requested'?B('return.approve',`<button class="sm" onclick="rmaDecide('${r.id}',true)">Approve</button> <button class="b2 sm" onclick="rmaDecide('${r.id}',false)">Reject</button>`):''}</td></tr>`).join('')||'<tr><td colspan="6" class="mu">No authorisations yet.</td></tr>'}</table></div></div>
 <div class="pn"><h3>Request one for a recent document</h3><div class="tw"><table>${sales.map(s=>`<tr><td>${s.no}</td><td>${s.date}</td><td>${money(s.total)}</td><td class="ra"><button class="sm" onclick="rmaNew('sale','${s.id}')">Request RMA</button></td></tr>`).join('')}${invs.map(i=>`<tr><td>${i.no}</td><td>${i.date}</td><td>${money(i.total)}</td><td class="ra"><button class="sm" onclick="rmaNew('inv','${i.id}')">Request RMA</button></td></tr>`).join('')}</table></div></div>`}
/* ---- damage reports: stock is held aside until a second person approves the write-off ---- */
function dmgNew(){if(!need('stock.move'))return;
 openForm('Report damaged stock',[{k:'p',label:'Product',type:'select',opts:prodOpts()},{k:'loc',label:'Where it is',type:'select',opts:locOpts()},{k:'lot',label:'Lot (blank = earliest expiry first)'},{k:'q',label:'Quantity'},{k:'why',label:'What happened',type:'select',opts:['Dropped / handling','Water or pest damage','Packaging broken','Expired','Other'].map(x=>[x,x])},{k:'note',label:'Note'}],dmgPost,'Report')}
window.dmgPost=o=>{
  const q=r3(+o.q);if(!(q>0))throw new Error('Quantity must be more than zero');const lot=cleanLot(o.lot||'');const rows=rowsAt(o.loc,o.p,lot);const have=rows.reduce((a,r)=>a+r.q,0);if(q>r3(have))throw new Error('Only '+r3(have)+' available there.');
  const no=nextNo('DMG'),c=prod(o.p).cost||0,ql=qLoc(),lots=[];let n=q;const n0=S.moves.length;
  try{for(const r of rows){if(n<=0)break;const t=r3(Math.min(r.q,n));mv(o.p,o.loc,-t,'dmg-hold',no,c,r.lot);mv(o.p,ql.id,t,'dmg-hold',no,c,r.lot);lots.push({lot:r.lot,q:t});n=r3(n-t)}}catch(e){S.moves.length=n0;throw e}
  S.dmgs.push({id:nid('DG'),no,branchId:cur(),p:o.p,q,from:o.loc,lots,cost:c,val:r2(q*c),why:o.why,note:o.note||'',status:'pending',date:today(),by:U.id,byName:U.name,t:now(),u:now()});log('damage reported',no+' '+prod(o.p).name+' × '+q);save();if(CLOUD)pushNow();render()};
window.dmgDecide=(id,ok)=>{if(!need('qm.manage'))return;const d=getById('dmgs',id);if(!d||d.status!=='pending')return;
 const lim=+S.settings.dmgLimit||0;if(d.by===U.id&&d.val>lim)return alert('A second person must approve this write-off (your own limit is '+money(lim)+').');
 const ql=qLoc(),n0=S.moves.length,j0=S.journals.length;
 try{if(ok){d.lots.forEach(l=>mv(d.p,ql.id,-l.q,'dmg-off',d.no,d.cost,l.lot));if(d.val>0)je(d.no,'Damaged stock written off',[{acc:'5100',dr:d.val},{acc:'1200',cr:d.val}]);d.status='approved'}
  else{d.lots.forEach(l=>{mv(d.p,ql.id,-l.q,'dmg-back',d.no,d.cost,l.lot);mv(d.p,d.from,l.q,'dmg-back',d.no,d.cost,l.lot)});d.status='rejected'}
  d.decBy=U.name;d.decDate=today();touch(d);log('damage '+d.status,d.no);save();if(CLOUD)pushNow();render()}
 catch(e){S.moves.length=n0;S.journals.length=j0;alert(e.message)}};
function dmgTab(){const L=S.dmgs.filter(d=>d.branchId===cur()).sort((a,b)=>b.t-a.t).slice(0,50);
 return `<p class="mu">Damaged stock leaves the shelf at once and waits in quarantine. A second person approves the write-off, or sends it back.</p><div class="tb">${B('stock.move','<button onclick="dmgNew()">+ Report damaged stock</button>')}</div>
 <div class="pn"><div class="tw"><table><tr><th>No.</th><th>Date</th><th>Product</th><th>Qty</th><th class="ra">Value</th><th>Reason</th><th>By</th><th>Status</th><th></th></tr>${L.map(d=>`<tr><td>${d.no}</td><td>${d.date}</td><td>${esc(prod(d.p).name)}</td><td>${d.q}</td><td class="ra">${can('v:acct')?money(d.val):''}</td><td>${esc(d.why)}${d.note?' · '+esc(d.note):''}</td><td>${esc(d.byName)}</td><td><span class="tag">${d.status}</span>${d.decBy?' '+esc(d.decBy):''}</td><td class="ra">${d.status==='pending'?B('qm.manage',`<button class="sm" onclick="dmgDecide('${d.id}',true)">Approve write-off</button> <button class="b2 sm" onclick="dmgDecide('${d.id}',false)">Send back</button>`):''}</td></tr>`).join('')||'<tr><td colspan="9" class="mu">No damage reports.</td></tr>'}</table></div></div>`}

/* ============ phase 7: valuation by method, FIFO layers, unbilled receipts (GRNI) ============ */
const LAYER_IN=new Set(['opening','receipt','return','xfer-in','xfer-cancel','mfg-out','adjust','reversal','qc-release']);
const consLoc=()=>new Set(S.locations.filter(l=>l.owner).map(l=>l.id));
/* layers still on hand for one product: newest purchases are assumed to be what remains */
function valLayers(p,ownQty,moves){const ins=moves.filter(m=>m.q>0&&LAYER_IN.has(m.type)&&m.cost>0).sort((a,b)=>(b.date||'').localeCompare(a.date||'')||b.t-a.t);
 let n=ownQty;const out=[];for(const m of ins){if(n<=0)break;const q=r3(Math.min(n,m.q));out.push({date:m.date,ref:m.ref,type:m.type,q,cost:m.cost,val:r2(q*m.cost)});n=r3(n-q)}
 if(n>0)out.push({date:'',ref:'no purchase layer found',type:'',q:n,cost:(prod(p)||{}).cost||0,val:r2(n*((prod(p)||{}).cost||0)),est:true});
 return out}
function valData(){const cons=consLoc(),sc=scope(),by={},ml={};
 for(const m of S.moves){if(!inSc(m.branchId,sc))continue;(ml[m.p]=ml[m.p]||[]).push(m);if(!cons.has(m.loc))by[m.p]=r3((by[m.p]||0)+m.q)}
 const rows=[];let A=0,F=0,Lc=0,miss=0;
 for(const p of S.products){if(p.del)continue;const q=by[p.id]||0;if(q<=0)continue;
  const lay=valLayers(p.id,q,ml[p.id]||[]),fifo=r2(lay.reduce((a,l)=>a+l.val,0)),avg=r2(q*(p.cost||0));
  const last=lay.find(l=>!l.est),lastV=last?r2(q*last.cost):avg;if(lay.some(l=>l.est))miss++;
  rows.push({p,q,avg,fifo,last:lastV,lay});A+=avg;F+=fifo;Lc+=lastV}
 const gl=bal()['1200']||0;
 return{rows,A:r2(A),F:r2(F),L:r2(Lc),gl:r2(gl),miss}}
let valSort='diff';
function valPage(){if(!can('v:cost'))return '<p class="mu">You do not have permission to see stock values.</p>';
 const D=valData();const diff=r=>r2(r.fifo-r.avg);
 const rows=D.rows.slice().sort((a,b)=>valSort==='name'?a.p.name.localeCompare(b.p.name):Math.abs(diff(b))-Math.abs(diff(a))).slice(0,300);
 return `<h2>Stock valuation</h2>${ro()}<p class="mu">The books value stock at <b>weighted average cost</b>. The other two columns show what the same stock would be worth under FIFO (newest purchases remain on the shelf) and at the last purchase cost. They are for comparison and do not change any posting. Consignment stock is left out.</p>
 <div class="cards"><div class="card"><small>Weighted average (our method)</small><b>${money(D.A)}</b></div><div class="card"><small>FIFO layers</small><b>${money(D.F)}</b></div><div class="card"><small>Last purchase cost</small><b>${money(D.L)}</b></div><div class="card"><small>Inventory account 1200 in the ledger</small><b>${money(D.gl)}</b></div><div class="card"><small>Ledger minus average valuation</small><b>${money(r2(D.gl-D.A))}</b></div></div>
 ${Math.abs(D.gl-D.A)>1?`<p class="mu"><b>The ledger and the average valuation differ.</b> Common causes: stock bought with no cost, landed cost split between stock and cost of sales, opening balances, or stock held as consignment. Run the Ledger check on the Dashboard tab.</p>`:'<p class="mu">The ledger agrees with the average valuation.</p>'}
 ${D.miss?`<p class="mu">${D.miss} product(s) have stock with no purchase layer (for example added by a count). Those units are valued at the current average cost.</p>`:''}
 <div class="tb"><button class="b2" onclick="valSort=valSort==='diff'?'name':'diff';render()">Sort: ${valSort==='diff'?'biggest FIFO difference':'name'}</button><button class="b2" onclick="_grniShow()">Unbilled receipts (GRNI)</button></div>
 <div class="tw pn"><table><tr><th>Product</th><th class="ra">Qty</th><th class="ra">Average</th><th class="ra">FIFO</th><th class="ra">Last cost</th><th class="ra">FIFO − avg</th><th></th></tr>${rows.map(r=>`<tr><td>${esc(r.p.name)}</td><td class="ra">${r.q}</td><td class="ra">${money(r.avg)}</td><td class="ra">${money(r.fifo)}</td><td class="ra">${money(r.last)}</td><td class="ra">${money(diff(r))}</td><td class="ra"><button class="b2 sm" onclick="_layerView('${r.p.id}')">Layers</button></td></tr>`).join('')||'<tr><td colspan="7" class="mu">No stock.</td></tr>'}</table></div>${D.rows.length>300?'<p class="mu">First 300 products shown.</p>':''}`}
window._layerView=id=>{const D=valData(),r=D.rows.find(x=>x.p.id===id);if(!r)return;
 modal(`<h3>FIFO layers · ${esc(r.p.name)}</h3><p class="mu">Remaining stock ${r.q}. Newest purchases first.</p><div class="tw"><table><tr><th>Date</th><th>Source</th><th class="ra">Qty</th><th class="ra">Unit cost</th><th class="ra">Value</th></tr>${r.lay.map(l=>`<tr><td>${l.date}</td><td>${esc(l.ref)} <small class="mu">${l.type}</small></td><td class="ra">${l.q}</td><td class="ra">${money(l.cost)}</td><td class="ra">${money(l.val)}</td></tr>`).join('')}</table></div><div class="ac"><button onclick="closeM()">Close</button></div>`,true)};
/* goods received but not yet billed, by purchase order */
function grniData(){const rows=[];for(const o of S.po){if(!inS(o))continue;let v=0,q=0;for(const l of o.lines){const open=r3((l.rec||0)-(l.billed||0));if(open>0){v+=open*lc(l);q+=open}}
  if(v<=0)continue;const last=S.moves.filter(m=>m.type==='receipt'&&m.ref===o.no).reduce((a,m)=>m.date>a?m.date:a,'');rows.push({o,q:r3(q),v:r2(v),last,age:last?dayDiff(last,today()):0})}
 const sum=r2(rows.reduce((a,r)=>a+r.v,0)),gl=r2(-(bal()['2110']||0));return{rows:rows.sort((a,b)=>b.age-a.age),sum,gl}}
window._grniShow=()=>{const D=grniData();
 modal(`<h3>Goods received, not yet billed</h3><p class="mu">These receipts are already in stock and in account 2110. They clear when the vendor bill is entered.</p><div class="cards"><div class="card"><small>Unbilled value (from purchase orders)</small><b>${money(D.sum)}</b></div><div class="card"><small>Account 2110 in the ledger</small><b>${money(D.gl)}</b></div><div class="card"><small>Difference</small><b>${money(r2(D.gl-D.sum))}</b></div></div>
 <div class="tw"><table><tr><th>PO</th><th>Vendor</th><th>Last receipt</th><th class="ra">Days</th><th class="ra">Qty</th><th class="ra">Value</th></tr>${D.rows.map(r=>`<tr><td>${esc(r.o.no)}</td><td>${esc(pn(r.o.vendorId))}</td><td>${r.last}</td><td class="ra">${r.age}</td><td class="ra">${r.q}</td><td class="ra">${money(r.v)}</td></tr>`).join('')||'<tr><td colspan="6" class="mu">Everything received has been billed.</td></tr>'}</table></div><div class="ac"><button onclick="closeM()">Close</button></div>`,true)};

/* ============ supplier claims: credit notes and replacements owed after a return to vendor ============ */
const claimOf=r=>r.claim||{type:'credit',status:'open',repl:[],hist:[]};
const claimAge=r=>dayDiff(r.date,today());
function claimSet(r,f,msg){const c=r.claim=r.claim||{type:'credit',status:'open',repl:[],hist:[]};f(c);(c.hist=c.hist||[]).push({d:today(),by:U.name,m:msg});touch(r);log('supplier claim',r.no+' '+msg);save();if(CLOUD)pushNow();render()}
window.claimCn=id=>{if(!need('return.vendor'))return;const r=getById('returns',id);if(!r)return;
 openForm('Supplier credit note for '+r.no,[{k:'no',label:'Supplier credit note number'},{k:'date',label:'Date',val:today()},{k:'amt',label:'Amount on the credit note',val:String(r.total)}],o=>{
  if(!o.no.trim())throw new Error('Enter the supplier\'s credit note number.');const amt=r2(+o.amt);if(!(amt>=0))throw new Error('Enter the amount.');
  if(S.returns.some(x=>x.id!==r.id&&x.claim&&x.claim.cn&&x.partnerId===r.partnerId&&x.claim.cn.toLowerCase()===o.no.trim().toLowerCase()))throw new Error('This credit note number is already recorded for this supplier.');
  const dif=r2(amt-r.total);claimSet(r,c=>{c.cn=o.no.trim();c.cnDate=o.date;c.cnAmt=amt;c.status='settled'},'credit note '+o.no.trim()+' '+amt+(dif?' (differs by '+dif+')':''))},'Record')};
window.claimRepl=id=>{if(!need('return.vendor'))return;const r=getById('returns',id);if(!r)return;if(!confirm('The supplier will send replacement goods for '+r.no+'? You will track the quantities until they arrive.'))return;
 claimSet(r,c=>{c.type='replace';c.status='open';c.repl=r.lines.map(l=>({p:l.p,q:l.q,got:0}))},'replacement expected')};
window.claimGot=id=>{if(!need('return.vendor'))return;const r=getById('returns',id),c=r&&r.claim;if(!c||c.type!=='replace')return;
 modal(`<h3>Replacement received for ${esc(r.no)}</h3><div class="tw"><table id="cg"><tr><th>Product</th><th>Owed</th><th>Already received</th><th>Received now</th></tr>${c.repl.map((l,i)=>`<tr><td>${esc(prod(l.p).name)}</td><td>${l.q}</td><td>${l.got}</td><td><input type="number" step="any" min="0" data-i="${i}" value="0"></td></tr>`).join('')}</table></div><label>Purchase order or delivery note it came on<input id="cg_ref"></label><p class="mu">Receive the goods through a purchase order as usual so stock and the books are right. This only keeps track of what the supplier still owes.</p><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_cgOk('${id}')">Save</button></div>`,true)};
window._cgOk=id=>{const r=getById('returns',id),c=r.claim;const add=[];for(const inp of $$('#cg input')){const i=+inp.dataset.i,q=r3(+inp.value||0);if(q<0)return alert('Quantity cannot be negative');if(r3(c.repl[i].got+q)>c.repl[i].q)return alert('That is more than the supplier owes for '+prod(c.repl[i].p).name+'.');add.push(q)}
 if(!add.some(q=>q>0))return alert('Enter a quantity.');const ref=$('#cg_ref').value.trim();closeM();
 claimSet(r,c=>{c.repl.forEach((l,i)=>l.got=r3(l.got+add[i]));if(ref)c.replRef=ref;if(c.repl.every(l=>l.got>=l.q))c.status='settled'},'replacement received '+add.join('/')+(ref?' on '+ref:''))};
window.claimDispute=id=>{if(!need('return.vendor'))return;const r=getById('returns',id);openForm('Dispute '+r.no,[{k:'why',label:'What is the supplier saying?'}],o=>{if(!o.why.trim())throw new Error('Write a note.');claimSet(r,c=>{c.status='disputed';c.note=o.why.trim()},'disputed: '+o.why.trim())},'Mark disputed')};
window.claimClose=id=>{if(!need('return.vendor'))return;const r=getById('returns',id);openForm('Close claim '+r.no+' without a credit note',[{k:'why',label:'Reason (for example: agreed to carry the loss)'}],o=>{if(!o.why.trim())throw new Error('Give a reason.');claimSet(r,c=>{c.status='closed';c.note=o.why.trim()},'closed: '+o.why.trim())},'Close')};
function claimsTab(){const lim=+S.settings.claimDays||14,L=S.returns.filter(r=>r.kind==='vend'&&inS(r)&&!r.del).sort((a,b)=>b.t-a.t);
 const open=L.filter(r=>['open','disputed'].includes(claimOf(r).status)),owed=r2(open.filter(r=>claimOf(r).type==='credit').reduce((a,r)=>a+r.total,0)),late=open.filter(r=>claimAge(r)>lim).length;
 return `<p class="mu">Every return to a vendor creates a claim: a credit note or a replacement the supplier owes you. The books already reduce what you owe at the time of the return; this keeps track of what the supplier has actually sent back.</p>
 <div class="cards"><div class="card"><small>Open claims</small><b>${open.length}</b></div><div class="card"><small>Credit expected</small><b>${money(owed)}</b></div><div class="card"><small>Older than ${lim} days</small><b>${late}</b></div></div>
 <div class="tw pn"><table><tr><th>Return</th><th>Date</th><th>Supplier</th><th class="ra">Value</th><th>Claim</th><th>Status</th><th></th></tr>${L.map(r=>{const c=claimOf(r),st=`<span class="tag">${c.status}</span>`+(['open','disputed'].includes(c.status)&&claimAge(r)>lim?' <span class="tag">'+claimAge(r)+' days</span>':'');
  const what=c.type==='replace'?'Replacement: '+c.repl.map(l=>esc(prod(l.p).name)+' '+l.got+'/'+l.q).join(', ')+(c.replRef?' · '+esc(c.replRef):''):(c.cn?'Credit note '+esc(c.cn)+' · '+money(c.cnAmt)+(r2(c.cnAmt-r.total)?' <b>(differs by '+money(r2(c.cnAmt-r.total))+')</b>':''):'Credit note expected');
  const act=['open','disputed'].includes(c.status)?B('return.vendor',(c.type==='credit'?`<button class="sm" onclick="claimCn('${r.id}')">Credit note received</button> <button class="b2 sm" onclick="claimRepl('${r.id}')">Replacement instead</button>`:`<button class="sm" onclick="claimGot('${r.id}')">Replacement received</button>`)+` <button class="b2 sm" onclick="claimDispute('${r.id}')">Dispute</button> <button class="b2 sm" onclick="claimClose('${r.id}')">Close</button>`):'';
  return `<tr><td>${r.no}<br><small class="mu">${esc(r.srcNo)}</small></td><td>${r.date}</td><td>${esc(pn(r.partnerId))}</td><td class="ra">${money(r.total)}</td><td>${what}${c.note?'<br><small class="mu">'+esc(c.note)+'</small>':''}</td><td>${st}</td><td class="ra">${act}</td></tr>`}).join('')||'<tr><td colspan="7" class="mu">No vendor returns yet.</td></tr>'}</table></div>`}

/* ============ phase 8: expiry bands, expired-stock actions, markdowns, product recalls ============ */
if(!COLL.includes('recalls'))COLL.push('recalls');
const expBands=()=>{const a=String(S.settings.expBands||'180,90,60,30,7').split(',').map(x=>+x.trim()).filter(x=>x>0&&isFinite(x));return[...new Set(a)].sort((x,y)=>y-x)};
const expBandOf=d=>{if(d<0)return'expired';const b=expBands().slice().sort((x,y)=>x-y);for(const x of b)if(d<=x)return'<='+x;return'ok'};
let expView='lots',expSel='';
function expRows(){const m=lotStock(),cons=consLoc(),rows=[];
 for(const k in m){const q=r3(m[k]);if(q<=0)continue;const [l,p,lot]=k.split('|');if(!lot)continue;const L=S.lots.find(x=>x.p===p&&x.no===lot);if(!L||!L.exp)continue;const pr=getById('products',p);if(!pr||pr.del)continue;
  const loc=getById('locations',l);if(!loc||cons.has(l))continue;const d=daysTo(L.exp);
  rows.push({p,lot,exp:L.exp,d,q,loc:l,locName:loc.name,quar:loc.type==='quarantine',val:r2(q*(pr.cost||0)),band:expBandOf(d),rc:recallHit(p,lot)})}
 return rows.sort((a,b)=>a.d-b.d)}
function expPage(){const tabs=`<div class="tb"><button class="${expView==='lots'?'':'b2'}" onclick="expView='lots';render()">Expiry</button><button class="${expView==='recalls'?'':'b2'}" onclick="expView='recalls';render()">Recalls</button></div>`;
 return `<h2>Expiry and recalls</h2>${ro()}${tabs}${expView==='recalls'?recallPanel():expLots()}`}
function expLots(){const R=expRows(),bands=expBands().slice().sort((a,b)=>a-b),cv=can('v:cost');
 const keys=['expired'].concat(bands.map(x=>'<='+x),['ok']),lab=k=>k==='expired'?'Expired':k==='ok'?'Beyond '+bands[bands.length-1]+' days':'Within '+k.slice(2)+' days';
 const sum=k=>R.filter(r=>r.band===k);const show=expSel?R.filter(r=>r.band===expSel):R.filter(r=>r.band!=='ok');
 return `<p class="mu">Lots with an expiry date, grouped by days left. Change the day limits in Settings → Expiry alerts. Expired stock cannot be sold: the system skips expired lots.</p>
 <div class="tb">${B('settings','<button class="b2" onclick="expSet()">Expiry alert limits</button>')}${expSel?'<button class="b2" onclick="expSel=\'\';render()">Show all alerts</button>':''}</div>
 <div class="cards">${keys.map(k=>{const s=sum(k);return `<div class="card" style="cursor:pointer;${expSel===k?'outline:2px solid var(--pri,#3b82f6)':''}" onclick="expSel='${k}';render()"><small>${lab(k)}</small><b>${s.length}</b>${cv?'<small>'+money(r2(s.reduce((a,r)=>a+r.val,0)))+'</small>':''}</div>`}).join('')}</div>
 <div class="tw pn"><table><tr><th>Product</th><th>Lot</th><th>Expires</th><th class="ra">Days</th><th class="ra">Qty</th><th>Where</th>${cv?'<th class="ra">Value</th>':''}<th></th></tr>${show.slice(0,300).map(r=>`<tr><td>${esc(prod(r.p).name)}${r.rc?' <span class="tag expired">recall '+esc(r.rc.no)+'</span>':''}</td><td>${esc(r.lot)}</td><td>${r.exp}</td><td class="ra">${r.d}</td><td class="ra">${r.q}</td><td>${esc(r.locName)}</td>${cv?`<td class="ra">${money(r.val)}</td>`:''}<td class="ra">${r.d<0&&!r.quar?B('stock.adjust',`<button class="sm" onclick="expWriteOff('${r.p}','${esc(r.lot)}','${r.loc}',${r.q})">Report for write-off</button>`):(r.d>=0&&r.d<=(bands[bands.length>1?1:0]||30)&&!r.quar?B('prod.edit',`<button class="b2 sm" onclick="expMarkdown('${r.p}')">Markdown</button>`):'')}</td></tr>`).join('')||'<tr><td colspan="8" class="mu">Nothing in this group.</td></tr>'}</table></div>`}
window.expSet=()=>{if(!need('settings'))return;openForm('Expiry alert limits',[{k:'b',label:'Days before expiry, comma separated (for example 180,90,60,30,7)',val:expBands().join(',')}],o=>{const a=o.b.split(',').map(x=>+x.trim());if(!a.length||a.some(x=>!(x>0)||!isFinite(x)))throw new Error('Use whole numbers above zero, separated by commas.');S.settings.expBands=[...new Set(a)].sort((x,y)=>y-x).join(',');save();if(CLOUD)pushNow();render()},'Save')};
/* expired stock goes to the damage workflow so a second person approves the write-off */
window.expWriteOff=(p,lot,loc,q)=>{if(!need('stock.adjust'))return;if(S.dmgs.some(d=>d.p===p&&d.status==='pending'&&d.lots.some(l=>l.lot===lot)&&d.from===loc))return alert('This lot is already waiting for write-off approval.');
 const rows=rowsAt(loc,p,lot);const have=r3(rows.reduce((a,r)=>a+r.q,0));if(have<=0)return alert('Nothing left to report.');
 if(!confirm('Move '+have+' of '+prod(p).name+' lot '+lot+' to quarantine and ask for write-off approval?'))return;
 const no=nextNo('DMG'),c=prod(p).cost||0,ql=qLoc(),lots=[];let n=have;const n0=S.moves.length;
 try{for(const r of rows){if(n<=0)break;const t=r3(Math.min(r.q,n));mv(p,loc,-t,'dmg-hold',no,c,r.lot);mv(p,ql.id,t,'dmg-hold',no,c,r.lot);lots.push({lot:r.lot,q:t});n=r3(n-t)}}catch(e){S.moves.length=n0;return alert(e.message)}
 S.dmgs.push({id:nid('DG'),no,branchId:cur(),p,q:have,from:loc,lots,cost:c,val:r2(have*c),why:'Expired',note:'Lot '+lot,status:'pending',date:today(),by:U.id,byName:U.name,t:now(),u:now()});log('expired stock reported',no+' '+prod(p).name+' '+lot);save();if(CLOUD)pushNow();render()};
/* markdown: a normal price rule, so the POS applies it. It covers the whole product, so say so. */
window.expMarkdown=p=>{if(!need('prod.edit'))return;const pr=prod(p),bands=expBands(),lim=bands[bands.length>1?bands.length-2:0]||30;
 const fresh=expRows().filter(r=>r.p===p&&!r.quar&&r.d>lim).reduce((a,r)=>a+r.q,0);
 openForm('Markdown '+pr.name,[{k:'pct',label:'Percent off'+(fresh>0?' (note: '+r3(fresh)+' units with a later expiry would also be cheaper)':''),type:'number',val:30},{k:'to',label:'Until (date)',type:'date',val:addDays(today(),Math.max(1,Math.min(30,lim)))}],o=>{
  const v=+o.pct;if(!(v>0&&v<100))throw new Error('Percent must be between 0 and 100.');if(o.to&&o.to<today())throw new Error('The end date is in the past.');
  S.prules.push({id:nid('PR'),name:'Expiry markdown '+pr.name,scope:'prod',key:p,kind:'pct',val:v,minQ:1,cust:'',from:today(),to:o.to||'',on:true,u:now()});log('expiry markdown',pr.name+' '+v+'%');save();if(CLOUD)pushNow();render()},'Create rule')};
/* ---- recalls ---- */
function recallHit(p,lot){return(S.recalls||[]).find(r=>!r.del&&r.status==='open'&&r.p===p&&(!r.lots.length||r.lots.includes(lot)))}
function recallNew(){if(!need('qm.manage'))return;
 openForm('Start a product recall',[{k:'p',label:'Product',type:'select',opts:prodOpts()},{k:'lots',label:'Lot numbers, comma separated (blank = every lot)'},{k:'sev',label:'Class',type:'select',opts:[['I','Class I: serious health risk'],['II','Class II: temporary or minor risk'],['III','Class III: unlikely to cause harm']]},{k:'why',label:'Reason'}],o=>{
  if(!o.why.trim())throw new Error('Write the reason.');const lots=o.lots.split(',').map(x=>cleanLot(x.trim())).filter(Boolean);
  for(const l of lots)if(!S.lots.some(z=>z.p===o.p&&z.no===l))throw new Error('Lot '+l+' does not exist for this product.');
  S.recalls.push({id:nid('RC'),no:nextNo('RCL'),p:o.p,lots,sev:o.sev,why:o.why.trim(),status:'open',date:today(),by:U.id,byName:U.name,br:{},t:now(),u:now()});log('recall started',prod(o.p).name+' '+lots.join('/'));save();if(CLOUD)pushNow();render()},'Start recall')}
function recallMatch(rc,lot){return!rc.lots.length||rc.lots.includes(lot)}
function recallTrace(rc){const out=[];const add=(kind,doc,cust,date,l)=>(l.lots||[]).forEach(x=>{if(l.p===rc.p&&recallMatch(rc,x.lot))out.push({kind,doc:doc.no,cust:cust,date,lot:x.lot,q:x.q})});
 S.sales.forEach(s=>s.lines.forEach(l=>add('Sale',s,s.custId&&s.custId!=='P_walkin'?pn(s.custId):'Walk-in',s.date,l)));
 (S.dos||[]).forEach(d=>(d.lines||[]).forEach(l=>add('Delivery',d,pn(d.custId),d.date,l)));return out}
function recallStock(rc){const m=lotStock(),out=[],cons=consLoc();for(const k in m){const q=r3(m[k]);if(q<=0)continue;const [l,p,lot]=k.split('|');if(p!==rc.p||!recallMatch(rc,lot)||!lot&&rc.lots.length)continue;const L=getById('locations',l);if(!L||cons.has(l))continue;out.push({loc:l,name:L.name,lot,q,quar:L.type==='quarantine'})}return out}
window.recallHold=id=>{if(!need('stock.adjust'))return;const rc=getById('recalls',id);if(!rc||rc.status!=='open')return;
 const rows=recallStock(rc).filter(r=>!r.quar&&!CONT.has((getById('locations',r.loc)||{}).type));if(!rows.length)return alert('No recalled stock outside quarantine at this branch.');
 if(!confirm('Move '+r3(rows.reduce((a,r)=>a+r.q,0))+' units of '+prod(rc.p).name+' to quarantine?'))return;
 const ql=qLoc(),c=prod(rc.p).cost||0,n0=S.moves.length;
 try{rows.forEach(r=>{mv(rc.p,r.loc,-r.q,'recall-hold',rc.no,c,r.lot);mv(rc.p,ql.id,r.q,'recall-hold',rc.no,c,r.lot)})}catch(e){S.moves.length=n0;return alert(e.message)}
 const b=rc.br[cur()]=rc.br[cur()]||{held:[],done:[]};rows.forEach(r=>b.held.push({lot:r.lot,q:r.q,cost:c}));b.date=today();b.by=U.name;touch(rc);log('recall stock held',rc.no+' '+rows.length+' lot row(s)');save();if(CLOUD)pushNow();render()};
window.recallDispose=(id,mode)=>{if(!need('qm.manage'))return;const rc=getById('recalls',id),b=rc&&rc.br[cur()];if(!b)return;const held=b.held.filter(h=>!h.gone);if(!held.length)return alert('Nothing held at this branch.');
 const ql=qLoc(),rec=recLoc();if(mode==='release'&&!rec)return alert('No RECEIVING BAY location.');
 if(!confirm((mode==='writeoff'?'Write off ':'Release ')+held.length+' held lot row(s)?'))return;
 const n0=S.moves.length,j0=S.journals.length;let val=0;
 try{held.forEach(h=>{mv(rc.p,ql.id,-h.q,'recall-'+mode,rc.no,h.cost,h.lot);if(mode==='release')mv(rc.p,rec.id,h.q,'recall-release',rc.no,h.cost,h.lot);else val+=h.q*h.cost});
  val=r2(val);if(val>0)je(rc.no,'Recalled stock written off',[{acc:'5100',dr:val},{acc:'1200',cr:val}]);held.forEach(h=>{h.gone=mode});touch(rc);log('recall '+mode,rc.no);save();if(CLOUD)pushNow();render()}
 catch(e){S.moves.length=n0;S.journals.length=j0;alert(e.message)}};
window.recallClose=id=>{if(!need('qm.manage'))return;const rc=getById('recalls',id);if(!rc||rc.status!=='open')return;
 const left=recallStock(rc).filter(r=>r.quar).reduce((a,r)=>a+r.q,0);if(left>0)return alert(r3(left)+' recalled units are still in quarantine. Write them off or release them first.');
 const loose=recallStock(rc).filter(r=>!r.quar).reduce((a,r)=>a+r.q,0);if(loose>0)return alert(r3(loose)+' recalled units are still on the shelves. Hold them first.');
 rc.status='closed';rc.closed=today();touch(rc);log('recall closed',rc.no);save();if(CLOUD)pushNow();render()};
window.recallView=id=>{const rc=getById('recalls',id);if(!rc)return;const T=recallTrace(rc),S_=recallStock(rc);
 modal(`<h3>${rc.no} · ${esc(prod(rc.p).name)}</h3><p class="mu">Class ${rc.sev} · ${rc.lots.length?'Lots '+esc(rc.lots.join(', ')):'Every lot'} · ${esc(rc.why)}</p>
 <h4>Stock still here</h4><div class="tw"><table><tr><th>Where</th><th>Lot</th><th class="ra">Qty</th></tr>${S_.map(r=>`<tr><td>${esc(r.name)}</td><td>${esc(r.lot)}</td><td class="ra">${r.q}</td></tr>`).join('')||'<tr><td colspan="3" class="mu">None.</td></tr>'}</table></div>
 <h4>Sold or delivered (who to contact)</h4><div class="tw"><table><tr><th>Type</th><th>Document</th><th>Customer</th><th>Date</th><th>Lot</th><th class="ra">Qty</th></tr>${T.map(t=>`<tr><td>${t.kind}</td><td>${esc(t.doc)}</td><td>${esc(t.cust)}</td><td>${t.date}</td><td>${esc(t.lot)}</td><td class="ra">${t.q}</td></tr>`).join('')||'<tr><td colspan="6" class="mu">No recorded sales of these lots.</td></tr>'}</table></div><div class="ac"><button onclick="closeM()">Close</button></div>`,true)};
function recallPanel(){const L=S.recalls.filter(r=>!r.del).sort((a,b)=>b.t-a.t);
 return `<p class="mu">A recall pulls stock of a product or specific lots off sale at each branch, shows who bought it, and ends when every unit is written off or released. Recalled lots are marked in the expiry list.</p><div class="tb">${B('qm.manage','<button onclick="recallNew()">+ Start a recall</button>')}</div>
 <div class="tw pn"><table><tr><th>No.</th><th>Date</th><th>Product</th><th>Lots</th><th>Class</th><th>Reason</th><th>Status</th><th></th></tr>${L.map(r=>{const b=r.br[cur()];const held=b?b.held.filter(h=>!h.gone).length:0;return `<tr><td>${r.no}</td><td>${r.date}</td><td>${esc(prod(r.p).name)}</td><td>${esc(r.lots.join(', ')||'all')}</td><td>${r.sev}</td><td>${esc(r.why)}</td><td><span class="tag">${r.status}</span></td><td class="ra"><button class="b2 sm" onclick="recallView('${r.id}')">Trace</button>${r.status==='open'?` ${B('stock.adjust',`<button class="sm" onclick="recallHold('${r.id}')">Hold stock here</button>`)}${held?` ${B('qm.manage',`<button class="b2 sm" onclick="recallDispose('${r.id}','writeoff')">Write off</button> <button class="b2 sm" onclick="recallDispose('${r.id}','release')">Release</button>`)}`:''} ${B('qm.manage',`<button class="b2 sm" onclick="recallClose('${r.id}')">Close</button>`)}`:''}</td></tr>`}).join('')||'<tr><td colspan="8" class="mu">No recalls.</td></tr>'}</table></div>`}

/* ============ phase 9: demand forecast (moving average, smoothing, seasonality), accuracy, safety stock, EOQ ============ */
const fcNum=(k,d)=>{const v=+S.settings[k];return v>=0&&isFinite(v)&&S.settings[k]!==undefined&&S.settings[k]!==''?v:d};
const monthKey=d=>d.slice(0,7);
const monthAdd=(k,n)=>{let [y,m]=k.split('-').map(Number);m+=n;y+=Math.floor((m-1)/12);m=((m-1)%12+12)%12+1;return y+'-'+String(m).padStart(2,'0')};
const ZS={90:1.28,95:1.65,99:2.33};
/* monthly sales units per product for complete months, from the stock ledger */
function fcSeries(){const cur_=monthKey(today()),by={},first={};
 for(const m of S.moves){if(!inSc(m.branchId,scope()))continue;if(m.type!=='sale'&&m.type!=='delivery'&&!(m.type==='return'&&m.q>0))continue;const k=monthKey(m.date||'');if(!k||k>=cur_)continue;
  const o=by[m.p]=by[m.p]||{};o[k]=(o[k]||0)+(m.type==='return'?-m.q:-m.q)}
 return by}
const fcMean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:0;
const fcSD=a=>{if(a.length<2)return 0;const m=fcMean(a);return Math.sqrt(a.reduce((x,y)=>x+(y-m)*(y-m),0)/(a.length-1))};
function fcSES(a,al){if(!a.length)return 0;let l=a[0];for(let i=1;i<a.length;i++)l=al*a[i]+(1-al)*l;return l}
/* build the full list of complete months from first sale to last complete month, zeros included */
function fcFull(o,upto){const ks=Object.keys(o).sort();if(!ks.length)return{keys:[],v:[]};const keys=[];for(let k=ks[0];k<=upto;k=monthAdd(k,1))keys.push(k);return{keys,v:keys.map(k=>Math.max(0,o[k]||0))}}
function fcOne(o,al,target){const up=monthAdd(monthKey(today()),-1),F=fcFull(o,up),v=F.v,n=v.length;if(n<2)return{n,ok:false,v};
 /* seasonal index for the target calendar month: needs two or more years of history */
 const calIdx=k=>{const mm=k.slice(5);const same=F.keys.map((kk,i)=>kk.slice(5)===mm?v[i]:null).filter(x=>x!==null);return same.length>=2&&n>=24&&fcMean(v)>0?fcMean(same)/fcMean(v):1};
 const fc=(arr,keyNext,useSeas)=>{const ma=fcMean(arr.slice(-3)),ses=fcSES(arr,al);return{ma,ses}};
 /* backtest the last 3 complete months: forecast each from the data before it */
 let eMA=0,eSES=0,act=0,bMA=0,bSES=0;const bt=Math.min(3,n-2);
 for(let i=n-bt;i<n;i++){const pre=v.slice(0,i),f=fc(pre);act+=v[i];eMA+=Math.abs(f.ma-v[i]);eSES+=Math.abs(f.ses-v[i]);bMA+=f.ma-v[i];bSES+=f.ses-v[i]}
 const f=fc(v),nextKey=monthAdd(up,1),si=calIdx(nextKey);
 const wMA=act>0?eMA/act:null,wSES=act>0?eSES/act:null;const best=wSES!==null&&wMA!==null&&wSES<=wMA?'smoothing':'moving average';
 const base=best==='smoothing'?f.ses:f.ma;
 return{ok:true,n,v,ma:f.ma,ses:f.ses,si,seasonal:si!==1,best,wape:best==='smoothing'?wSES:wMA,bias:act>0?(best==='smoothing'?bSES:bMA)/act:null,next:Math.max(0,base*si),sd:fcSD(v.slice(-12)),avg:fcMean(v.slice(-12))}}
function fcData(){const al=Math.min(0.9,Math.max(0.05,fcNum('fcAlpha',0.3))),lead=opsNum('leadDays',7),z=ZS[S.settings.fcService]||1.65,S_=fcNum('orderCost',2000),h=Math.max(0.01,fcNum('holdPct',20)/100);
 const by=fcSeries(),on={},inc={};for(const x of S.moves)if(inSc(x.branchId,scope()))on[x.p]=(on[x.p]||0)+x.q;
 S.po.filter(o=>inS(o)&&poOpen(o)).forEach(o=>o.lines.forEach(l=>inc[l.p]=(inc[l.p]||0)+Math.max(0,l.q-l.rec)));
 const rows=[];
 for(const p of S.products){if(pHidden(p))continue;const o=by[p.id];if(!o)continue;const f=fcOne(o,al,null);if(!f.ok||f.avg<=0&&f.next<=0)continue;
  const L=(+p.lead>0?+p.lead:lead),dm=f.next/30,sdm=f.sd/Math.sqrt(30),ss=Math.ceil(z*sdm*Math.sqrt(L)),rop=Math.ceil(dm*L+ss);
  const D=f.avg*12,eoq=p.cost>0&&D>0?Math.max(1,Math.ceil(Math.sqrt(2*D*S_/(p.cost*h)))):Math.ceil(f.next);
  const pos=r3((on[p.id]||0)+(inc[p.id]||0));
  const sug=pos<=rop?Math.max(1,Math.ceil(rop+eoq-pos)):0;
  rows.push({p,f,L,ss,rop,eoq,on:r3(on[p.id]||0),inc:r3(inc[p.id]||0),pos,sug,cover:dm>0?Math.round((on[p.id]||0)/dm):null})}
 return{rows,al,z,S_,h,lead}}
let fcFilter='order';
function fcPage(){if(!can('v:stock'))return '<p class="mu">No permission.</p>';const D=fcData(),all=D.rows;const R=(fcFilter==='order'?all.filter(r=>r.sug>0):all).sort((a,b)=>b.sug*b.p.cost-a.sug*a.p.cost||b.f.next-a.f.next);
 const wp=all.filter(r=>r.f.wape!==null),acc=wp.length?1-wp.reduce((a,r)=>a+r.f.wape,0)/wp.length:null;
 const pct=x=>x===null||x===undefined?'':Math.round(x*100)+'%';
 return `<h2>Forecast and replenishment</h2>${ro()}<p class="mu">Demand is the units sold per complete month. Each product uses the better of a 3-month moving average and exponential smoothing, judged on the last 3 months. A seasonal factor is used only when there are two or more years of sales. Safety stock covers ${Math.round(D.z>2?99:D.z>1.5?95:90)}% of lead-time swings. Order size (EOQ) uses ${money(D.S_)} per order and ${Math.round(D.h*100)}% yearly holding cost.</p>
 <div class="cards"><div class="card"><small>Products forecast</small><b>${all.length}</b></div><div class="card"><small>Need an order now</small><b>${all.filter(r=>r.sug>0).length}</b></div><div class="card"><small>Forecast accuracy (last 3 months)</small><b>${acc===null?'n/a':pct(Math.max(0,acc))}</b></div></div>
 <div class="tb"><button class="b2" onclick="fcFilter=fcFilter==='order'?'all':'order';render()">Showing: ${fcFilter==='order'?'products to order':'all products'}</button>${B('settings','<button class="b2" onclick="fcSet()">Forecast settings</button>')}${B('po.create',`<button onclick="fcMakePO()">Create draft purchase orders</button>`)}</div>
 <div class="tw pn"><table><tr><th>Product</th><th class="ra">Avg / month</th><th class="ra">Next month</th><th>Method</th><th class="ra">Error</th><th class="ra">Lead days</th><th class="ra">Safety</th><th class="ra">Reorder at</th><th class="ra">On hand + on order</th><th class="ra">Order size</th><th class="ra">Order now</th></tr>${R.slice(0,300).map(r=>`<tr><td>${esc(r.p.name)}${r.f.seasonal?' <span class="tag partial">seasonal ×'+r2(r.f.si)+'</span>':''}${r.f.n<4?' <span class="tag">short history</span>':''}</td><td class="ra">${r2(r.f.avg)}</td><td class="ra">${Math.round(r.f.next)}</td><td>${r.f.best}</td><td class="ra">${pct(r.f.wape)}</td><td class="ra">${r.L}</td><td class="ra">${r.ss}</td><td class="ra">${r.rop}</td><td class="ra">${r.pos}</td><td class="ra">${r.eoq}</td><td class="ra"><b>${r.sug||''}</b></td></tr>`).join('')||'<tr><td colspan="11" class="mu">Nothing to order. Forecasts need at least two complete months of sales.</td></tr>'}</table></div>`}
window.fcSet=()=>{if(!need('settings'))return;openForm('Forecast settings',[{k:'al',label:'Smoothing weight (0.05 to 0.9; higher follows recent months more)',val:String(fcNum('fcAlpha',0.3))},{k:'sv',label:'Service level',type:'select',opts:[['90','90%'],['95','95%'],['99','99%']],val:String(S.settings.fcService||95)},{k:'oc',label:'Cost of placing one order',val:String(fcNum('orderCost',2000))},{k:'hp',label:'Yearly holding cost, % of stock value',val:String(fcNum('holdPct',20))},{k:'ld',label:'Default lead time in days',val:String(opsNum('leadDays',7))}],o=>{
  const al=+o.al,oc=+o.oc,hp=+o.hp,ld=+o.ld;if(!(al>=0.05&&al<=0.9))throw new Error('Smoothing weight must be between 0.05 and 0.9.');if(!(oc>=0)||!(hp>0&&hp<=100)||!(ld>0))throw new Error('Check the order cost, holding cost and lead time.');
  S.settings.fcAlpha=al;S.settings.fcService=+o.sv;S.settings.orderCost=oc;S.settings.holdPct=hp;S.settings.leadDays=ld;save();if(CLOUD)pushNow();render()},'Save')};
window.fcMakePO=()=>{if(!need('po.create'))return;const R=fcData().rows.filter(r=>r.sug>0);if(!R.length)return alert('Nothing to order.');
 if(!confirm('Create draft purchase orders for '+R.length+' product(s)? They stay as drafts until you confirm them.'))return;
 const res=postReorder(R.map(r=>({p:r.p.id,q:r.sug})));save();if(CLOUD)pushNow();alert((res.made.length?'Created: '+res.made.join(', ')+'. ':'')+(res.skip.length?'No vendor set for: '+res.skip.slice(0,8).join(', ')+(res.skip.length>8?'…':'')+'.':''));render()};

/* ============ online store: ERP side. Catalogue publishing, web orders -> delivery orders, status sync ============ */
const WEBX=new Set(['quarantine','issuing','dispatch','receiving']);
function webAvail(b){const m=lotStock(b),cons=consLoc(),by={};
 for(const k in m){const q=m[k];if(q<=0)continue;const [l,p]=k.split('|');const L=getById('locations',l);if(!L||cons.has(l)||WEBX.has(L.type)||CONT.has(L.type))continue;by[p]=r3((by[p]||0)+q)}
 for(const d of S.dos)if(d.branchId===b&&d.status==='draft')for(const l of d.lines||[])if(by[l.p])by[l.p]=r3(by[l.p]-(l.q||0));
 const rs=xfReserved(b);for(const p in rs)if(by[p])by[p]=r3(by[p]-rs[p]);return by}
let webLoaded=false,webTab='orders',webRows=[],webFilter='open',webMsg='',webQ='',webBusy=false;
function webSB(){if(!CLOUD)throw new Error('The online store needs the cloud connection. Sign in with internet.');return SB}
const webErr=r=>{if(r.error)throw new Error(r.error.message||String(r.error));return r.data};
async function webLoad(){try{webBusy=true;const d=webErr(await webSB().from('web_orders').select('*').order('created_at',{ascending:false}).limit(300));webRows=d||[];webMsg=''}catch(e){webMsg=e.message}finally{webBusy=false;if(page==='web')render()}}
function webPage(){if(!can('v:web'))return '<p class="mu">You do not have permission for web orders.</p>';
 const tabs=`<div class="tb"><button class="${webTab==='orders'?'':'b2'}" onclick="webTab='orders';webLoad()">Orders</button><button class="${webTab==='cat'?'':'b2'}" onclick="webTab='cat';render()">Catalogue</button><button class="${webTab==='set'?'':'b2'}" onclick="webTab='set';render()">Store settings</button></div>`;
 return `<h2>Online store</h2>${ro()}${tabs}${webMsg?`<p class="mu"><b>${esc(webMsg)}</b></p>`:''}${webTab==='cat'?webCat():webTab==='set'?webSet():webOrders()}`}
function webOrders(){if(!webLoaded&&CLOUD&&!webBusy){webLoaded=true;setTimeout(webLoad,0)}const L=webRows.filter(o=>webFilter==='all'||(webFilter==='open'?['new','confirmed','packed','out'].includes(o.status):o.status===webFilter));
 const T={new:'new',confirmed:'confirmed',packed:'packing',out:'out for delivery',delivered:'delivered',cancelled:'cancelled'};
 return `<div class="tb"><select onchange="webFilter=this.value;render()">${['open','new','delivered','cancelled','all'].map(x=>`<option value="${x}" ${webFilter===x?'selected':''}>${x==='open'?'Open orders':x[0].toUpperCase()+x.slice(1)}</option>`).join('')}</select><button class="b2" onclick="webLoad()">${webBusy?'Loading…':'Refresh'}</button>${B('do.create','<button class="b2" onclick="webSync()">Update statuses from deliveries</button>')}</div>
 <div class="tw pn"><table><tr><th>Order</th><th>Placed</th><th>Customer</th><th>Items</th><th class="ra">Total</th><th>Payment</th><th>Status</th><th></th></tr>${L.map(o=>`<tr><td>${esc(o.order_no)}${o.erp_do?'<br><small class="mu">'+esc(o.erp_do)+'</small>':''}</td><td>${esc(String(o.created_at).slice(0,16).replace('T',' '))}</td><td>${esc(o.customer_name)}<br><small class="mu">${esc(o.phone)}</small></td><td>${o.items.map(i=>esc(i.name)+' × '+i.q).join(', ')}</td><td class="ra">${money(o.total)}</td><td>${o.pay_method==='cod'?'Pay on delivery':'Card'} <span class="tag">${o.pay_status}</span></td><td><span class="tag">${T[o.status]||o.status}</span></td><td class="ra"><button class="b2 sm" onclick="webView('${o.id}')">Open</button>${o.status==='new'?B('do.create',` <button class="sm" onclick="webConfirm('${o.id}')">Confirm</button> <button class="b2 sm" onclick="webCancel('${o.id}')">Cancel</button>`):''}</td></tr>`).join('')||`<tr><td colspan="8" class="mu">${webRows.length?'No orders in this group.':'No orders loaded yet. Press Refresh.'}</td></tr>`}</table></div>`}
window.webView=id=>{const o=webRows.find(x=>x.id===id);if(!o)return;modal(`<h3>${esc(o.order_no)}</h3><p><b>${esc(o.customer_name)}</b> · ${esc(o.phone)}${o.email?' · '+esc(o.email):''}<br>${esc(o.address)}${o.city?', '+esc(o.city):''}</p>${o.note?`<p class="mu">Note: ${esc(o.note)}</p>`:''}<div class="tw"><table><tr><th>Item</th><th class="ra">Qty</th><th class="ra">Price</th></tr>${o.items.map(i=>`<tr><td>${esc(i.name)}</td><td class="ra">${i.q}</td><td class="ra">${money(i.price)}</td></tr>`).join('')}<tr><td colspan="2">Delivery</td><td class="ra">${money(o.delivery_fee)}</td></tr><tr><td colspan="2"><b>Total</b></td><td class="ra"><b>${money(o.total)}</b></td></tr></table></div><p class="mu">${o.pay_method==='cod'?'Pay on delivery':'Card payment'} · ${o.pay_status}${o.pay_ref?' · ref '+esc(o.pay_ref):''}</p><div class="ac"><button onclick="closeM()">Close</button></div>`,true)};
function webCust(o){const ph=o.phone.replace(/\D/g,'').slice(-9);let c=S.partners.find(p=>!p.del&&p.type!=='vendor'&&(p.phone||'').replace(/\D/g,'').slice(-9)===ph&&ph.length>=7);
 if(!c){c={id:nid('C'),name:o.customer_name,type:'customer',phone:o.phone,email:o.email||'',disc:0,terms:0,u:now()};S.partners.push(c)}return c}
window.webConfirm=async id=>{if(!need('do.create'))return;const o=webRows.find(x=>x.id===id);if(!o||o.status!=='new')return;if(webBusy)return;
 if((S.settings.webBranch||cur())!==cur())return alert('Confirm web orders at the web branch: '+brName(S.settings.webBranch));
 for(const i of o.items)if(!getById('products',i.p))return alert('Product '+i.name+' no longer exists in the ERP.');
 if(o.pay_method==='paystack'&&o.pay_status!=='paid'&&!confirm('This card order has NOT been paid yet. Confirm anyway?'))return;
 webBusy=true;const n0=S.partners.length;let d=null;
 try{const c=webCust(o);d={id:nid('DO'),no:nextNo('DO'),branchId:cur(),date:today(),t:now(),custId:c.id,x:{},lines:o.items.map(i=>({p:i.p,q:+i.q,price:+i.price,d:0})),picks:[],status:'draft',u:now(),by:U.id,webNo:o.order_no,webId:o.id,webPaid:o.pay_status==='paid'?o.pay_ref||'paid':'',webFee:+o.delivery_fee||0,webAddr:o.address+(o.city?', '+o.city:''),webAmt:+o.total||0};
  S.dos.push(d);webErr(await webSB().rpc('web_set_status',{oid:o.id,st:'confirmed',do_no:d.no,cust:c.id}));
  log('web order confirmed',o.order_no+' → '+d.no);fire('do.created',d);save();alert(o.order_no+' confirmed as delivery order '+d.no+'.'+(o.delivery_fee>0?' Delivery fee '+money(o.delivery_fee)+' will be added to the invoice when it is delivered.':'')+(d.webPaid?' It was paid by card ('+d.webPaid+'): do not collect payment again.':''))}
 catch(e){if(d){const i=S.dos.indexOf(d);if(i>=0)S.dos.splice(i,1)}S.partners.length=n0;alert(e.message)}
 finally{webBusy=false}await webLoad()};
window.webCancel=async id=>{if(!need('do.create'))return;const o=webRows.find(x=>x.id===id);if(!o||o.status!=='new')return;if(!confirm('Cancel '+o.order_no+'? The stock goes back on the web shelf.'))return;
 try{webErr(await webSB().rpc('web_set_status',{oid:id,st:'cancelled'}));log('web order cancelled',o.order_no)}catch(e){alert(e.message)}await webLoad()};
window.webSync=async()=>{if(!need('do.create'))return;let n=0;
 try{for(const o of webRows.filter(x=>['confirmed','packed','out'].includes(x.status)&&x.erp_do)){const d=S.dos.find(z=>z.no===o.erp_do);if(!d)continue;
  const want=d.status==='cancelled'?'cancelled':d.status==='delivered'?'delivered':d.status==='loaded'?'out':d.status==='picked'?'packed':'confirmed';if(want===o.status)continue;
  try{webErr(await webSB().rpc('web_set_status',{oid:o.id,st:want}));n++}catch(e){/* a step that is not allowed is skipped; the next press retries */}}
  webMsg=n+' order(s) updated.'}catch(e){webMsg=e.message}await webLoad()};
/* ---- catalogue ---- */
function webCat(){const q=webQ.toLowerCase(),av=webAvail(S.settings.webBranch||cur());
 const L=S.products.filter(p=>!pHidden(p)&&(!q||(p.name+' '+(p.sku||'')+' '+(p.category||'')).toLowerCase().includes(q)));const shown=S.products.filter(p=>!pHidden(p)&&p.webShow).length;
 return `<p class="mu">Tick the products to sell online, then press <b>Publish to web</b>. Customers see the name, picture, price and what is left. ${shown} product(s) ticked. Stock is counted at the web branch (${esc(brName(S.settings.webBranch||cur()))}) after delivery orders, transfers and unconfirmed web orders. Prices are the selling price after price rules that need no customer and no minimum quantity (such as category offers and expiry markdowns). Press Publish again after a rule changes.</p>
 <div class="tb"><input placeholder="Search products" value="${esc(webQ)}" onchange="webQ=this.value;render()">${B('prod.edit',`<button class="b2" onclick="webTickAll(true)">Tick all shown</button><button class="b2" onclick="webTickAll(false)">Untick all shown</button>`)}${B('prod.edit','<button onclick="webPublish()">Publish to web</button>')}</div>
 <div class="tw pn"><table><tr><th>Online</th><th>Product</th><th>Category</th><th class="ra">Price</th><th class="ra">Available</th><th>Picture</th></tr>${L.slice(0,200).map(p=>`<tr><td><input type="checkbox" ${p.webShow?'checked':''} onchange="webTick('${p.id}',this.checked)"></td><td>${esc(p.name)}</td><td>${esc(p.category||'')}</td><td class="ra">${money(p.price)}</td><td class="ra">${Math.max(0,av[p.id]||0)}</td><td>${/^https:\/\//.test(p.img||'')?'yes':'<span class="mu">none</span>'}</td></tr>`).join('')||'<tr><td colspan="6" class="mu">No products.</td></tr>'}</table></div>${L.length>200?'<p class="mu">First 200 shown. Search to narrow.</p>':''}`}
window.webTick=(id,v)=>{if(!can('prod.edit'))return;const p=getById('products',id);if(!p)return;p.webShow=!!v;touch(p);save()};
window.webTickAll=v=>{if(!need('prod.edit'))return;const q=webQ.toLowerCase();const L=S.products.filter(p=>!pHidden(p)&&(!q||(p.name+' '+(p.sku||'')+' '+(p.category||'')).toLowerCase().includes(q)));if(!confirm((v?'Tick ':'Untick ')+L.length+' product(s)?'))return;L.forEach(p=>{if(!!p.webShow!==v){p.webShow=v;touch(p)}});save();render()};
window.webPublish=async()=>{if(!need('prod.edit'))return;if(webBusy)return;const b=S.settings.webBranch||cur();if(b!==cur())return alert('Publish from the web branch: '+brName(b));
 webBusy=true;try{const sb=webSB(),open={};const oq=webErr(await sb.rpc('web_open_qty'))||[];oq.forEach(r=>open[r.p]=+r.q);
  const av=webAvail(b),rows=[],hide=[];
  for(const p of S.products){if(p.webShow&&!pHidden(p)){rows.push({id:p.id,sku:p.sku||'',name:p.name,category:p.category||'',subcategory:p.sub||'',price:r2(+(plPrice(p,1,'').price)||0),stock:Math.max(0,Math.floor((av[p.id]||0)-(open[p.id]||0))),descr:String(p.descr||'').slice(0,500),img:/^https:\/\//.test(p.img||'')?p.img:'',visible:true,updated_at:new Date().toISOString()});p.webPub=true}
   else if(p.webPub){hide.push({id:p.id,sku:p.sku||'',name:p.name,price:r2(+p.price||0),stock:0,visible:false,updated_at:new Date().toISOString()});p.webPub=false}}
  const all=rows.concat(hide);for(let i=0;i<all.length;i+=400)webErr(await sb.from('web_products').upsert(all.slice(i,i+400),{onConflict:'id'}));
  all.forEach(r=>{const p=getById('products',r.id);if(p)touch(p)});log('web catalogue published',rows.length+' shown, '+hide.length+' hidden');save();webMsg='Published '+rows.length+' product(s), hid '+hide.length+'.'}
 catch(e){webMsg=e.message}finally{webBusy=false;render()}};
/* ---- settings ---- */
let webCfgRow=null;
function webSet(){if(!webCfgRow&&CLOUD&&!webBusy)webCfgLoad();const c=webCfgRow;
 return `<p class="mu">The store stays <b>closed</b> until you open it here. Orders are checked and priced by the database, not by the customer's browser.</p>
 ${c?`<div class="pn"><p>Store: <b>${c.enabled?'OPEN':'closed'}</b> · Delivery fee ${money(c.delivery_fee)} · Free delivery over ${c.free_over>0?money(c.free_over):'never'} · Limit ${c.max_per_hour} orders per hour</p><div class="tb">${B('settings','<button onclick="webCfgEdit()">Change store settings</button>')}</div></div>`:'<p class="mu">Loading… (needs internet and supabase_ecommerce.sql run in Supabase)</p>'}
 <div class="pn"><p>Web branch (the branch that fills web orders): <b>${esc(brName(S.settings.webBranch||cur()))}</b></p><div class="tb">${B('settings','<button class="b2" onclick="webBranchHere()">Use this branch</button>')}</div></div>
 <div class="pn"><p>Store address for customers: <code>store.html</code> next to the ERP (for example https://your-site/store.html).</p></div>`}
async function webCfgLoad(){try{webBusy=true;const d=webErr(await webSB().from('web_config').select('*').eq('id',1).single());webCfgRow=d}catch(e){webMsg=e.message}finally{webBusy=false;if(page==='web')render()}}
window.webCfgEdit=()=>{if(!need('settings')||!webCfgRow)return;const c=webCfgRow;openForm('Store settings',[{k:'en',label:'Store',type:'select',opts:[['0','Closed'],['1','Open']],val:c.enabled?'1':'0'},{k:'fee',label:'Delivery fee',val:String(c.delivery_fee)},{k:'free',label:'Free delivery over (0 = never)',val:String(c.free_over)},{k:'max',label:'Most orders per hour (whole store)',val:String(c.max_per_hour)}],async o=>{
  const fee=+o.fee,fr=+o.free,mx=Math.floor(+o.max);if(!(fee>=0)||!(fr>=0)||!(mx>0))throw new Error('Check the numbers.');
  webErr(await webSB().from('web_config').update({enabled:o.en==='1',delivery_fee:fee,free_over:fr,max_per_hour:mx}).eq('id',1));log('web store settings',o.en==='1'?'opened':'closed');webCfgRow=null;render()},'Save')};
window.webBranchHere=()=>{if(!need('settings'))return;S.settings.webBranch=cur();save();if(CLOUD)pushNow();render()};

