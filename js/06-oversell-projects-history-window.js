/* ============ oversell control: device shares while offline, approval to sell below zero, repair after sync ============ */
if(!COLL.includes('devices'))COLL.push('devices');
Object.keys(ROLES).forEach(k=>{if(k==='manager')ROLES[k].p.push('pos.oversell')});
let ovInfo=null;
function devTouch(){if(!CLOUD||!U)return;const id='DV_'+cur()+'_'+devTag();let d=S.devices.find(x=>x.id===id);
 if(!d){S.devices.push({id,branchId:cur(),tag:devTag(),last:now(),u:now()});save()}else if(now()-d.last>36e5||d.retired){d.last=now();d.retired=false;touch(d);save()}}
setInterval(()=>{try{devTouch()}catch(e){}},60000);
const devCount=b=>Math.max(1,S.devices.filter(d=>d.branchId===b&&!d.retired&&now()-d.last<7*864e5).length);
const isOff=()=>!!U&&!navigator.onLine&&devCount(cur())>1;
/* what the shop floor held when this device lost its connection; kept on the device so a reload does not reset it */
function offSnap(){let s=null;try{s=JSON.parse(localStorage.getItem('aso-offsnap')||'null')}catch(e){}
 if(!isOff()){if(s)try{localStorage.removeItem('aso-offsnap')}catch(e){}return null}
 if(!s||s.b!==cur()){const shop=locOf('shop');if(!shop)return null;const idx=stockIdx(cur()),m={};S.products.forEach(p=>{m[p.id]=Math.max(0,idx[shop.id+'|'+p.id]||0)});s={t:now(),b:cur(),m};try{localStorage.setItem('aso-offsnap',JSON.stringify(s))}catch(e){}}
 return s}
const offUsed=(p,s)=>r3(-S.moves.filter(m=>m.p===p&&m.type==='sale'&&m.t>=s.t&&m.branchId===s.b).reduce((a,m)=>a+m.q,0));
function oversellIssues(){const shop=locOf('shop');if(!shop)return[];const idx=stockIdx(cur()),need_={};cart.forEach(l=>need_[l.p]=(need_[l.p]||0)+cartUnits(l));
 const snap=offSnap(),n=devCount(cur()),out=[],rsv=xfReserved(cur());
 for(const p in need_){const have=Math.max(0,(idx[shop.id+'|'+p]||0)-(rsv[p]||0));
  if(need_[p]>have)out.push({p,need:need_[p],have,off:false});
  else if(snap){const share=Math.floor((snap.m[p]||0)/n),left=Math.max(0,share-offUsed(p,snap));if(need_[p]>left)out.push({p,need:need_[p],have:left,off:true})}}
 return out}
/* products whose shop-floor count is below zero, with the sales that caused it and where the stock really is */
function oversellData(){const b=cur(),shop=locOf('shop');if(!shop)return[];const m=lotStock(b),by={},oth={};
 for(const k in m){const [loc,p]=k.split('|');if(loc===shop.id)by[p]=(by[p]||0)+m[k];else{const L=getById('locations',loc);if(L&&L.type!=='quarantine'&&m[k]>0)(oth[p]=oth[p]||[]).push({loc,q:r3(m[k])})}}
 return Object.keys(by).filter(p=>r3(by[p])<0).map(p=>{const short=r3(-by[p]),spare=(oth[p]||[]).sort((a,c)=>c.q-a.q),sales=S.moves.filter(x=>x.p===p&&x.type==='sale'&&x.branchId===b&&x.t>now()-14*864e5).sort((a,c)=>c.t-a.t).slice(0,6);
  return {p,short,spare,sales,movable:spare.reduce((a,x)=>a+x.q,0)>=short}})}
function ovFix(p){if(!need('stock.move'))return;const d=oversellData().find(x=>x.p===p),shop=locOf('shop');if(!d||!d.movable)return alert('There is not enough stock in other locations to cover this.');
 let left=d.short;for(const s of d.spare){const a=Math.min(left,s.q);if(a>0){mv(p,s.loc,-a,'transfer','OVS',prod(p).cost,'');mv(p,shop.id,a,'transfer','OVS',prod(p).cost,'');left=r3(left-a)}}
 log('oversell repaired',prod(p).name+' moved '+d.short+' to shop floor');save();render()}
function ovRequest(p){if(!need('po.create'))return;const d=oversellData().find(x=>x.p===p);if(!d)return;const day=today();
 if(S.preqs.some(r=>r.status==='pending'&&r.lines.some(l=>l.p===p)))return alert('A purchase request for this product is already waiting.');
 S.preqs.push({id:nid('PR'),no:nextNo('PRQ'),branchId:cur(),date:day,t:now(),by:U.id,byName:U.name,lines:[{p,q:d.short}],note:'Oversold by '+d.short+' (stock is below zero). Raised from the Oversold list.',status:'pending',u:now()});log('oversell request',prod(p).name);save();render()}
function ovRetire(id){if(!need('ops.manage'))return;const d=S.devices.find(x=>x.id===id);if(!d)return;d.retired=true;touch(d);log('device retired',d.tag);save();render()}
function ovTab(){const L=oversellData(),pol=S.settings.oversell||'warn';
 return `<p class="mu">Two devices that sell offline at the same time cannot see each other's sales. To limit the damage, each device may sell only its share (stock when it went offline divided by the number of devices at this branch) while it has no connection. Selling beyond that, or below zero when the policy is "block", needs a supervisor. Anything that still goes below zero is listed here after the devices sync.</p>
 <div class="fg"><label>Policy when stock is short<select onchange="S.settings.oversell=this.value;save();render()" ${can('ops.manage')?'':'disabled'}><option value="warn" ${pol==='warn'?'selected':''}>Warn the cashier, allow the sale</option><option value="block" ${pol==='block'?'selected':''}>Block unless a supervisor approves</option></select></label></div>
 <h3>Oversold products</h3><div class="tw pn"><table><tr><th>Product</th><th>Short by</th><th>Recent sales</th><th>Elsewhere in branch</th><th></th></tr>${L.map(d=>`<tr><td>${esc(prod(d.p).name)}</td><td>${d.short}</td><td><small>${d.sales.map(s=>esc(s.ref)+' ('+(-s.q)+')').join(', ')}</small></td><td>${d.spare.map(s=>esc(locName(s.loc))+': '+s.q).join(', ')||'<span class="mu">none</span>'}</td><td class="ra">${d.movable?`<button class="b2 sm" onclick="ovFix('${d.p}')">Move to shop floor</button> `:''}<button class="b2 sm" onclick="ovRequest('${d.p}')">Request purchase</button></td></tr>`).join('')||'<tr><td colspan="5" class="mu">Nothing is oversold on this branch.</td></tr>'}</table></div>
 <h3>Devices at this branch</h3><div class="tw pn"><table><tr><th>Device</th><th>Last seen</th><th>Counts toward shares</th><th></th></tr>${S.devices.filter(d=>d.branchId===cur()).map(d=>{const live=!d.retired&&now()-d.last<7*864e5;return `<tr><td>${esc(d.tag)}</td><td>${new Date(d.last).toLocaleString()}</td><td>${live?'yes':'no'}</td><td class="ra">${live&&can('ops.manage')?`<button class="b2 sm" onclick="ovRetire('${d.id}')">Retire (lost or replaced)</button>`:''}</td></tr>`}).join('')||'<tr><td colspan="4" class="mu">No devices registered yet. Devices register themselves when signed in to the cloud.</td></tr>'}</table></div>`}

/* ============ warehouse task steps ============ */
['wtasks','projects','ptime','pcosts','saved'].forEach(c=>{if(!COLL.includes(c))COLL.push(c)});
Object.keys(ROLES).forEach(k=>{if(['warehouse','manager'].includes(k))ROLES[k].p.push('v:wms','wms.work');if(['purchasing','accounts'].includes(k))ROLES[k].p.push('v:wms')});
const WTY={putaway:'Put away',pick:'Pick',load:'Load check',replenish:'Replenish'};
const wtOpen=t=>t.status==='open'||t.status==='doing';
const lw=v=>String(v==null?'':v).trim().toLowerCase();
const scanP=(p,v)=>{v=lw(v);if(!v)return false;const q=prod(p);return v===lw(q.barcode)&&v!==''||v===lw(q.sku)||(q.packs||[]).some(k=>k.barcode&&lw(k.barcode)===v)||(()=>{const h=bcFind(v);return !!h&&h.p.id===p})()};
const scanL=(l,v)=>{v=lw(v);const L=getById('locations',l);return !!v&&!!L&&(v===lw(L.name)||v===lw(L.id)||(L.code&&v===lw(L.code)))};
function wmsSync(){if(!can('wms.work'))return false;const b=cur(),rec=locOf('receiving'),shop=locOf('shop'),m=lotStock(b),idx=stockIdx(b),want=new Map();let ch=false;
 if(rec&&isWH())for(const k in m){const [l,p,lot]=k.split('|'),q=r3(m[k]);if(l!==rec.id||q<=0)continue;const to=suggestLoc(p)||'';want.set('pa:'+p+':'+lot,{type:'putaway',p,lot,q,from:rec.id,to,title:'Put away '+q+' x '+prod(p).name+(to?' to '+locName(to):' (no location found)'),priority:'normal'})}
 S.dos.filter(d=>d.branchId===b&&['draft','picked'].includes(d.status)).forEach(d=>{const pk=d.status==='draft';want.set((pk?'pk:':'ld:')+d.id,{type:pk?'pick':'load',ref:d.id,title:(pk?'Pick ':'Load check ')+d.no+' for '+pn(d.custId),priority:'normal'})});
 if(shop)S.products.forEach(p=>{if(!(p.reorder>0))return;const on=idx[shop.id+'|'+p.id]||0;if(on>p.reorder)return;let src=null,sq=0;S.locations.filter(l=>l.branchId===b&&l.type==='storage').forEach(l=>{const q=idx[l.id+'|'+p.id]||0;if(q>sq){sq=q;src=l}});if(!src)return;const target=p.max>0?p.max:p.reorder*2,q=Math.min(r3(sq),r3(target-on));if(q>0)want.set('rp:'+p.id+':'+today(),{type:'replenish',p:p.id,q,from:src.id,to:shop.id,lot:'',title:'Move '+q+' x '+p.name+' from '+locName(src.id)+' to the shop floor',priority:'high'})});
 want.forEach((w,key)=>{const id='WT_'+hash(key+':'+b),t=S.wtasks.find(x=>x.id===id);
  if(!t){S.wtasks.push({id,no:nextNo('WT'),key,branchId:b,status:'open',created:today(),t:now(),u:now(),owner:'',done:0,...w});ch=true}
  else if(wtOpen(t)&&(t.q!==w.q||t.to!==w.to||t.title!==w.title)){Object.assign(t,{q:w.q,to:w.to,title:w.title,from:w.from});touch(t);ch=true}});
 S.wtasks.forEach(t=>{if(t.branchId===b&&wtOpen(t)&&!want.has(t.key)){t.status='done';t.auto=true;t.doneOn=today();t.doneAt=now();t.note='Finished outside the task list';touch(t);ch=true}});
 if(ch)save();return ch}
function wtClaim(id){if(!need('wms.work'))return;const t=S.wtasks.find(x=>x.id===id);if(!t||!wtOpen(t))return;if(t.owner&&t.owner!==U.id&&!can('ops.manage'))return alert('Another person has already taken this task.');t.owner=U.id;t.ownerName=U.name;t.status='doing';if(!t.startedAt)t.startedAt=now();touch(t);save();render()}
function wtRelease(id){const t=S.wtasks.find(x=>x.id===id);if(!t||!wtOpen(t)||(t.owner!==U.id&&!can('ops.manage')))return;t.owner='';t.ownerName='';t.status='open';touch(t);save();render()}
function wtExc(id){if(!need('wms.work'))return;const t=S.wtasks.find(x=>x.id===id);if(!t||!wtOpen(t))return;const r=prompt('What is wrong? (item missing, damaged, wrong location...)');if(!r||!r.trim())return alert('Write what is wrong so a manager can act.');
 t.status='exception';t.exception=r.trim();t.doneAt=now();touch(t);taskAdd({key:'wt:'+t.id,title:'Warehouse problem on '+t.no+': '+t.title,desc:r.trim(),priority:'high',ownerRole:'manager',kind:'manual'});log('wms exception',t.no);save();closeM();render()}
function wtDone(t,q){t.done=r3((t.done||0)+q);t.q=r3(t.q-q);if(t.q<=0.0001){t.status='done';t.doneOn=today();t.doneAt=now();t.doneBy=U.name}else t.status='doing';touch(t)}
function wtMove(id,pv,lv,qty){const t=S.wtasks.find(x=>x.id===id);if(!t||!wtOpen(t))throw new Error('This task is no longer open.');
 if(!['putaway','replenish'].includes(t.type))throw new Error('Not a move task.');if(t.owner&&t.owner!==U.id&&!can('ops.manage'))throw new Error('Another person has taken this task.');
 if(!t.to)throw new Error('No destination was found for this product. Add a putaway rule or a free storage location.');
 if(!scanP(t.p,pv))throw new Error('That is not the right product. Scan or type the barcode or SKU of '+prod(t.p).name+'.');
 if(!scanL(t.to,lv))throw new Error('That is not the right location. Go to '+locName(t.to)+' and scan it.');
 qty=r3(+qty);if(!(qty>0)||qty>t.q+1e-9)throw new Error('Quantity must be between 0 and '+t.q+'.');
 const have=lotStock(cur())[t.from+'|'+t.p+'|'+(t.lot||'')]||0;if(have+1e-9<qty)throw new Error('Only '+r3(have)+' is at '+locName(t.from)+' now. Refresh the list.');
 const c=prod(t.p).cost;mv(t.p,t.from,-qty,'transfer',t.no,c,t.lot||'');mv(t.p,t.to,qty,'transfer',t.no,c,t.lot||'');
 if(!t.startedAt){t.startedAt=now();t.owner=U.id;t.ownerName=U.name}wtDone(t,qty);log('wms '+t.type,t.no+' '+qty+' '+prod(t.p).name);save()}
function wtRun(id){const t=S.wtasks.find(x=>x.id===id);if(!t)return;if(t.status==='open')wtClaim(id);
 if(['putaway','replenish'].includes(t.type)){
  window._wtOk=()=>{try{wtMove(id,$('#wt_p').value,$('#wt_l').value,$('#wt_q').value);closeM();render()}catch(e){alert(e.message)}};
  modal(`<h3>${WTY[t.type]}: ${esc(prod(t.p).name)}</h3><p>Take <b>${t.q}</b> from <b>${esc(locName(t.from))}</b>${t.lot?' (lot '+esc(t.lot)+')':''} to <b>${esc(t.to?locName(t.to):'(no location)')}</b>.</p><div class="fg"><label>1. Scan the product<input id="wt_p" autocomplete="off" placeholder="barcode or SKU"></label><label>2. Scan the destination<input id="wt_l" autocomplete="off" placeholder="location name"></label><label>3. Quantity moved<input id="wt_q" type="number" step="any" min="0" value="${t.q}"></label></div><div class="ac"><button class="b2" onclick="wtExc('${t.id}')">Report a problem</button><button class="b2" onclick="closeM()">Close</button><button onclick="_wtOk()">Confirm move</button></div>`);return}
 const d=getById('dos',t.ref);if(!d){return alert('The delivery order is gone.')}
 if(t.type==='pick'){let lines=[];try{lines=allocate(d)}catch(e){return alert(e.message)}
  window._wtPk=()=>{try{const ok=lines.every((l,i)=>scanP(l.p,$('#wl'+i).value));if(!ok)throw new Error('Scan every item before confirming.');closeM();confirmPick(d.id);wmsSync();render()}catch(e){alert(e.message)}};
  modal(`<h3>Pick ${d.no}</h3><p>${esc(pn(d.custId))}. Walk to each location and scan the item you pick.</p><div class="tw"><table><tr><th>Location</th><th>Product</th><th>Quantity</th><th>Scan</th></tr>${lines.map((l,i)=>`<tr><td>${esc(locName(l.loc))}</td><td>${esc(prod(l.p).name)}</td><td>${l.q}</td><td><input id="wl${i}" autocomplete="off" style="width:140px"></td></tr>`).join('')}</table></div><div class="ac"><button class="b2" onclick="wtExc('${t.id}')">Report a problem</button><button class="b2" onclick="closeM()">Close</button><button onclick="_wtPk()">Confirm picked</button></div>`,1);return}
 closeM();loadCheck(d.id)}
let wmsTab='tasks',wtF='mine',wtT='all';
function wmsPage(){wmsSync();const tabs=[['tasks','Tasks'],['perf','Performance']];let body='';
 if(wmsTab==='tasks'){const L=S.wtasks.filter(t=>t.branchId===cur()&&(wtT==='all'||t.type===wtT)&&(wtF==='all'?true:wtF==='open'?wtOpen(t):wtF==='mine'?(wtOpen(t)&&(!t.owner||t.owner===U.id)):t.status===wtF)).sort((a,b)=>(wtOpen(b)-wtOpen(a))||(a.priority===b.priority?(a.t-b.t):a.priority==='high'?-1:1));
  body=`<div class="tb"><button class="b2" onclick="wmsSync();render()">Refresh list</button><select onchange="wtF=this.value;render()">${[['mine','Mine and unassigned'],['open','All open'],['done','Done'],['exception','Problems'],['all','Everything']].map(o=>`<option value="${o[0]}" ${wtF===o[0]?'selected':''}>${o[1]}</option>`).join('')}</select><select onchange="wtT=this.value;render()"><option value="all">All types</option>${Object.keys(WTY).map(k=>`<option value="${k}" ${wtT===k?'selected':''}>${WTY[k]}</option>`).join('')}</select></div><div class="tw pn"><table><tr><th>No.</th><th>Type</th><th>Task</th><th>Status</th><th>Taken by</th><th></th></tr>${L.map(t=>`<tr><td>${t.no}</td><td>${WTY[t.type]}</td><td>${esc(t.title)}</td><td>${t.status}${t.exception?' <small class="mu">('+esc(t.exception)+')</small>':''}</td><td>${esc(t.ownerName||'')}</td><td class="ra">${wtOpen(t)&&can('wms.work')?`<button class="sm" onclick="wtRun('${t.id}')">${t.status==='doing'&&t.owner===U.id?'Continue':'Start'}</button>${t.status==='doing'&&(t.owner===U.id||can('ops.manage'))?` <button class="b2 sm" onclick="wtRelease('${t.id}')">Release</button>`:''}`:''}</td></tr>`).join('')||'<tr><td colspan="6" class="mu">No tasks here. Tasks appear when goods wait in the receiving bay, deliveries need picking or loading, or the shop floor runs low.</td></tr>'}</table></div>`}
 if(wmsTab==='perf'){const done=S.wtasks.filter(t=>t.branchId===cur()&&t.status==='done'&&!t.auto),by={};done.forEach(t=>{const g=by[t.ownerName||'?']=by[t.ownerName||'?']||{n:0,ms:0,k:0};g.n++;if(t.startedAt&&t.doneAt){g.ms+=t.doneAt-t.startedAt;g.k++}});
  const open=S.wtasks.filter(t=>t.branchId===cur()&&wtOpen(t)),oldest=open.reduce((a,t)=>Math.max(a,Math.floor((now()-t.t)/36e5)),0);
  body=`<p class="mu">Open tasks: ${open.length} (oldest waiting ${oldest} h) · problems reported: ${S.wtasks.filter(t=>t.branchId===cur()&&t.status==='exception').length} · finished by people: ${done.length} · finished outside the list: ${S.wtasks.filter(t=>t.branchId===cur()&&t.auto).length}</p><div class="tw pn"><table><tr><th>Person</th><th>Tasks done</th><th>Average minutes (start to finish)</th></tr>${Object.entries(by).map(([n,g])=>`<tr><td>${esc(n)}</td><td>${g.n}</td><td>${g.k?r2(g.ms/g.k/6e4):'-'}</td></tr>`).join('')||'<tr><td colspan="3" class="mu">No finished tasks yet.</td></tr>'}</table></div>`}
 return `<h2>Warehouse tasks</h2>${ro()}<div class="tabs">${tabs.map(t=>`<button class="${wmsTab===t[0]?'on':''}" onclick="wmsTab='${t[0]}';render()">${t[1]}</button>`).join('')}</div>${body}`}

/* ============ projects ============ */
Object.keys(ROLES).forEach(k=>{if(['manager','purchasing','sales'].includes(k))ROLES[k].p.push('v:proj');if(k==='manager')ROLES[k].p.push('proj.manage');if(k==='accounts')ROLES[k].p.push('v:proj')});
const PST=['planning','active','on_hold','done','cancelled'];
let projTab='list',projSel='';
const ptasks=id=>S.tasks.filter(t=>t.project===id);
function projStats(p){const T=ptasks(p.id).filter(t=>t.status!=='cancelled'),done=T.filter(t=>t.status==='done').length,od=T.filter(t=>taskOpen(t)&&t.due<today()).length,
 hrs=r2(S.ptime.filter(x=>x.project===p.id).reduce((a,x)=>a+x.hours,0)),lab=r2(S.ptime.filter(x=>x.project===p.id).reduce((a,x)=>a+x.hours*x.rate,0)),oth=r2(S.pcosts.filter(x=>x.project===p.id).reduce((a,x)=>a+x.amount,0)),act=r2(lab+oth),
 pct=T.length?Math.round(done/T.length*100):0,used=p.budget>0?Math.round(act/p.budget*100):0;
 const health=p.status==='done'||p.status==='cancelled'?'closed':(p.budget>0&&act>p.budget)?'over budget':od>0||(p.budget>0&&used>pct+20)?'at risk':(p.due&&p.due<today()?'late':'on track');
 return {n:T.length,done,od,hrs,lab,oth,act,pct,used,health}}
function projForm(id){if(!need('proj.manage'))return;const p=id?getById('projects',id):{name:'',custId:'',owner:U.id,start:today(),due:addDays(today(),30),budget:0,rate:0,status:'planning',notes:''};
 openForm(id?'Edit project':'New project',[{k:'name',label:'Project name',val:p.name},{k:'custId',label:'Client (optional)',type:'select',opts:[['','None']].concat(S.partners.filter(x=>x.type==='customer').map(x=>[x.id,x.name])),val:p.custId},{k:'owner',label:'Project manager',type:'select',opts:S.users.filter(u=>u.active!==false).map(u=>[u.id,u.name]),val:p.owner},{k:'start',label:'Start',type:'date',val:p.start},{k:'due',label:'Due',type:'date',val:p.due},{k:'budget',label:'Budget',type:'number',val:p.budget},{k:'rate',label:'Default hourly cost',type:'number',val:p.rate},{k:'notes',label:'Notes',val:p.notes}],o=>{
  if(!o.name.trim())throw new Error('Project name is required');if(!o.start||!o.due||o.due<o.start)throw new Error('Choose a start date and a due date after it');if(o.budget<0||o.rate<0)throw new Error('Budget and rate cannot be negative');
  if(id)Object.assign(p,o,{name:o.name.trim(),u:now()});else{const n={id:nid('PJ'),no:nextNo('PRJ'),branchId:cur(),status:'planning',...o,name:o.name.trim(),u:now()};S.projects.push(n);projSel=n.id}log('project saved',o.name);return true})}
function projStatus(id,st){if(!need('proj.manage'))return;const p=getById('projects',id);if(!p)return;
 if(st==='done'){const open=ptasks(id).filter(taskOpen);if(open.length)return alert('Finish or cancel these tasks first: '+open.map(t=>t.title).slice(0,5).join(', ')+(open.length>5?'...':''))}
 p.status=st;touch(p);log('project '+st,p.no);save();render()}
function projTaskNew(pid){if(!need('proj.manage')&&!can('ops.manage'))return alert('Only a project manager can add project tasks.');const p=getById('projects',pid);
 openForm('New project task',[{k:'title',label:'Task'},{k:'owner',label:'Assigned to',type:'select',opts:S.users.filter(u=>u.active!==false).map(u=>[u.id,u.name]),val:p.owner},{k:'start',label:'Start',type:'date',val:today()},{k:'due',label:'Due',type:'date',val:p.due},{k:'priority',label:'Priority',type:'select',opts:[['normal','Normal'],['high','High'],['urgent','Urgent'],['low','Low']],val:'normal'}],o=>{
  if(!o.title.trim())throw new Error('Describe the task');if(!o.due||o.due<o.start)throw new Error('The due date must not be before the start');
  const t=taskAdd({title:o.title.trim(),desc:'Project '+p.no+': '+p.name,priority:o.priority,owner:o.owner,due:o.due,kind:'manual'});t.project=pid;t.start=o.start;log('project task',p.no+' '+o.title);return true})}
function projTime(pid){if(!need('v:proj'))return;const p=getById('projects',pid);
 openForm('Log time',[{k:'date',label:'Date',type:'date',val:today()},{k:'hours',label:'Hours',type:'number',val:1},{k:'rate',label:'Hourly cost',type:'number',val:p.rate},{k:'note',label:'What was done'}],o=>{
  if(!(o.hours>0&&o.hours<=24))throw new Error('Hours must be above 0 and at most 24');if(o.rate<0)throw new Error('Rate cannot be negative');if(!o.date||o.date>today())throw new Error('Choose a date that is not in the future');
  S.ptime.push({id:nid('PT'),project:pid,user:U.id,userName:U.name,date:o.date,hours:o.hours,rate:o.rate,note:o.note,branchId:cur(),u:now()});log('time logged',p.no+' '+o.hours+'h');return true})}
function projCost(pid){if(!need('proj.manage'))return;const p=getById('projects',pid);
 openForm('Add project cost',[{k:'date',label:'Date',type:'date',val:today()},{k:'amount',label:'Amount',type:'number',val:0},{k:'desc',label:'What was it for'}],o=>{
  if(!(o.amount>0))throw new Error('Enter an amount above zero');if(!o.desc.trim())throw new Error('Say what it was for');
  S.pcosts.push({id:nid('PC'),project:pid,date:o.date||today(),amount:o.amount,desc:o.desc.trim(),by:U.name,branchId:cur(),u:now()});log('project cost',p.no+' '+o.amount);return true})}
function projGantt(p){const T=ptasks(p.id).filter(t=>t.status!=='cancelled').sort((a,b)=>(a.start||a.created)<(b.start||b.created)?-1:1);if(!T.length)return '<p class="mu">No tasks yet.</p>';
 const d0=[p.start,...T.map(t=>t.start||t.created)].sort()[0],d1=[p.due,...T.map(t=>t.due)].sort().pop(),span=Math.max(1,dayDiff(d0,d1)),W=640,L=150,rowH=24,H=T.length*rowH+30,x=d=>L+Math.max(0,Math.min(1,dayDiff(d0,d)/span))*(W-L-10);
 return `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="Project timeline">${T.map((t,i)=>{const s=t.start||t.created,y=10+i*rowH,w=Math.max(4,x(t.due)-x(s)),col=t.status==='done'?'#16a34a':t.due<today()?'#dc2626':'#2563eb';return `<text x="4" y="${y+14}" font-size="11" fill="currentColor">${esc(t.title.slice(0,22))}</text><rect x="${x(s)}" y="${y+3}" width="${w}" height="14" rx="3" fill="${col}"><title>${esc(t.title)}: ${s} to ${t.due} (${t.status})</title></rect>`}).join('')}<line x1="${x(today())}" x2="${x(today())}" y1="0" y2="${H-14}" stroke="#f59e0b" stroke-dasharray="4 3"/><text x="${L}" y="${H-2}" font-size="10" fill="currentColor">${d0}</text><text x="${W-60}" y="${H-2}" font-size="10" fill="currentColor">${d1}</text></svg>`}
function projPage(){const P=S.projects.filter(inS),sel=getById('projects',projSel);let body='';
 if(!sel){body=`<div class="tb">${B('proj.manage','<button onclick="projForm()">+ Project</button>')}</div><div class="tw pn"><table><tr><th>No.</th><th>Project</th><th>Client</th><th>Manager</th><th>Due</th><th>Progress</th><th>Budget used</th><th>Health</th><th></th></tr>${P.map(p=>{const s=projStats(p);return `<tr><td>${p.no}</td><td>${esc(p.name)}</td><td>${esc(p.custId?pn(p.custId):'')}</td><td>${esc(userName(p.owner))}</td><td>${p.due}</td><td>${s.pct}% (${s.done}/${s.n})</td><td>${p.budget>0?s.used+'%':'-'}</td><td>${s.health}</td><td class="ra"><button class="b2 sm" onclick="projSel='${p.id}';projTab='ov';render()">Open</button></td></tr>`}).join('')||'<tr><td colspan="9" class="mu">No projects yet.</td></tr>'}</table></div>`}
 else{const s=projStats(sel),tabs=[['ov','Overview'],['tasks','Tasks'],['cost','Time and costs'],['gantt','Timeline']];
  let inner='';
  if(projTab==='ov'||!projTab||projTab==='list')inner=`<p><span class="tag">${sel.status}</span> <b>${s.health}</b> · ${sel.start} to ${sel.due}${sel.custId?' · client '+esc(pn(sel.custId)):''} · manager ${esc(userName(sel.owner))}</p><p>${esc(sel.notes)}</p><div class="tw pn"><table><tr><th>Tasks done</th><td>${s.done} of ${s.n} (${s.pct}%)</td></tr><tr><th>Overdue tasks</th><td>${s.od}</td></tr><tr><th>Hours logged</th><td>${s.hrs}</td></tr><tr><th>Labour cost</th><td>${money(s.lab)}</td></tr><tr><th>Other costs</th><td>${money(s.oth)}</td></tr><tr><th>Actual cost</th><td><b>${money(s.act)}</b>${sel.budget>0?' of budget '+money(sel.budget)+' ('+s.used+'%), remaining '+money(r2(sel.budget-s.act)):''}</td></tr></table></div><p class="mu">Costs here are management figures from logged time and costs. They do not post to the accounts.</p><div class="ac">${can('proj.manage')?`<button class="b2" onclick="projForm('${sel.id}')">Edit</button>${PST.filter(x=>x!==sel.status).map(x=>`<button class="b2 sm" onclick="projStatus('${sel.id}','${x}')">Mark ${x.replace('_',' ')}</button>`).join('')}`:''}</div>`;
  if(projTab==='tasks')inner=`<div class="tb"><button onclick="projTaskNew('${sel.id}')">+ Task</button></div><div class="tw pn"><table><tr><th>No.</th><th>Task</th><th>Assigned</th><th>Start</th><th>Due</th><th>Status</th><th></th></tr>${ptasks(sel.id).map(t=>`<tr><td>${t.no}</td><td>${esc(t.title)}</td><td>${esc(userName(t.owner))}</td><td>${t.start||''}</td><td ${taskOpen(t)&&t.due<today()?'style="color:#b42318;font-weight:700"':''}>${t.due}</td><td>${t.status}</td><td class="ra"><button class="b2 sm" onclick="taskView('${t.id}')">Open</button></td></tr>`).join('')||'<tr><td colspan="7" class="mu">No tasks yet.</td></tr>'}</table></div>`;
  if(projTab==='cost')inner=`<div class="tb"><button onclick="projTime('${sel.id}')">+ Log time</button>${B('proj.manage',`<button class="b2" onclick="projCost('${sel.id}')">+ Add cost</button>`)}</div><h3>Time</h3><div class="tw pn"><table><tr><th>Date</th><th>Person</th><th>Hours</th><th>Cost</th><th>Note</th></tr>${S.ptime.filter(x=>x.project===sel.id).sort((a,b)=>a.date<b.date?1:-1).map(x=>`<tr><td>${x.date}</td><td>${esc(x.userName)}</td><td>${x.hours}</td><td class="ra">${money(r2(x.hours*x.rate))}</td><td>${esc(x.note)}</td></tr>`).join('')||'<tr><td colspan="5" class="mu">No time logged.</td></tr>'}</table></div><h3>Other costs</h3><div class="tw pn"><table><tr><th>Date</th><th>What</th><th>Amount</th><th>By</th></tr>${S.pcosts.filter(x=>x.project===sel.id).map(x=>`<tr><td>${x.date}</td><td>${esc(x.desc)}</td><td class="ra">${money(x.amount)}</td><td>${esc(x.by)}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">No other costs.</td></tr>'}</table></div>`;
  if(projTab==='gantt')inner=`<div class="pn">${projGantt(sel)}</div><p class="mu">Blue is open, green is done, red is overdue. The dashed line is today.</p>`;
  body=`<div class="tb"><button class="b2" onclick="projSel='';render()">All projects</button></div><h3>${sel.no}: ${esc(sel.name)}</h3><div class="tabs">${tabs.map(t=>`<button class="${projTab===t[0]||(t[0]==='ov'&&projTab==='list')?'on':''}" onclick="projTab='${t[0]}';render()">${t[1]}</button>`).join('')}</div>${inner}`}
 return `<h2>Projects</h2>${ro()}${body}`}

/* ============ insights (business intelligence) ============ */
Object.keys(ROLES).forEach(k=>{if(['manager','accounts','sales','purchasing'].includes(k))ROLES[k].p.push('v:bi')});
let biF=today().slice(0,8)+'01',biT=today(),biTab='sales';
const hbar=(rows,fmt)=>{if(!rows.length)return '<p class="mu">No data in this period.</p>';const mx=Math.max(...rows.map(r=>Math.abs(r[1])),1),H=rows.length*26+6;
 return `<svg viewBox="0 0 640 ${H}" width="100%" role="img">${rows.map((r,i)=>{const w=Math.abs(r[1])/mx*380,y=i*26+3;return `<text x="4" y="${y+16}" font-size="12" fill="currentColor">${esc(String(r[0]).slice(0,26))}</text><rect x="190" y="${y+3}" width="${Math.max(1,w)}" height="16" rx="3" fill="${r[1]<0?'#dc2626':'var(--ac,#2563eb)'}"><title>${esc(r[0])}: ${fmt?fmt(r[1]):r[1]}</title></rect><text x="${196+w}" y="${y+16}" font-size="11" fill="currentColor">${fmt?fmt(r[1]):r[1]}</text>`}).join('')}</svg>`};
function biData(){const rows=salesRows(biF,biT,{}),sm=slSum(rows),days=Math.max(1,dayDiff(biF,biT)+1),T=tot(),by=(k,f)=>{const m={};rows.forEach(r=>{const g=m[r[k]]=m[r[k]]||{net:0,profit:0,q:0};g.net+=r.net;g.profit+=r.profit;g.q+=r.q});return Object.entries(m).map(([n,g])=>({n:f?f(n):n,net:r2(g.net),profit:r2(g.profit),q:r3(g.q),margin:g.net?r2(g.profit/g.net*100):0})).sort((a,b)=>b.net-a.net)};
 const month=days>62,trend={};rows.forEach(r=>{const k=month?r.date.slice(0,7):r.date;trend[k]=(trend[k]||0)+r.net});const tk=Object.keys(trend).sort();
 const stockVal=r2(S.products.reduce((a,p)=>a+Math.max(0,T[p.id]||0)*(p.cost||0),0)),cogsDay=sm.cost/days,ar=ageRows('inv',today()),ap=ageRows('bill',today());
 const bucket=a=>[0,1,2,3,4].map(b=>r2(a.filter(x=>x.b===b).reduce((s,x)=>s+x.due,0)));
 const cat={};S.products.forEach(p=>{const v=Math.max(0,T[p.id]||0)*(p.cost||0);if(v)cat[p.category||'(none)']=(cat[p.category||'(none)']||0)+v});
 const pay={};S.sales.filter(s=>inS(s)&&s.date>=biF&&s.date<=biT).forEach(s=>(s.pays||[]).forEach(x=>pay[x.m]=(pay[x.m]||0)+x.amt));
 const brs={};rows.forEach(r=>brs[r.branch]=(brs[r.branch]||0)+r.net);
 return {rows,sm,days,trend:{keys:tk,vals:tk.map(k=>r2(trend[k]))},prods:by('name'),custs:by('cust'),cats:by('cat'),brs:Object.entries(brs).map(([b,v])=>[brName(b),r2(v)]),stockVal,cover:cogsDay>0?Math.round(stockVal/cogsDay):null,ar:r2(ar.reduce((a,x)=>a+x.due,0)),arOver:r2(ar.filter(x=>x.b>0).reduce((a,x)=>a+x.due,0)),ap:r2(ap.reduce((a,x)=>a+x.due,0)),apOver:r2(ap.filter(x=>x.b>0).reduce((a,x)=>a+x.due,0)),arB:bucket(ar),apB:bucket(ap),catVal:Object.entries(cat).map(([k,v])=>[k,r2(v)]).sort((a,b)=>b[1]-a[1]),pay:Object.entries(pay).map(([k,v])=>[k,r2(v)])}}
function biCsv(kind){const d=biData(),r=kind==='products'?d.prods:kind==='customers'?d.custs:d.cats;dlCsv('insights-'+kind+'-'+biF+'-'+biT+'.csv',[['Name','Net sales','Profit','Margin %','Quantity']].concat(r.map(x=>[x.n,x.net,x.profit,x.margin,x.q])))}
function biPage(){const d=biData(),kpi=(l,v,s)=>`<div class="pn" style="padding:10px"><div class="mu" style="font-size:12px">${l}</div><div style="font-size:20px;font-weight:700">${v}</div>${s?`<div class="mu" style="font-size:12px">${s}</div>`:''}</div>`;
 const tabs=[['sales','Sales'],['stock','Stock'],['money','Receivables and payables']];let body='';
 const tbl=(r,kind)=>`<div class="tw pn"><table><tr><th>Name</th><th>Net sales</th><th>Profit</th><th>Margin</th><th>Quantity</th></tr>${r.slice(0,10).map(x=>`<tr><td>${esc(x.n)}</td><td class="ra">${money(x.net)}</td><td class="ra">${money(x.profit)}</td><td class="ra">${x.margin}%</td><td class="ra">${x.q}</td></tr>`).join('')||'<tr><td colspan="5" class="mu">No data in this period.</td></tr>'}</table></div><button class="b2 sm" onclick="biCsv('${kind}')">Download all as CSV</button>`;
 if(biTab==='sales'){const top=d.custs.slice(0,10),totNet=d.sm.net||1,share=top.slice(0,3).reduce((a,x)=>a+x.net,0)/totNet*100;
  body=`<h3>Sales ${d.trend.keys.length>1?'over time':''}</h3><div class="pn">${d.trend.keys.length>1?lineChart(d.trend.vals,d.trend.keys.map(k=>k.slice(5))):'<p class="mu">Not enough days in this range for a trend.</p>'}</div>
  <h3>Best products</h3>${hbar(d.prods.slice(0,10).map(x=>[x.n,x.net]),money)}${tbl(d.prods,'products')}
  <h3>By category</h3>${hbar(d.cats.slice(0,8).map(x=>[x.n||'(none)',x.net]),money)}
  <h3>Best customers</h3><p class="mu">The three biggest customers make ${d.sm.net?r2(share):0}% of sales in this period.</p>${tbl(d.custs,'customers')}
  ${d.brs.length>1?`<h3>By branch</h3>${hbar(d.brs,money)}`:''}${d.pay.length?`<h3>POS takings by payment method</h3>${hbar(d.pay,money)}`:''}`}
 if(biTab==='stock'){const dead=invIntel().dead||[];body=`<h3>Stock value by category</h3>${hbar(d.catVal.slice(0,10),money)}<h3>Dead stock (no sale in 90 days)</h3><p>${dead.length} products, value ${money(r2(dead.reduce((a,x)=>a+x.value,0)))}.</p><div class="tw pn"><table><tr><th>Product</th><th>On hand</th><th>Value</th></tr>${dead.slice(0,10).map(x=>`<tr><td>${esc(x.name)}</td><td>${x.on}</td><td class="ra">${money(x.value)}</td></tr>`).join('')||'<tr><td colspan="3" class="mu">None.</td></tr>'}</table></div>`}
 if(biTab==='money'){const L=['Not due','1-30 days late','31-60','61-90','Over 90'];body=`<h3>Customers owe us</h3>${hbar(L.map((l,i)=>[l,d.arB[i]]),money)}<h3>We owe suppliers</h3>${hbar(L.map((l,i)=>[l,d.apB[i]]),money)}`}
 return `<h2>Insights</h2>${ro()}<div class="tb"><label>From <input type="date" value="${biF}" onchange="biF=this.value;render()"></label><label>To <input type="date" value="${biT}" onchange="biT=this.value;render()"></label></div>
 <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:8px;margin-bottom:10px">${kpi('Net sales',money(d.sm.net),d.sm.docs+' orders')}${kpi('Gross margin',d.sm.net?r2(d.sm.profit/d.sm.net*100)+'%':'-',money(d.sm.profit))}${kpi('Average order',d.sm.docs?money(r2(d.sm.net/d.sm.docs)):'-')}${kpi('Stock value',money(d.stockVal),d.cover!==null?'about '+d.cover+' days of cover':'')}${kpi('Owed by customers',money(d.ar),money(d.arOver)+' overdue')}${kpi('Owed to suppliers',money(d.ap),money(d.apOver)+' overdue')}</div>
 <div class="tabs">${tabs.map(t=>`<button class="${biTab===t[0]?'on':''}" onclick="biTab='${t[0]}';render()">${t[1]}</button>`).join('')}</div>${body}`}

/* ============ saved views, keyboard shortcuts, command palette ============ */
const VIEWVARS={sales:['slF','slT','slSrc','slCust','slQ','slView','slRet'],ops:['opsTab','tkF','tkS'],stock:['invTab','prF','prT'],wms:['wmsTab','wtF','wtT'],mfg:['mfgTab'],qm:['qmTab'],hr:['hrTab'],crm:['crmTab'],bi:['biF','biT','biTab'],proj:['projTab','projSel']};
const gv=n=>(0,eval)(n),sv=(n,v)=>{(0,eval)(n+'='+JSON.stringify(v))};
const REL={'@today':()=>today(),'@mstart':()=>today().slice(0,8)+'01'};
const isDateVar=n=>/(F|T)$/.test(n)&&n!=='slSrc';
function viewCapture(pg){const o={};(VIEWVARS[pg]||[]).forEach(n=>{let v=gv(n);if(typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)){if(v===today())v='@today';else if(v===today().slice(0,8)+'01')v='@mstart'}o[n]=v});if(q)o.q=q;return o}
function viewApply(v){try{if(!can('v:'+v.page))return alert('You are not allowed to open that page.');Object.entries(v.state).forEach(([n,x])=>{if(n==='q'){q=x;return}if(!(VIEWVARS[v.page]||[]).includes(n))return;if(typeof x==='string'&&REL[x])x=REL[x]();sv(n,x)});page=v.page;render()}catch(e){alert('Could not open this view: '+e.message)}}
const myViews=pg=>S.saved.filter(v=>v.page===pg&&(v.owner===U.id||v.shared));
function viewSave(){const pg=page;if(!VIEWVARS[pg])return;const name=(prompt('Name this view')||'').trim();if(!name)return;
 if(S.saved.some(v=>v.page===pg&&v.owner===U.id&&lw(v.name)===lw(name))&&!confirm('Replace your view "'+name+'"?'))return;
 S.saved=S.saved.filter(v=>!(v.page===pg&&v.owner===U.id&&lw(v.name)===lw(name)));
 S.saved.push({id:nid('SV'),page:pg,name,owner:U.id,ownerName:U.name,shared:false,state:viewCapture(pg),u:now()});log('view saved',pg+': '+name);save();render()}
function viewPick(id){const v=S.saved.find(x=>x.id===id);if(v)viewApply(v)}
function viewDel(id){const v=S.saved.find(x=>x.id===id);if(!v||(v.owner!==U.id&&!can('ops.manage')))return;if(!confirm('Delete the view "'+v.name+'"?'))return;S.saved=S.saved.filter(x=>x.id!==id);save();render()}
function viewShare(id){const v=S.saved.find(x=>x.id===id);if(!v||(v.owner!==U.id&&!can('ops.manage')))return;v.shared=!v.shared;touch(v);save();render()}
function viewsBar(){const pg=page,L=myViews(pg);return `<div class="tb" id="viewsbar" style="font-size:13px"><span class="mu">Saved views:</span><select id="vsel" onchange="if(this.value)viewPick(this.value)"><option value="">${L.length?'Choose...':'None yet'}</option>${L.map(v=>`<option value="${v.id}">${esc(v.name)}${v.shared?' (shared)':''}${v.owner!==U.id?' - '+esc(v.ownerName):''}</option>`).join('')}</select><button class="b2 sm" onclick="viewSave()">Save this view</button>${L.length?`<button class="b2 sm" onclick="viewShare(document.getElementById('vsel').value)">Share or unshare</button><button class="b2 sm" onclick="viewDel(document.getElementById('vsel').value)">Delete</button>`:''}</div>`}
{const _r=render;render=function(){_r.apply(this,arguments);try{if(U&&VIEWVARS[page]){const m=document.querySelector('main'),h=m&&m.querySelector('h2');if(h&&!m.querySelector('#viewsbar'))h.insertAdjacentHTML('afterend',viewsBar())}}catch(e){}}}
/* shortcuts */
const GOTO={d:'dash',o:'ops',p:'pos',s:'sales',u:'po',i:'stock',w:'wms',m:'mfg',c:'crm',h:'hr',j:'proj',b:'bi',q:'qm',t:'dos'};
let gPending=0;
function shortcutHelp(){modal(`<h3>Keyboard shortcuts</h3><div class="tw"><table><tr><td><b>Ctrl+K</b> or <b>Cmd+K</b></td><td>Open the command palette: type a page or a saved view, press Enter</td></tr><tr><td><b>/</b></td><td>Search products (or the POS scan box)</td></tr><tr><td><b>g</b> then a letter</td><td>Go to: <b>d</b> dashboard, <b>o</b> operations, <b>p</b> POS, <b>s</b> sales, <b>u</b> purchases, <b>i</b> inventory, <b>t</b> deliveries, <b>w</b> warehouse tasks, <b>m</b> manufacturing, <b>q</b> quality, <b>c</b> CRM, <b>h</b> HR, <b>j</b> projects, <b>b</b> insights</td></tr><tr><td><b>?</b></td><td>Show this list</td></tr><tr><td><b>Esc</b></td><td>Close a window</td></tr></table></div><div class="ac"><button onclick="closeM()">Close</button></div>`)}
function palette(){if(!U)return;const items=[];NAV.forEach(n=>{if(can('v:'+n[0]))items.push({l:'Go to '+n[1],f:()=>{page=n[0];render()}})});
 S.saved.filter(v=>can('v:'+v.page)&&(v.owner===U.id||v.shared)).forEach(v=>items.push({l:'View: '+v.name+' ('+v.page+')',f:()=>viewApply(v)}));items.push({l:'Show keyboard shortcuts',f:shortcutHelp});
 let cur_=items;window._pal=()=>{const t=lw($('#pal_q').value);cur_=items.filter(i=>lw(i.l).includes(t)).slice(0,12);$('#pal_l').innerHTML=cur_.map((i,k)=>`<div class="pn" style="padding:6px 10px;margin:3px 0;cursor:pointer" onclick="_palGo(${k})">${esc(i.l)}</div>`).join('')||'<span class="mu">Nothing matches.</span>'};
 window._palGo=k=>{const i=cur_[k];if(!i)return;closeM();i.f()};
 modal(`<h3>Command palette</h3><input id="pal_q" autocomplete="off" placeholder="Type a page or a saved view" oninput="_pal()" onkeydown="if(event.key==='Enter')_palGo(0)"><div id="pal_l"></div>`);_pal();setTimeout(()=>{const e=$('#pal_q');if(e)e.focus()},30)}
addEventListener('keydown',e=>{if(!U)return;const t=e.target,typing=t&&/INPUT|TEXTAREA|SELECT/.test(t.tagName)||(t&&t.isContentEditable);
 if((e.ctrlKey||e.metaKey)&&e.key.toLowerCase()==='k'){e.preventDefault();palette();return}
 if(e.key==='Escape'&&document.querySelector('#modal .mb, #modal .md')){try{closeM()}catch(x){}return}
 if(typing||e.ctrlKey||e.metaKey||e.altKey)return;
 if(gPending&&now()-gPending<1500){const p=GOTO[e.key.toLowerCase()];gPending=0;if(p&&can('v:'+p)){e.preventDefault();page=p;render()}return}
 if(e.key==='g'){gPending=now();return}
 if(e.key==='?'){e.preventDefault();shortcutHelp();return}
 if(e.key==='/'){const s=document.querySelector('#q')||document.querySelector('.gs input');if(s){e.preventDefault();s.focus()}}});

/* ============ more roles and restrictions (like Odoo's access groups) ============ */
/* Each user has ONE role. A role lists exactly what it may open and do; anything not listed is hidden and refused.
   The database enforces the same limits (supabase_roles.sql), so hiding a button is never the only protection. */
Object.assign(ROLES,{
 cashier:{label:'Cashier (POS only)',p:['v:pos','pos.sell','pos.session']},
 supervisor:{label:'POS Supervisor',p:['v:pos','v:sales','v:ret','pos.sell','pos.disc','pos.session','pos.oversell','return.make','return.approve','loyalty.adjust']},
 inventory:{label:'Inventory Manager',p:['v:dash','stock.approve','v:stock','v:prods','v:po','v:dos','v:ret','v:wms','v:cost','wms.work','po.receive','stock.move','xfer','stock.adjust','putaway.edit','do.pick','do.load','do.deliver','prod.edit','return.vendor','v:ops']},
 purchasing_mgr:{label:'Purchasing Manager',p:['v:dash','v:po','v:stock','v:prods','v:partners','v:ret','v:bi','v:proj','v:cost','v:ops','po.create','po.approve','bill.create','bill.override','landed.cost','vendor.price','prod.edit','partner.edit','return.vendor']},
 sales_mgr:{label:'Sales Manager',p:['v:dash','v:web','v:pos','v:sales','v:quotes','v:dos','v:ret','v:prods','v:partners','v:crm','v:bi','v:proj','v:ops','scope.all','pos.sell','pos.disc','pos.disc.high','pos.session','do.create','partner.edit','return.make','return.approve','loyalty.adjust','crm.edit']},
 production:{label:'Production & Quality',p:['v:mfg','v:qm','v:stock','v:prods','v:wms','v:cost','v:ops','mfg.manage','qm.manage','wms.work']},
 hr:{label:'HR Officer',p:['v:hr','hr.manage']},
 driver:{label:'Delivery Driver',p:['v:dos','do.deliver']},
 projects:{label:'Project User',p:['v:proj','proj.manage','v:ops']},
 auditor:{label:'Auditor (read-only)',p:['v:dash','v:ops','v:pos','v:sales','v:po','v:stock','v:dos','v:ret','v:prods','v:partners','v:acct','v:quotes','v:bi','v:crm','v:proj','v:mfg','v:qm','v:wms','v:cost','scope.all','audit','company.view']}});
['manager','purchasing','accounts'].forEach(k=>ROLES[k].p.push('v:cost'));
/* Roles that exist for one job open on their own screen instead of the Dashboard */
const homePage=()=>{const f=NAV.find(n=>can('v:'+n[0]));return f?f[0]:'pos'};
/* Short, plain description of each role for the user form */
const ROLE_NOTE={admin:'Everything, including users, settings and companies.',manager:'Runs a branch: all daily work, approvals and reports.',purchasing:'Creates purchase orders and bills; manages suppliers and product prices.',warehouse:'Receives goods, moves stock, picks and delivers.',sales:'Sells at the POS, makes quotations and delivery orders, serves customers.',accounts:'Books, payments, reports, period closing.',
 cashier:'Only the Point of Sale: sell, open and close the till. No reports, no products list, no discounts, no refunds.',supervisor:'POS plus approvals: discounts, refunds, selling below stock, loyalty. Sees sales reports.',inventory:'Stock, counts, adjustments, transfers, putaway, receiving, delivery picking. Sees product costs.',purchasing_mgr:'Purchasing plus approving purchase orders and overriding bills.',sales_mgr:'Sales, POS, CRM and quotations plus high discounts and refund approval, across branches.',production:'Manufacturing, quality checks and warehouse tasks only.',hr:'Employees, attendance, leave and payroll only.',driver:'Deliveries only: open deliveries and mark them delivered.',projects:'Projects and their tasks only.',auditor:'Can open most screens and reports but cannot change anything.'};
/* ============ device history window ============ */
/* For very busy businesses the device keeps only recent months in full. Older records stay safe in Supabase; on the device they are
   replaced by summaries that keep every balance exact: stock per product/place/lot, and account balances per month. Summary rows are
   marked arc:true, are never sent to Supabase, and can be removed again by "Reload full history". Whole months only, and only when
   everything on this device is already saved to Supabase. Off by default (keep everything). */
const HWIN=new Set(['moves','journals','sales','points','audit']);
const keepDays=()=>Math.max(0,+S.settings.keepDays||0);
const arcCut=()=>{const k=keepDays();return !k?'':k>=31?addDays(today(),-k).slice(0,7)+'-01':addDays(today(),-k)};   // 31+ days: whole months. 1 to 30: exact day, for very busy shops   // records dated before this day are summarised
const arcMEnd=ym=>{const [y,m]=ym.split('-').map(Number);return new Date(Date.UTC(y,m,0)).toISOString().slice(0,10)};
const arcDate=r=>r.date||(r.t?new Date(r.t).toISOString().slice(0,10):'9999');
const bankIds=()=>new Set(S.accounts.filter(a=>a.bank).map(a=>a.id));
const jOld=(j,cut,bk)=>j.date<cut&&!j.arc&&!j.lines.some(l=>l.fa||bk.has(l.acc));
function arcPlan(cutArg){const cut=cutArg||arcCut();if(!cut)return null;const bk=bankIds(),P={cut};
 const dueI=new Set(S.invoices.filter(i=>i.date<cut&&invDue(i)<=0.005).map(i=>i.id)),dueB=new Set(S.bills.filter(b=>b.date<cut&&billDue(b)<=0.005).map(b=>b.id));
 P.audit=S.audit.filter(a=>arcDate(a)<cut).length;P.moves=S.moves.filter(m=>m.date<cut&&!m.arc).length;P.journals=S.journals.filter(j=>jOld(j,cut,bk)).length;
 P.sales=S.sales.filter(x=>x.date<cut).length;P.points=S.points.filter(x=>arcDate(x)<cut&&!x.arc).length;
 P.invoices=dueI.size;P.bills=dueB.size;P.payments=S.payments.filter(p=>p.date<cut&&((p.kind==='inv'&&dueI.has(p.doc))||(p.kind==='bill'&&dueB.has(p.doc)))).length;
 P.po=S.po.filter(o=>o.date<cut&&['received','closed','cancelled'].includes(o.status)&&(o.lines||[]).every(l=>(l.billed||0)>=(l.rec||0))&&S.bills.filter(b=>b.poId===o.id).every(b=>dueB.has(b.id))).length;
 P.dos=S.dos.filter(d=>d.date<cut&&d.status==='delivered'&&(!d.invoiceId||dueI.has(d.invoiceId))).length;
 P.total=P.audit+P.moves+P.journals+P.sales+P.points+P.invoices+P.bills+P.payments+P.po+P.dos;return P}
function arcReady(){if(!CLOUD||!U)return 'Sign in to the cloud first. The history window only works when Supabase holds a copy of everything.';if(!navigator.onLine)return 'You are offline.';
 if(pushing||pulling)return 'Syncing right now. Try again in a minute.';if(dirtyRows().length)return 'Some changes on this device are not saved to Supabase yet. Wait for "Synced" and try again.';if(Object.keys(REJ).length)return 'Some changes were refused by the server. Fix those first.';return ''}
/* The work itself. opts.force skips the cloud checks (used by tests); it never runs on its own without keepDays set. */
function arcRun(opts){opts=opts||{};const cut=opts.cut||arcCut();if(!cut)throw new Error('Set how many days to keep on the device first.');
 if(!opts.force){const why=arcReady();if(why)throw new Error(why)}
 const P=arcPlan(cut),R={cut,plan:P},bk=bankIds(),cutT=Date.parse(cut+'T00:00:00Z'),dayBefore=addDays(cut,-1);
 // audit
 S.audit=S.audit.filter(a=>arcDate(a)>=cut);
 // stock moves -> one summary move per branch/product/place/lot. The newest receipt of each product is kept for price history.
 {const keepR={};for(const m of S.moves)if(m.type==='receipt'&&!m.arc){const k=m.branchId+'|'+m.p,c=keepR[k];if(!c||m.t>c.t)keepR[k]=m}
  const g=new Map(),keep=[];
  for(const m of S.moves){if(m.arc||m.date<cut){if(!m.arc&&keepR[m.branchId+'|'+m.p]===m){keep.push(m);continue}
    const k=m.branchId+'|'+m.p+'|'+m.loc+'|'+(m.lot||''),a=g.get(k)||{b:m.branchId,p:m.p,loc:m.loc,lot:m.lot||'',q:0,cv:0,cq:0};a.q+=m.q;if(m.q>0){a.cv+=m.q*(m.cost||0);a.cq+=m.q}g.set(k,a)}else keep.push(m)}
  const arc=[];for(const [k,a] of g){const q=r3(a.q);if(q===0)continue;arc.push({id:'ARCM|'+k,t:cutT-1,date:dayBefore,branchId:a.b,p:a.p,loc:a.loc,q,type:'archive',ref:'Summary of history before '+cut,cost:a.cq?r2(a.cv/a.cq):0,lot:a.lot,by:'',arc:true})}
  S.moves=arc.concat(keep)}
 // journals -> one summary entry per branch and month (and for closing entries separately)
 {const g=new Map(),keep=[];
  for(const j of S.journals){if(j.arc||jOld(j,cut,bk)){const k=j.branchId+'|'+j.date.slice(0,7)+'|'+(j.closing?'c':'n'),a=g.get(k)||{b:j.branchId,ym:j.date.slice(0,7),c:!!j.closing,L:new Map(),n:0,fa:0};
    for(const l of j.lines){const x=a.L.get(l.acc)||{acc:l.acc,dr:0,cr:0};x.dr+=l.dr||0;x.cr+=l.cr||0;a.L.set(l.acc,x)}a.n+=j.arc?(j.count||1):1;g.set(k,a)}else keep.push(j)}
  const arc=[];for(const [k,a] of g){const d=arcMEnd(a.ym);arc.push({id:'ARCJ|'+k,no:'ARCHIVE '+a.ym,ref:'ARCHIVE',memo:'Summary of '+a.n+' entries',date:d,branchId:a.b,t:Date.parse(d+'T12:00:00Z'),closing:a.c||undefined,lines:[...a.L.values()].map(x=>({acc:x.acc,dr:r2(x.dr),cr:r2(x.cr)})),count:a.n,arc:true})}
  S.journals=arc.concat(keep)}
 // sales and loyalty points
 S.sales=S.sales.filter(x=>x.date>=cut);
 {const g=new Map(),keep=[];for(const x of S.points){if(x.arc||arcDate(x)<cut){const k=x.branchId+'|'+x.cust,a=g.get(k)||{b:x.branchId,c:x.cust,pts:0};a.pts+=x.pts||0;g.set(k,a)}else keep.push(x)}
  S.points=[...g.values()].filter(a=>a.pts!==0).map(a=>({id:'ARCP|'+a.b+'|'+a.c,t:cutT-1,branchId:a.b,cust:a.c,pts:a.pts,type:'archive',ref:'Summary before '+cut,arc:true})).concat(keep)}
 // settled documents: paid invoices and bills with their payments, fully received and billed orders, delivered orders
 {const dueI=new Set(S.invoices.filter(i=>i.date<cut&&invDue(i)<=0.005).map(i=>i.id)),dueB=new Set(S.bills.filter(b=>b.date<cut&&billDue(b)<=0.005).map(b=>b.id));
  const oldPo=new Set(S.po.filter(o=>o.date<cut&&['received','closed','cancelled'].includes(o.status)&&(o.lines||[]).every(l=>(l.billed||0)>=(l.rec||0))&&S.bills.filter(b=>b.poId===o.id).every(b=>dueB.has(b.id))).map(o=>o.id));
  const oldDo=new Set(S.dos.filter(d=>d.date<cut&&d.status==='delivered'&&(!d.invoiceId||dueI.has(d.invoiceId))).map(d=>d.id));
  S.payments=S.payments.filter(p=>!(p.date<cut&&((p.kind==='inv'&&dueI.has(p.doc))||(p.kind==='bill'&&dueB.has(p.doc)))));
  S.invoices=S.invoices.filter(i=>!dueI.has(i.id));S.bills=S.bills.filter(b=>!dueB.has(b.id));S.po=S.po.filter(o=>!oldPo.has(o.id));S.dos=S.dos.filter(d=>!oldDo.has(d.id))}
 bustSums();S.histCut=cut;log('history window',JSON.stringify(P));save();return R}
/* Bring the full history back (needs the cloud). Removes the summary rows, empties the trimmed lists and pulls everything again. */
async function arcRestore(){if(!CLOUD||!U)throw new Error('Sign in to the cloud first.');
 const why=arcReady();if(why)throw new Error(why);
 for(const c of ['moves','journals','sales','points','audit','invoices','bills','po','dos','payments']){S[c]=[];SNAP[c]={}}S.histCut='';S.settings.keepDays=0;CS.since='1970-01-01T00:00:00Z';S.cloudOf='';save();await pullNow(true);return true}
/* reports that start before the window warn the reader */
const histNote=from=>{const c=S.histCut;return c&&(!from||from<c)?`<p class="mu" style="background:#fff7ed;padding:8px;border-radius:6px">History before ${c} is kept as monthly summaries on this device. Whole-month reports are exact; a range that starts part-way through an earlier month, and lists of old documents, are not complete here. Use "Reload full history" in Settings or a head-office computer for those.</p>`:''};
window._arcSave=()=>{const v=Math.max(0,Math.round(+$('#kd_v').value||0));if(v&&v<31&&!confirm('Under 31 days is for very busy shops. Returns and reprints of older sales will need the internet, because they are read from the database. Continue?'))return;S.settings.keepDays=v;save();render()};
window._arcPlan=()=>{const p=arcPlan();if(!p)return alert('Set a number of days first.');alert('Would be summarised now (before '+p.cut+'):\n\nStock moves: '+p.moves+'\nAccount entries: '+p.journals+'\nPOS sales: '+p.sales+'\nPoints rows: '+p.points+'\nAudit rows: '+p.audit+'\nPaid invoices: '+p.invoices+', paid bills: '+p.bills+', payments: '+p.payments+'\nSettled purchase orders: '+p.po+', delivered orders: '+p.dos+'\n\nAll of it stays in Supabase. Balances stay exact.')};
window._arcRun=()=>{if(!can('settings.edit'))return alert('Only an administrator can do this.');const why=arcReady();if(why)return alert(why);const p=arcPlan();if(!p||!p.total)return alert('Nothing older than the window yet.');
 if(!confirm('Download a backup first, then shrink this device?\n\nOld records stay in Supabase. This device keeps monthly summaries so stock and account balances stay exact.\n\nContinue?'))return;
 try{dl('aso-tech-backup-before-trim-'+today()+'.json',JSON.stringify(S));const r=arcRun();alert('Done. Summarised '+r.plan.total+' records older than '+r.cut+'.');render()}catch(e){alert(e.message)}};
window._arcRestore=async()=>{if(!confirm('Remove the summaries and download the full history again from Supabase? This can take a while on a big business.'))return;try{await arcRestore();alert('Full history reloaded.');render()}catch(e){alert(e.message)}};
const arcPanel=()=>{const k=keepDays(),p=k?arcPlan():null;return `<div class="pn"><h3>Device history window</h3><p class="mu">For very busy businesses. The device keeps only recent months in full; older records stay safe in Supabase and are replaced here by monthly summaries, so stock and account balances stay exact. Leave empty to keep everything on the device.</p>
 <div class="tb"><label>Keep full records for (days; 31 or more is safest, 1 to 30 only for very busy shops)<input id="kd_v" type="number" min="0" value="${k||''}" style="max-width:120px"></label><button onclick="_arcSave()">Save</button>${k?'<button class="b2" onclick="_arcPlan()">Preview</button><button class="b2" onclick="_arcRun()">Shrink now</button>':''}${S.histCut?'<button class="b2" onclick="_arcRestore()">Reload full history</button>':''}</div>
 ${S.histCut?`<p class="mu">Summarised up to ${S.histCut}.</p>`:''}${p&&p.total?`<p class="mu">${p.total} records are older than the window and can be summarised now.</p>`:''}</div>`};

/* ============ price rules: pricelists, quantity breaks, promotions ============ */
/* One rule per row. A rule can be for everyone (a promotion or a quantity break) or for one customer (their own pricelist),
   for all products, one category or one product, with a date range and a minimum quantity. The best (lowest) matching price wins.
   Pack prices are fixed prices and are not changed by rules. */
if(!COLL.includes('prules'))COLL.push('prules');
const ruleLive=(r,d)=>r.on!==false&&(!r.from||r.from<=d)&&(!r.to||r.to>=d);
function ruleHit(r,p,units,cu,d){if(!ruleLive(r,d)||units<(+r.minQ||0))return false;if(r.cust&&r.cust!==cu)return false;
 return r.scope==='prod'?r.key===p.id:r.scope==='cat'?(r.key||'')===(p.category||''):true}
function ruleUnit(r,base){const v=+r.val||0;return Math.max(0,r.kind==='fixed'?v:r2(base*(1-v/100)))}
/* price of one unit for this product, quantity (in units) and customer, with the rule that gave it */
function plPrice(p,units,cu,d){d=d||today();let best=p.price,hit=null;
 if(!(S.prules&&S.prules.length))return{price:best,rule:null};
 for(const r of S.prules){if(!ruleHit(r,p,units,cu||'',d))continue;const u=ruleUnit(r,p.price);if(u<best){best=u;hit=r}}
 return{price:best,rule:hit}}
const ruleTxt=r=>(r.scope==='prod'?(getById('products',r.key)||{}).name||'(deleted product)':r.scope==='cat'?'Category '+(r.key||'(none)'):'All products')+(r.minQ>1?' · from '+r.minQ+' units':'')+' · '+(r.kind==='fixed'?money(r.val)+' each':r.val+'% off')+(r.cust?' · '+pn(r.cust):'')+(r.from||r.to?' · '+(r.from||'…')+' to '+(r.to||'…'):'');
function ruleForm(id){if(!need('prod.edit'))return;const r=getById('prules',id)||{name:'',scope:'all',key:'',minQ:1,kind:'pct',val:0,cust:'',from:'',to:'',on:true};
 const cats=[...new Set(S.products.map(p=>p.category||'').filter(Boolean))].sort();
 openForm(id?'Edit price rule':'New price rule',[{k:'name',label:'Name (e.g. Ramadan promo, Wholesale)',val:r.name},
  {k:'scope',label:'Applies to',type:'select',opts:[['all','All products'],['cat','One category'],['prod','One product']],val:r.scope},
  {k:'cat',label:'Category (if one category)',type:'select',opts:[['','—']].concat(cats.map(c=>[c,c])),val:r.scope==='cat'?r.key:''},
  {k:'prod',label:'Product (if one product)',type:'select',opts:[['','—']].concat(prodOpts()),val:r.scope==='prod'?r.key:''},
  {k:'cust',label:'Customer (empty = everyone)',type:'select',opts:[['','Everyone']].concat(S.partners.filter(x=>x.type!=='vendor'&&x.id!=='P_walkin').map(x=>[x.id,x.name])),val:r.cust},
  {k:'kind',label:'Type',type:'select',opts:[['pct','Percent off the normal price'],['fixed','Fixed price per unit']],val:r.kind},
  {k:'val',label:'Percent or price',type:'number',val:r.val},{k:'minQ',label:'Minimum quantity (units)',type:'number',val:r.minQ},
  {k:'from',label:'From date (optional)',type:'date',val:r.from},{k:'to',label:'To date (optional)',type:'date',val:r.to},
  {k:'on',label:'Active',type:'select',opts:[['1','Yes'],['0','No']],val:r.on===false?'0':'1'}],o=>{
  if(!o.name)throw new Error('Give the rule a name.');if(!(o.val>=0))throw new Error('Enter a percent or a price.');if(o.kind==='pct'&&o.val>100)throw new Error('A percent cannot be over 100.');
  if(o.scope==='cat'&&!o.cat)throw new Error('Pick the category.');if(o.scope==='prod'&&!o.prod)throw new Error('Pick the product.');if(o.from&&o.to&&o.to<o.from)throw new Error('The end date is before the start date.');
  const d={name:o.name,scope:o.scope,key:o.scope==='cat'?o.cat:o.scope==='prod'?o.prod:'',cust:o.cust,kind:o.kind,val:o.val,minQ:Math.max(1,o.minQ||1),from:o.from,to:o.to,on:o.on!=='0',u:now()};
  if(id)Object.assign(r,d);else S.prules.push(Object.assign({id:nid('PR'),branchId:'',t:now()},d));log('price rule',o.name)})}
window._ruleDel=id=>{if(!need('prod.edit')||!confirm('Delete this price rule?'))return;const r=getById('prules',id);if(r){r.del=true;r.on=false;r.u=now();log('price rule deleted',id);save();render()}};
window._ruleTog=id=>{const r=getById('prules',id);if(r&&need('prod.edit')){r.on=r.on===false;r.u=now();save();render()}};
const rulesPanel=()=>`<div class="pn"><h3>Price rules (pricelists, quantity breaks, promotions)</h3><p class="mu">The point of sale and quotations use the lowest matching price. A rule can be for everyone or for one customer, for all products, a category or one product, with dates and a minimum quantity. Pack prices stay as set on the product.</p>
 <div class="tb"><button onclick="ruleForm()">+ Price rule</button></div><div class="tw"><table><tr><th>Name</th><th>Rule</th><th>Status</th><th></th></tr>${S.prules.filter(r=>!r.del).map(r=>`<tr><td>${esc(r.name)}</td><td>${esc(ruleTxt(r))}</td><td>${ruleLive(r,today())?'<span class="tag">live</span>':r.on===false?'<span class="tag partial">off</span>':'<span class="tag partial">not in dates</span>'}</td><td class="ra"><button class="b2 sm" onclick="_ruleTog('${r.id}')">${r.on===false?'Turn on':'Turn off'}</button> <button class="b2 sm" onclick="ruleForm('${r.id}')">Edit</button> <button class="b2 sm" onclick="_ruleDel('${r.id}')">×</button></td></tr>`).join('')||'<tr><td colspan="4" class="mu">No price rules yet.</td></tr>'}</table></div></div>`;

