/* ============ phase 10: inventory reports (aging, turnover, fill rate, stockout rate, saved reports) ============ */
if(!COLL.includes('sreps'))COLL.push('sreps');
const csvText=rows=>'\ufeff'+rows.map(r=>r.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(',')).join('\r\n');
window.repCsv=(name,head,rows)=>dl(name+'-'+today()+'.csv',csvText([head].concat(rows)),'text/csv');
let repTab='age',repDays=90,_repLast=null;
const AGE_B=[[30,'0-30'],[60,'31-60'],[90,'61-90'],[180,'91-180'],[365,'181-365'],[1e9,'Over 365']];
/* quantity on hand per product, own stock only (consignment left out) */
function repOwn(){const cons=consLoc(),by={};for(const m of S.moves){if(!inSc(m.branchId,scope())||cons.has(m.loc))continue;by[m.p]=r3((by[m.p]||0)+m.q)}return by}
/* aging: remaining stock is the newest purchases (FIFO); age counted from each layer's date */
function agingData(){const own=repOwn(),ml={};for(const m of S.moves)if(inSc(m.branchId,scope()))(ml[m.p]=ml[m.p]||[]).push(m);
 const rows=[],tot=Array(AGE_B.length+1).fill(0);
 for(const p of S.products){if(pHidden(p))continue;const q=own[p.id]||0;if(q<=0)continue;const lay=valLayers(p.id,q,ml[p.id]||[]),b=Array(AGE_B.length+1).fill(0);
  for(const l of lay){const i=l.est||!l.date?AGE_B.length:AGE_B.findIndex(x=>dayDiff(l.date,today())<=x[0]);b[i]=r2(b[i]+l.q*l.cost)}
  b.forEach((v,i)=>tot[i]=r2(tot[i]+v));rows.push({p,q,b,v:r2(b.reduce((a,x)=>a+x,0)),old:r2(b[3]+b[4]+b[5])})}
 return{rows:rows.sort((a,b)=>b.old-a.old||b.v-a.v),tot}}
/* sales and stock history for turnover and stockouts, one pass */
function repAgg(days){const from=addDays(today(),-days),sold={},net={},lastSale={},lastRec={},ml={},cons=consLoc();
 for(const m of S.moves){if(!inSc(m.branchId,scope())||cons.has(m.loc))continue;const d=m.date||'';(ml[m.p]=ml[m.p]||[]).push(m);
  if((m.type==='sale'||m.type==='delivery')&&m.q<0){if(d>=from)sold[m.p]=r3((sold[m.p]||0)-m.q);if(d>(lastSale[m.p]||''))lastSale[m.p]=d}
  if(m.type==='return'&&m.q>0&&d>=from)sold[m.p]=r3((sold[m.p]||0)-m.q);
  if(m.type==='receipt'&&d>(lastRec[m.p]||''))lastRec[m.p]=d;
  if(d>=from)net[m.p]=r3((net[m.p]||0)+m.q)}
 return{from,sold,net,lastSale,lastRec,ml}}
function turnData(days){const A=repAgg(days),own=repOwn(),rows=[];
 for(const p of S.products){if(pHidden(p))continue;const close=own[p.id]||0,s=A.sold[p.id]||0;if(close<=0&&s<=0)continue;const open=r3(close-(A.net[p.id]||0)),avg=Math.max(0,(open+close)/2);
  const turns=avg>0&&s>0?s/avg*(365/days):null,cover=s>0?Math.round(close/(s/days)):null;
  rows.push({p,open,close,sold:s,avg:r3(avg),turns,dio:turns?Math.round(365/turns):null,cover,cost:r2(s*(p.cost||0)),val:r2(Math.max(0,close)*(p.cost||0))})}
 const cogs=rows.reduce((a,r)=>a+r.cost,0),inv=rows.reduce((a,r)=>a+r.val,0);
 return{rows:rows.sort((a,b)=>(b.val)-(a.val)),cogs:r2(cogs),inv:r2(inv),turns:inv>0?cogs/inv*(365/days):null}}
/* stockout: for products that sold in the period, the share of days they were at zero or below */
function stockoutData(days){const A=repAgg(days),from=A.from,rows=[];
 for(const p of S.products){if(pHidden(p)||!(A.sold[p.id]>0))continue;const ms=(A.ml[p.id]||[]).slice().sort((a,b)=>(a.date||'').localeCompare(b.date||'')||a.t-b.t);
  let q=ms.reduce((a,m)=>a+m.q,0)-ms.filter(m=>(m.date||'')>=from).reduce((a,m)=>a+m.q,0);
  const first=ms.length?ms[0].date||from:from;let day=from,oos=0;const byDay={};ms.filter(m=>(m.date||'')>=from).forEach(m=>(byDay[m.date]=byDay[m.date]||[]).push(m));
  for(let i=0;i<days;i++){const d=addDays(from,i);(byDay[d]||[]).forEach(m=>q=r3(q+m.q));if(q<=0&&d>=first)oos++}
  rows.push({p,oos,rate:oos/days,now:q})}
 const n=rows.length,days_=rows.reduce((a,r)=>a+r.oos,0);return{rows:rows.filter(r=>r.oos>0).sort((a,b)=>b.oos-a.oos),n,rate:n?days_/(n*days):0,nowOut:rows.filter(r=>r.now<=0).length}}
/* fill rate: units actually picked for delivery orders delivered in the period, against units ordered */
function fillData(days){const from=addDays(today(),-days),rows=[];let ord=0,fil=0,full=0,lines=0;
 for(const d of S.dos){if(!inS(d)||d.status!=='delivered'||(d.date||'')<from)continue;const pk={};(d.picks||[]).forEach(x=>pk[x.p]=r3((pk[x.p]||0)+x.q));
  for(const l of d.lines||[]){const o=+l.q||0,f=d.picks&&d.picks.length?Math.min(o,pk[l.p]||0):o;ord+=o;fil+=f;lines++;if(f>=o)full++;if(f<o)rows.push({d,p:l.p,o,f})}}
 return{ord:r3(ord),fil:r3(fil),rate:ord>0?fil/ord:null,lineRate:lines?full/lines:null,lines,short:rows}}
const rpct=x=>x===null||x===undefined?'n/a':(Math.round(x*1000)/10)+'%';
function repPage(){if(!can('v:stock'))return '<p class="mu">No permission.</p>';const cv=can('v:cost');
 const tabs=[['age','Stock aging'],['turn','Turnover'],['svc','Fill rate and stockouts'],['mine','My reports']];
 const bar=`<div class="tb">${tabs.map(t=>`<button class="${repTab===t[0]?'':'b2'}" onclick="repTab='${t[0]}';render()">${t[1]}${t[0]==='mine'&&repDue().length?' ('+repDue().length+' due)':''}</button>`).join('')}${repTab==='turn'||repTab==='svc'?`<select onchange="repDays=+this.value;render()">${[30,90,180,365].map(d=>`<option value="${d}" ${repDays===d?'selected':''}>Last ${d} days</option>`).join('')}</select>`:''}</div>`;
 let body='';
 if(!cv&&repTab!=='svc'&&repTab!=='mine')body='<p class="mu">These reports show stock values, which your role cannot see.</p>';
 else if(repTab==='age'){const D=agingData(),H=['Product','Qty'].concat(AGE_B.map(x=>x[1]+' days')).concat(['Unknown age','Total']);_repLast={n:'stock-aging',h:H,r:D.rows.map(r=>[r.p.name,r.q].concat(r.b).concat([r.v]))};
  body=`<p class="mu">Value at cost, grouped by how long the stock has been here. The newest purchases are assumed to be what is left (FIFO). Stock with no purchase record is shown as unknown age.</p><div class="cards">${AGE_B.map((x,i)=>`<div class="card"><small>${x[1]} days</small><b>${money(D.tot[i])}</b></div>`).join('')}</div><div class="tb"><button class="b2" onclick="repCsv(_repLast.n,_repLast.h,_repLast.r)">Download CSV</button></div><div class="tw pn"><table><tr>${H.map((h,i)=>`<th class="${i?'ra':''}">${h}</th>`).join('')}</tr>${D.rows.slice(0,300).map(r=>`<tr><td>${esc(r.p.name)}</td><td class="ra">${r.q}</td>${r.b.map(v=>`<td class="ra">${v?money(v):''}</td>`).join('')}<td class="ra"><b>${money(r.v)}</b></td></tr>`).join('')||'<tr><td colspan="10" class="mu">No stock.</td></tr>'}</table></div>`}
 else if(repTab==='turn'){const D=turnData(repDays),H=['Product','Opening qty','Closing qty','Sold','Turns per year','Days of stock','Cost of goods sold','Stock value'];_repLast={n:'turnover',h:H,r:D.rows.map(r=>[r.p.name,r.open,r.close,r.sold,r.turns===null?'':r2(r.turns),r.dio===null?'':r.dio,r.cost,r.val])};
  body=`<p class="mu">Turns per year = units sold ÷ average stock, scaled to a year. Days of stock = 365 ÷ turns. Stock with no sales in the period has no turnover figure.</p><div class="cards"><div class="card"><small>Cost of goods sold</small><b>${money(D.cogs)}</b></div><div class="card"><small>Stock value now</small><b>${money(D.inv)}</b></div><div class="card"><small>Overall turns per year</small><b>${D.turns===null?'n/a':r2(D.turns)}</b></div></div><div class="tb"><button class="b2" onclick="repCsv(_repLast.n,_repLast.h,_repLast.r)">Download CSV</button></div><div class="tw pn"><table><tr>${H.map((h,i)=>`<th class="${i?'ra':''}">${h}</th>`).join('')}</tr>${D.rows.slice(0,300).map(r=>`<tr><td>${esc(r.p.name)}</td><td class="ra">${r.open}</td><td class="ra">${r.close}</td><td class="ra">${r.sold}</td><td class="ra">${r.turns===null?'':r2(r.turns)}</td><td class="ra">${r.dio===null?'':r.dio}</td><td class="ra">${money(r.cost)}</td><td class="ra">${money(r.val)}</td></tr>`).join('')}</table></div>`}
 else if(repTab==='svc'){const F=fillData(repDays),O=stockoutData(repDays),H=['Product','Days at zero','Share of period','Out now'];_repLast={n:'stockouts',h:H,r:O.rows.map(r=>[r.p.name,r.oos,rpct(r.rate),r.now<=0?'yes':''])};
  body=`<p class="mu">Fill rate: units delivered against units ordered on delivery orders delivered in the period. Stockout rate: for products that sold in the period, the share of days they had nothing on the shelf.</p><div class="cards"><div class="card"><small>Fill rate (units)</small><b>${rpct(F.rate)}</b></div><div class="card"><small>Orders lines filled in full</small><b>${rpct(F.lineRate)}</b></div><div class="card"><small>Stockout rate</small><b>${rpct(O.rate)}</b></div><div class="card"><small>Selling products out now</small><b>${O.nowOut}</b></div></div>
  ${F.short.length?`<h3>Short deliveries</h3><div class="tw pn"><table><tr><th>Order</th><th>Product</th><th class="ra">Ordered</th><th class="ra">Delivered</th></tr>${F.short.slice(0,100).map(s=>`<tr><td>${esc(s.d.no)}</td><td>${esc(prod(s.p).name)}</td><td class="ra">${s.o}</td><td class="ra">${s.f}</td></tr>`).join('')}</table></div>`:''}
  <h3>Products that ran out</h3><div class="tb"><button class="b2" onclick="repCsv(_repLast.n,_repLast.h,_repLast.r)">Download CSV</button></div><div class="tw pn"><table><tr>${H.map((h,i)=>`<th class="${i?'ra':''}">${h}</th>`).join('')}</tr>${O.rows.slice(0,200).map(r=>`<tr><td>${esc(r.p.name)}</td><td class="ra">${r.oos}</td><td class="ra">${rpct(r.rate)}</td><td class="ra">${r.now<=0?'yes':''}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">No selling product ran out.</td></tr>'}</table></div>`}
 else body=minePanel();
 return `<h2>Inventory reports</h2>${ro()}${bar}${body}`}
/* ---- custom saved reports ---- */
const RCOLS={sku:['SKU',(p,c)=>p.sku||''],name:['Product',(p)=>p.name],cat:['Category',(p)=>p.category||''],brand:['Brand',(p)=>p.brand||''],onhand:['On hand',(p,c)=>c.own[p.id]||0],value:['Stock value',(p,c)=>r2((c.own[p.id]||0)*(p.cost||0))],cost:['Cost',(p)=>p.cost||0],price:['Price',(p)=>p.price||0],sold:['Sold (90 days)',(p,c)=>c.A.sold[p.id]||0],cover:['Days of cover',(p,c)=>{const s=c.A.sold[p.id]||0;return s>0?Math.round((c.own[p.id]||0)/(s/90)):''}],reorder:['Reorder point',(p)=>p.reorder||0],lastsale:['Last sale',(p,c)=>c.A.lastSale[p.id]||''],lastrec:['Last receipt',(p,c)=>c.A.lastRec[p.id]||'']};
function runRep(r){const c={own:repOwn(),A:repAgg(90)},cv=can('v:cost');const cols=r.cols.filter(k=>RCOLS[k]&&(cv||!['value','cost'].includes(k)));
 let L=S.products.filter(p=>!pHidden(p)&&(!r.cat||p.category===r.cat));
 if(r.minQ!==''&&r.minQ!==null&&r.minQ!==undefined)L=L.filter(p=>(c.own[p.id]||0)>=+r.minQ);if(r.maxQ!==''&&r.maxQ!==null&&r.maxQ!==undefined)L=L.filter(p=>(c.own[p.id]||0)<=+r.maxQ);
 const rows=L.map(p=>cols.map(k=>RCOLS[k][1](p,c)));const si=Math.max(0,cols.indexOf(r.sort||''));rows.sort((a,b)=>typeof a[si]==='number'&&typeof b[si]==='number'?(r.desc?b[si]-a[si]:a[si]-b[si]):(r.desc?-1:1)*String(a[si]).localeCompare(String(b[si]),undefined,{numeric:true}));
 return{head:cols.map(k=>RCOLS[k][0]),rows}}
const EV={'':'Not scheduled',daily:'Every day',weekly:'Every week',monthly:'Every month'};
function repDue(){const t=today();return(S.sreps||[]).filter(r=>!r.del&&r.every&&(!r.last||(r.every==='daily'?r.last<t:r.every==='weekly'?r.last<=addDays(t,-7):r.last<=addDays(t,-30))))}
function minePanel(){const L=S.sreps.filter(r=>!r.del).sort((a,b)=>a.name.localeCompare(b.name)),due=repDue();
 return `<p class="mu">Build a stock list with the columns and filters you want, save it, and download it as a CSV any time. A report with a schedule shows as <b>due</b> when its time comes and you open the app; it is not emailed (that needs the Render server).</p>${due.length?`<p><b>Due now:</b> ${due.map(r=>`<button class="sm" onclick="repRun('${r.id}')">${esc(r.name)}</button>`).join(' ')}</p>`:''}<div class="tb">${B('v:stock','<button onclick="repEdit()">+ New report</button>')}</div>
 <div class="tw pn"><table><tr><th>Name</th><th>Columns</th><th>Schedule</th><th>Last run</th><th></th></tr>${L.map(r=>`<tr><td>${esc(r.name)}</td><td>${r.cols.map(k=>RCOLS[k]?RCOLS[k][0]:k).join(', ')}</td><td>${EV[r.every||'']}</td><td>${r.last||''}</td><td class="ra"><button class="sm" onclick="repRun('${r.id}')">Download</button> <button class="b2 sm" onclick="repShow('${r.id}')">View</button> <button class="b2 sm" onclick="repEdit('${r.id}')">Edit</button> <button class="b2 sm" onclick="repDel('${r.id}')">Delete</button></td></tr>`).join('')||'<tr><td colspan="5" class="mu">No saved reports.</td></tr>'}</table></div>`}
window.repEdit=id=>{const r=id?getById('sreps',id):null;
 modal(`<h3>${r?'Edit':'New'} report</h3><label>Name<input id="re_n" value="${esc(r?r.name:'')}"></label><label>Columns</label><div id="re_c" style="display:grid;grid-template-columns:1fr 1fr;gap:4px">${Object.keys(RCOLS).map(k=>`<label style="display:flex;gap:6px;align-items:center;margin:0"><input type="checkbox" style="width:auto" value="${k}" ${(r?r.cols:['sku','name','onhand','value']).includes(k)?'checked':''}> ${RCOLS[k][0]}</label>`).join('')}</div>
 <div class="fg"><label>Category<select id="re_cat"><option value="">All</option>${catNames().map(c=>`<option ${r&&r.cat===c?'selected':''}>${esc(c)}</option>`).join('')}</select></label><label>On hand at least<input id="re_min" type="number" value="${r&&r.minQ!==''&&r.minQ!=null?r.minQ:''}"></label><label>On hand at most<input id="re_max" type="number" value="${r&&r.maxQ!==''&&r.maxQ!=null?r.maxQ:''}"></label></div>
 <div class="fg"><label>Sort by<select id="re_s">${Object.keys(RCOLS).map(k=>`<option value="${k}" ${r&&r.sort===k?'selected':''}>${RCOLS[k][0]}</option>`).join('')}</select></label><label>Order<select id="re_d"><option value="0">Smallest first</option><option value="1" ${r&&r.desc?'selected':''}>Largest first</option></select></label><label>Schedule<select id="re_e">${Object.keys(EV).map(k=>`<option value="${k}" ${r&&(r.every||'')===k?'selected':''}>${EV[k]}</option>`).join('')}</select></label></div>
 <div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="repSave('${id||''}')">Save</button></div>`,true)};
window.repSave=id=>{const name=$('#re_n').value.trim(),cols=[...document.querySelectorAll('#re_c input:checked')].map(x=>x.value);if(!name)return alert('Give the report a name.');if(!cols.length)return alert('Choose at least one column.');
 if(S.sreps.some(x=>!x.del&&x.id!==id&&x.name.toLowerCase()===name.toLowerCase()))return alert('A report with this name exists.');
 const o={name,cols,cat:$('#re_cat').value,minQ:$('#re_min').value,maxQ:$('#re_max').value,sort:$('#re_s').value,desc:$('#re_d').value==='1',every:$('#re_e').value};
 if(id){Object.assign(getById('sreps',id),o);touch(getById('sreps',id))}else S.sreps.push({id:nid('SR'),...o,last:'',by:U.id,u:now()});log('report saved',name);closeM();save();if(CLOUD)pushNow();render()};
window.repRun=id=>{const r=getById('sreps',id);if(!r)return;const x=runRep(r);repCsv(r.name.replace(/[^\w -]/g,'').replace(/ +/g,'-'),x.head,x.rows);r.last=today();touch(r);save();render()};
window.repShow=id=>{const r=getById('sreps',id);if(!r)return;const x=runRep(r);modal(`<h3>${esc(r.name)}</h3><div class="tw"><table><tr>${x.head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr>${x.rows.slice(0,200).map(row=>`<tr>${row.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')||'<tr><td class="mu">No rows.</td></tr>'}</table></div><p class="mu">${x.rows.length} row(s)${x.rows.length>200?', first 200 shown. The CSV has all.':''}</p><div class="ac"><button onclick="closeM()">Close</button></div>`,true)};
window.repDel=id=>{const r=getById('sreps',id);if(!r||!confirm('Delete the report "'+r.name+'"?'))return;r.del=true;touch(r);save();if(CLOUD)pushNow();render()};

/* ============ phase 11: adjustment approval limits, reasons, approvals queue, rule builder ============ */
['adjreqs','irules'].forEach(c=>{if(!COLL.includes(c))COLL.push(c)});
const ADJ_WHY=['Count correction','Damaged','Expired','Theft or loss','Found stock','Data entry error','Other'];
const adjValue=(p,loc,lot,cnt)=>{const c0=r3(lotStock(cur())[loc+'|'+p+'|'+cleanLot(lot||'')]||0);const d=r3(cnt-c0);return{d,val:r2(Math.abs(d)*(prod(p).cost||0))}};
const adjLimit=()=>+S.settings.adjLimit>0?+S.settings.adjLimit:0;
/* the manual adjustment form: reason is required; a large one by someone who cannot approve becomes a request */
window.adjForm=function(){if(!need('stock.adjust')||!S.products.length)return;
 openForm('Stock count / adjustment',[{k:'p',label:'Product',type:'select',opts:prodOpts()},{k:'loc',label:'Location',type:'select',opts:locOpts()},{k:'lot',label:'Lot / serial (required for tracked items)'},{k:'exp',label:'Expiry (only for a new lot)',type:'date'},{k:'cnt',label:'Counted quantity',type:'number',val:0},{k:'why',label:'Reason',type:'select',opts:ADJ_WHY.map(x=>[x,x])},{k:'note',label:'Note (optional)'}],adjSubmit,'Apply')};
window.adjSubmit=o=>{
  const v=adjValue(o.p,o.loc,o.lot,+o.cnt);if(!v.d)throw new Error('Counted quantity equals system quantity');
  if(adjLimit()&&v.val>adjLimit()&&!can('stock.approve')){
   const lot=cleanLot(o.lot||''),pr=prod(o.p);if(pr.track==='serial'&&+o.cnt>1)throw new Error('A serial number can only hold 0 or 1');
   if(tracked(o.p)&&!lot)throw new Error('Enter the lot / serial number for '+pr.name);
   S.adjreqs.push({id:nid('AQ'),no:nextNo('ADQ'),branchId:cur(),p:o.p,loc:o.loc,lot,cnt:+o.cnt,exp:o.exp||'',sys:r3((lotStock(cur())[o.loc+'|'+o.p+'|'+lot])||0),d:v.d,val:v.val,why:o.why,note:o.note||'',status:'pending',date:today(),by:U.id,byName:U.name,t:now(),u:now()});
   log('adjustment requested',pr.name+' '+(v.d>0?'+':'')+v.d+' ('+o.why+')');save();if(CLOUD)pushNow();alert('This adjustment is worth '+money(v.val)+', above your limit of '+money(adjLimit())+'. It was sent for approval and no stock has changed yet.');render();return}
  const d=postAdjust(o.p,o.loc,o.lot,+o.cnt,o.exp);log('adjustment reason',prod(o.p).name+': '+o.why+(o.note?' · '+o.note:''))};
window.adjDecide=(id,ok)=>{if(!need('stock.approve'))return;const a=getById('adjreqs',id);if(!a||a.status!=='pending')return alert('This request was already handled.');if(a.by===U.id)return alert('You cannot approve your own request.');
 if(!ok)return openForm('Reject '+a.no,[{k:'why',label:'Reason'}],o=>{if(!o.why.trim())throw new Error('Give a reason.');a.status='rejected';a.decWhy=o.why.trim();a.decBy=U.name;a.decDate=today();touch(a);log('adjustment rejected',a.no);save();if(CLOUD)pushNow();render()},'Reject');
 if(a.branchId!==cur())return alert('Approve it at the branch that asked: '+brName(a.branchId));
 const now_=r3(lotStock(cur())[a.loc+'|'+a.p+'|'+a.lot]||0);
 if(now_!==a.sys&&!confirm('Stock at that place changed since the request: it was '+a.sys+', it is now '+now_+'. Posting will set it to the counted '+a.cnt+' (a change of '+r3(a.cnt-now_)+'). Continue?'))return;
 try{const d=postAdjust(a.p,a.loc,a.lot,a.cnt,a.exp);a.status='approved';a.posted=d;a.decBy=U.name;a.decDate=today();touch(a);log('adjustment approved',a.no+' '+prod(a.p).name+' '+(d>0?'+':'')+d+' ('+a.why+')');save();if(CLOUD)pushNow();render()}catch(e){alert(e.message)}};
window.adjCancel=id=>{const a=getById('adjreqs',id);if(!a||a.status!=='pending'||a.by!==U.id)return;a.status='withdrawn';touch(a);save();if(CLOUD)pushNow();render()};
window.adjLimitSet=()=>{if(!need('settings'))return;openForm('Adjustment approval limit',[{k:'v',label:'Adjustments worth more than this need approval (0 = no limit)',val:String(adjLimit())},{k:'enf',label:'Also enforce in the database (needs supabase_approvals.sql to have been run)',type:'select',opts:[['0','No (app only)'],['1','Yes']],val:S.settings.adjEnforce?'1':'0'}],o=>{const v=+o.v;if(!(v>=0))throw new Error('Enter 0 or more.');S.settings.adjLimit=v;S.settings.adjEnforce=o.enf==='1';save();if(CLOUD)pushNow();render()},'Save')};
const adjPending=()=>S.adjreqs.filter(a=>a.status==='pending'&&a.branchId===cur()).length;
/* ---- rule builder ---- */
const RT={low:'Stock is low',exp:'Stock expires soon',neg:'Stock is below zero',slow:'Stock is not selling',big:'Large adjustment posted'};
const RA={alert:'Show an alert',po:'Create draft purchase orders'};
function ruleHits(r){const own=repOwn(),out=[];const inCat=p=>!r.cat||p.category===r.cat;
 if(r.type==='low'){const lim=+r.n||0;for(const p of S.products){if(pHidden(p)||!inCat(p))continue;const q=own[p.id]||0;const t=r.by==='reorder'?(p.reorder||0):lim;if(t>0&&q<=t&&(r.by==='reorder'?p.reorder>0:true))out.push({p,text:p.name+': '+q+' on hand (limit '+t+')',q:Math.max(1,Math.ceil((p.max>0?p.max:t*2)-q))})}}
 else if(r.type==='exp'){const n=+r.n||30;for(const x of expRows())if(!x.quar&&x.d>=0&&x.d<=n&&inCat(prod(x.p)))out.push({p:prod(x.p),text:prod(x.p).name+' lot '+x.lot+': '+x.q+' expire in '+x.d+' day(s)'})}
 else if(r.type==='neg'){for(const p of S.products)if(!pHidden(p)&&inCat(p)&&(own[p.id]||0)<0)out.push({p,text:p.name+': '+own[p.id]+' on hand'})}
 else if(r.type==='slow'){const A=repAgg(+r.n||90),min=+r.v||0;for(const p of S.products){if(pHidden(p)||!inCat(p))continue;const q=own[p.id]||0,val=q*(p.cost||0);if(q>0&&val>=min&&!(A.sold[p.id]>0))out.push({p,text:p.name+': '+q+' on hand, no sales in '+(+r.n||90)+' days (value '+money(r2(val))+')'})}}
 else if(r.type==='big'){const from=addDays(today(),-7),v=+r.v||0;for(const m of S.moves)if(m.type==='adjust'&&(m.date||'')>=from&&inSc(m.branchId,scope())&&Math.abs(m.q)*(m.cost||0)>=v)out.push({p:prod(m.p),text:prod(m.p).name+': '+(m.q>0?'+':'')+m.q+' on '+m.date+' (value '+money(r2(Math.abs(m.q)*(m.cost||0)))+')'})}
 return out}
function rulesRun(){const res=[];for(const r of S.irules.filter(x=>!x.del&&x.on)){const h=ruleHits(r);res.push({r,h});
  if(r.act==='po'&&r.type==='low'&&h.length&&r.last!==today()&&can('po.create')){const items=h.map(x=>({p:x.p.id,q:x.q}));const o=postReorder(items);r.last=today();r.made=o.made;touch(r);if(o.made.length)log('rule created POs',r.name+': '+o.made.join(', '))}}
 return res}
function rulesPage(){const L=S.irules.filter(r=>!r.del).sort((a,b)=>a.name.localeCompare(b.name));const res=rulesRun(),hits=res.reduce((a,x)=>a+x.h.length,0);
 if(L.some(r=>r.last===today()))save();
 return `<p class="mu">A rule watches your stock and reacts when its condition is true. Rules are checked when you open this page or press Check now (the app has no background server, so nothing runs while it is closed). "Create draft purchase orders" only creates drafts, once a day per rule, for products that have a vendor.</p><div class="tb">${B('settings','<button onclick="ruleEdit()">+ New rule</button>')}<button class="b2" onclick="render()">Check now</button></div>
 ${hits?`<div class="pn"><h3>${hits} thing(s) need attention</h3>${res.filter(x=>x.h.length).map(x=>`<p><b>${esc(x.r.name)}</b> (${RT[x.r.type]})${x.r.made&&x.r.made.length&&x.r.last===today()?' · drafts created: '+x.r.made.join(', '):''}</p><ul>${x.h.slice(0,10).map(h=>`<li>${esc(h.text)}</li>`).join('')}${x.h.length>10?`<li class="mu">…and ${x.h.length-10} more</li>`:''}</ul>`).join('')}</div>`:'<p class="mu">Nothing needs attention.</p>'}
 <div class="tw pn"><table><tr><th>Rule</th><th>When</th><th>Then</th><th>On</th><th></th></tr>${L.map(r=>`<tr><td>${esc(r.name)}</td><td>${RT[r.type]}${r.type==='low'?(r.by==='reorder'?' (at or under the reorder point)':' (at or under '+r.n+')'):r.type==='exp'?' (within '+r.n+' days)':r.type==='slow'?' (no sales in '+r.n+' days'+(+r.v?', worth '+money(+r.v)+' or more':'')+')':r.type==='big'?' (worth '+money(+r.v||0)+' or more, last 7 days)':''}${r.cat?' · '+esc(r.cat):''}</td><td>${RA[r.act]}</td><td>${r.on?'yes':'no'}</td><td class="ra"><button class="b2 sm" onclick="ruleEdit('${r.id}')">Edit</button> <button class="b2 sm" onclick="ruleDel('${r.id}')">Delete</button></td></tr>`).join('')||'<tr><td colspan="5" class="mu">No rules yet.</td></tr>'}</table></div>`}
window.ruleEdit=id=>{if(!need('settings'))return;const r=id?getById('irules',id):{type:'low',act:'alert',on:true,by:'reorder',n:'',v:'',cat:''};
 modal(`<h3>${id?'Edit':'New'} rule</h3><label>Name<input id="ru_n" value="${esc(r.name||'')}"></label><div class="fg"><label>When<select id="ru_t">${Object.keys(RT).map(k=>`<option value="${k}" ${r.type===k?'selected':''}>${RT[k]}</option>`).join('')}</select></label><label>Category (optional)<select id="ru_c"><option value="">All</option>${catNames().map(c=>`<option ${r.cat===c?'selected':''}>${esc(c)}</option>`).join('')}</select></label></div>
 <div class="fg"><label>Low stock: compare with<select id="ru_b"><option value="reorder" ${r.by==='reorder'?'selected':''}>Each product's reorder point</option><option value="n" ${r.by==='n'?'selected':''}>The number below</option></select></label><label>Number (limit, or days)<input id="ru_x" type="number" value="${esc(r.n)}"></label><label>Value at least (slow stock, large adjustment)<input id="ru_v" type="number" value="${esc(r.v)}"></label></div>
 <div class="fg"><label>Then<select id="ru_a">${Object.keys(RA).map(k=>`<option value="${k}" ${r.act===k?'selected':''}>${RA[k]}</option>`).join('')}</select></label><label>Switched on<select id="ru_o"><option value="1" ${r.on?'selected':''}>Yes</option><option value="0" ${!r.on?'selected':''}>No</option></select></label></div><p class="mu">"Create draft purchase orders" works only with "Stock is low".</p>
 <div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="ruleSave('${id||''}')">Save</button></div>`,true)};
window.ruleSave=id=>{const name=$('#ru_n').value.trim(),type=$('#ru_t').value,act=$('#ru_a').value,by=$('#ru_b').value,n=$('#ru_x').value,v=$('#ru_v').value;
 if(!name)return alert('Give the rule a name.');if(act==='po'&&type!=='low')return alert('Draft purchase orders can only follow "Stock is low".');
 if(type==='low'&&by==='n'&&!(+n>0))return alert('Enter the stock limit.');if(type==='exp'&&!(+n>0))return alert('Enter the number of days.');if(type==='slow'&&!(+n>0))return alert('Enter the number of days without sales.');if(type==='big'&&!(+v>0))return alert('Enter the minimum value.');
 if(S.irules.some(x=>!x.del&&x.id!==id&&x.name.toLowerCase()===name.toLowerCase()))return alert('A rule with this name exists.');
 const o={name,type,act,by,n,v,cat:$('#ru_c').value,on:$('#ru_o').value==='1'};if(id){const r=getById('irules',id);Object.assign(r,o);touch(r)}else S.irules.push({id:nid('IR'),...o,last:'',u:now()});log('rule saved',name);closeM();save();if(CLOUD)pushNow();render()};
window.ruleDel=id=>{if(!need('settings'))return;const r=getById('irules',id);if(!r||!confirm('Delete the rule "'+r.name+'"?'))return;r.del=true;touch(r);save();if(CLOUD)pushNow();render()};
/* ---- approvals page ---- */
function appPage(){const L=S.adjreqs.filter(a=>a.branchId===cur()).sort((a,b)=>b.t-a.t).slice(0,60),cv=can('v:cost');
 return `<h2>Stock approvals</h2>${ro()}<p class="mu">Stock adjustments worth more than <b>${adjLimit()?money(adjLimit()):'(no limit set)'}</b> wait here until someone with approval rights confirms them. Nothing changes in stock until then. Every adjustment needs a reason.</p><div class="tb">${B('settings','<button class="b2" onclick="adjLimitSet()">Set approval limit</button>')}</div>
 <div class="tw pn"><table><tr><th>No.</th><th>Date</th><th>Product</th><th>Where</th><th class="ra">System</th><th class="ra">Counted</th><th class="ra">Change</th>${cv?'<th class="ra">Value</th>':''}<th>Reason</th><th>By</th><th>Status</th><th></th></tr>${L.map(a=>`<tr><td>${a.no}</td><td>${a.date}</td><td>${esc(prod(a.p).name)}${a.lot?' · '+esc(a.lot):''}</td><td>${esc(locName(a.loc))}</td><td class="ra">${a.sys}</td><td class="ra">${a.cnt}</td><td class="ra">${a.d>0?'+':''}${a.d}</td>${cv?`<td class="ra">${money(a.val)}</td>`:''}<td>${esc(a.why)}${a.note?' · '+esc(a.note):''}${a.decWhy?'<br><small class="mu">'+esc(a.decWhy)+'</small>':''}</td><td>${esc(a.byName)}</td><td><span class="tag">${a.status}</span>${a.decBy?' '+esc(a.decBy):''}</td><td class="ra">${a.status==='pending'?(can('stock.approve')?`<button class="sm" onclick="adjDecide('${a.id}',true)">Approve</button> <button class="b2 sm" onclick="adjDecide('${a.id}',false)">Reject</button>`:a.by===U.id?`<button class="b2 sm" onclick="adjCancel('${a.id}')">Withdraw</button>`:''):''}</td></tr>`).join('')||'<tr><td colspan="12" class="mu">No requests.</td></tr>'}</table></div>`}

/* ============ phase 12: worker mode (phone) and stock questions ============ */
Object.keys(ROLES).forEach(k=>{if(ROLES[k].p.includes('v:stock')&&!ROLES[k].p.includes('v:work'))ROLES[k].p.push('v:work')});
let wkQ='',wkP=null,wkMsg='',askQ='',askA=null;
const wkFind=t=>{t=String(t||'').trim();if(!t)return[];const h=bcFind(t.toLowerCase());if(h&&h.p&&!pHidden(h.p))return[h.p];const k=t.toLowerCase();
 const sk=S.products.filter(p=>!pHidden(p)&&String(p.sku||'').toLowerCase()===k);if(sk.length)return sk;
 const w=k.split(/\s+/).filter(Boolean);return S.products.filter(p=>!pHidden(p)&&w.every(x=>(p.name+' '+(p.sku||'')+' '+(p.brand||'')).toLowerCase().includes(x))).slice(0,12)};
function wkStock(p){const m=lotStock(),out=[];for(const k in m){const q=r3(m[k]);if(!q)continue;const [l,pp,lot]=k.split('|');if(pp!==p)continue;const L=getById('locations',l);if(!L||L.del)continue;out.push({loc:l,name:L.name,lot,q,quar:L.type==='quarantine'})}return out.sort((a,b)=>a.name.localeCompare(b.name))}
function workPage(){if(!can('v:stock'))return '<p class="mu">No permission.</p>';
 const res=wkQ?wkFind(wkQ):[];const p=wkP&&getById('products',wkP)?getById('products',wkP):null;
 const big='style="padding:16px;font-size:18px;width:100%;margin-top:8px"';
 return `<div style="max-width:520px;margin:0 auto"><h2>Worker mode</h2>${ro()}<div class="tb"><input id="wk_q" style="flex:1;font-size:18px;padding:14px" placeholder="Scan or type a barcode, SKU or name" value="${esc(wkQ)}" onkeydown="if(event.key==='Enter')wkSearch(this.value)" autofocus><button onclick="wkSearch($('#wk_q').value)">Find</button></div>
 <div class="tb"><button class="b2" onclick="wkCamera()">Use camera to scan</button>${can('v:wms')?'<button class="b2" onclick="go(\'wms\')">My tasks</button>':''}</div>${wkMsg?`<p class="ok"><b>${esc(wkMsg)}</b></p>`:''}
 ${!p&&res.length>1?`<div class="pn">${res.map(x=>`<button class="b2" ${big} onclick="wkPick('${x.id}')">${esc(x.name)}</button>`).join('')}</div>`:''}${!p&&wkQ&&!res.length?'<p class="mu">Nothing found.</p>':''}
 ${p?`<div class="pn"><h3 style="margin:0">${esc(p.name)}</h3><p class="mu">${esc(p.sku||'')}${p.brand?' · '+esc(p.brand):''} · ${money(p.price)}</p>${(()=>{const L=wkStock(p.id),t=r3(L.reduce((a,x)=>a+(x.quar?0:x.q),0));return `<p style="font-size:28px;margin:6px 0"><b>${t}</b> <span class="mu" style="font-size:14px">on hand</span></p><table>${L.map(x=>`<tr><td>${esc(x.name)}${x.quar?' <span class="tag">quarantine</span>':''}</td><td>${esc(x.lot||'')}</td><td class="ra">${x.q}</td></tr>`).join('')||'<tr><td class="mu">No stock anywhere.</td></tr>'}</table>`})()}
 ${B('stock.adjust',`<button ${big} onclick="wkCount()">Count / correct</button>`)}${B('stock.move',`<button class="b2" ${big} onclick="wkMove()">Move to another place</button><button class="b2" ${big} onclick="wkDamage()">Report damaged</button>`)}</div>`:''}
 <div class="pn"><h3 style="margin-top:0">Ask about stock</h3>${askPanel()}</div></div>`}
window.wkSearch=v=>{wkQ=String(v||'').trim();wkMsg='';wkP=null;const r=wkFind(wkQ);if(r.length===1)wkP=r[0].id;render();setTimeout(()=>{const e=$('#wk_q');if(e&&!wkP){e.focus();e.select()}},50)};
window.wkPick=id=>{wkP=id;render()};
const wkDone=m=>{wkMsg=m;render()};
window.wkCount=()=>{const p=wkP;openForm('Count '+prod(p).name,[{k:'loc',label:'Where',type:'select',opts:locOpts()},{k:'lot',label:'Lot / serial (if tracked)'},{k:'cnt',label:'Counted quantity',type:'number',val:0},{k:'why',label:'Reason',type:'select',opts:ADJ_WHY.map(x=>[x,x])}],o=>{adjSubmit({p,loc:o.loc,lot:o.lot||'',exp:'',cnt:+o.cnt,why:o.why,note:'worker mode'});wkDone('Count saved.')},'Save')};
window.wkMove=()=>{const p=wkP,from=wkStock(p).filter(x=>!x.quar);if(!from.length)return alert('There is no stock to move.');
 openForm('Move '+prod(p).name,[{k:'from',label:'From',type:'select',opts:from.map(x=>[x.loc+'|'+x.lot,x.name+(x.lot?' · '+x.lot:'')+' ('+x.q+')'])},{k:'to',label:'To',type:'select',opts:locOpts()},{k:'q',label:'Quantity',type:'number',val:1}],o=>{const [l,lot]=o.from.split('|');postTransfer(p,l,o.to,+o.q,lot);wkDone('Moved.')},'Move')};
window.wkDamage=()=>{const p=wkP;openForm('Report damaged: '+prod(p).name,[{k:'loc',label:'Where it is',type:'select',opts:locOpts()},{k:'lot',label:'Lot (blank = earliest expiry first)'},{k:'q',label:'Quantity',type:'number',val:1},{k:'why',label:'What happened',type:'select',opts:['Dropped / handling','Water or pest damage','Packaging broken','Expired','Other'].map(x=>[x,x])}],o=>{dmgPost({p,loc:o.loc,lot:o.lot||'',q:o.q,why:o.why,note:'worker mode'});wkDone('Damage reported for approval.')},'Report')};
/* camera scanning only where the browser supports BarcodeDetector (Chrome on Android, recent desktop Chrome). Hardware and Bluetooth scanners type into the box and need nothing. */
window.wkCamera=async()=>{if(!('BarcodeDetector' in window)||!navigator.mediaDevices)return alert('This browser cannot scan with the camera. Use a barcode scanner, or type the code. Chrome on Android works.');
 let stream;try{stream=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}})}catch(e){return alert('Camera permission was refused.')}
 modal('<h3>Point at a barcode</h3><video id="wk_v" playsinline muted style="width:100%;border-radius:10px"></video><div class="ac"><button class="b2" onclick="wkStop()">Cancel</button></div>');const v=$('#wk_v');v.srcObject=stream;await v.play();window._wkS=stream;
 const det=new BarcodeDetector({formats:['ean_13','ean_8','upc_a','upc_e','code_128','code_39','qr_code']});let on=true;window._wkOn=()=>{on=false};
 (async function loop(){while(on){try{const c=await det.detect(v);if(c.length){const code=c[0].rawValue;wkStop();wkSearch(code);return}}catch(e){}await new Promise(r=>setTimeout(r,250))}})()};
window.wkStop=()=>{try{window._wkOn&&window._wkOn()}catch(e){}try{window._wkS&&window._wkS.getTracks().forEach(t=>t.stop())}catch(e){}window._wkS=null;closeM()};
/* ---- stock questions: fixed question types answered from your own data, not an AI model ---- */
const STOP=new Set('how many much do we have is are the a an of in on at for to what which where when who stock on hand of price cost last us our my me show list tell give any there it its does did was were and or with'.split(' '));
function askFind(t){const w=t.toLowerCase().replace(/[^a-z0-9 ._-]/g,' ').split(/\s+/).filter(x=>x&&!STOP.has(x)&&!/^\d+$/.test(x)&&!['day','days','week','weeks','month','months','expire','expiry','expires','expiring','soon','received','receive','sold','sell','bought','purchased','value','total','worth','low','slow','best','top','selling','sellers','moving','out','running','reorder'].includes(x));if(!w.length)return[];
 return S.products.filter(p=>!pHidden(p)&&w.every(x=>(p.name+' '+(p.sku||'')+' '+(p.brand||'')+' '+(p.category||'')).toLowerCase().includes(x))).sort((a,b)=>a.name.length-b.name.length).slice(0,8)}
function askStock(text){const t=String(text||'').trim(),l=t.toLowerCase();if(!t)return null;const own=repOwn(),cv=can('v:cost');
 const num=(re,d)=>{const m=l.match(re);if(!m)return d;const n=+m[1],u=m[2]||'';return u.startsWith('week')?n*7:u.startsWith('month')?n*30:n};
 const days=num(/(\d+)\s*(day|week|month)/,null);
 const tbl=(title,head,rows,note)=>({title,head,rows,note:note||''});
 if(/\b(low|running out|reorder|restock|need to order|should (i|we) order)\b/.test(l)){const R=reorderRows();return tbl(R.length+' product(s) at or under their reorder point',['Product','On hand','On order','Suggested order'],R.map(r=>[r.p.name,r.on,r.inc,r.need]))}
 if(/out of stock|zero stock|no stock|stocked out|finished/.test(l)){const A=repAgg(90),R=S.products.filter(p=>!pHidden(p)&&(own[p.id]||0)<=0&&A.sold[p.id]>0);return tbl(R.length+' product(s) that sold in the last 90 days are out of stock',['Product','Last sold'],R.map(p=>[p.name,A.lastSale[p.id]||'']))}
 if(/expir/.test(l)){const n=days||30,R=expRows().filter(x=>!x.quar&&x.d<=n);return tbl(R.length+' lot(s) expired or expiring within '+n+' days',['Product','Lot','Expires','Days','Qty'],R.slice(0,50).map(x=>[prod(x.p).name,x.lot,x.exp,x.d,x.q]))}
 if(/best.?sell|top.?sell|sold (the )?most|fast.?mov|selling (the )?most/.test(l)){const n=days||30,A=repAgg(n),R=Object.keys(A.sold).map(id=>[prod(id),A.sold[id]]).filter(x=>x[0]).sort((a,b)=>b[1]-a[1]).slice(0,10);return tbl('Top sellers, last '+n+' days (units)',['Product','Units sold'],R.map(x=>[x[0].name,x[1]]))}
 if(/slow|not selling|dead stock|non.?moving|not sold/.test(l)){const n=days||90,R=ruleHits({type:'slow',n,v:0,cat:''});return tbl(R.length+' product(s) with stock and no sales in '+n+' days',['Product'],R.slice(0,50).map(h=>[h.text]))}
 if(/(stock|inventory) (value|worth)|value of (the |our |my )?(stock|inventory)|how much is (the |our |my )?(stock|inventory)/.test(l)){if(!cv)return{title:'Your role cannot see stock values.',head:[],rows:[]};const D=valData();return{title:'Stock is worth '+money(D.A)+' at weighted average cost',head:[],rows:[],note:'FIFO value '+money(D.F)+' · last cost '+money(D.L)}}
 const P=askFind(t);
 if(!P.length)return{title:'I could not tell what you are asking.',head:[],rows:[],note:'Try: "how many rice do we have", "where is milk", "what is low", "what expires in 30 days", "best sellers", "slow stock", "stock value", "price of sugar", "last received rice".'};
 if(P.length>1&&!/\b(all|every)\b/.test(l))return tbl('Which one? '+P.length+' products match',['Product','On hand'],P.map(p=>[p.name,r3(own[p.id]||0)]),'Add more of the name to narrow it.');
 const p=P[0],A=repAgg(3650);
 if(/last (receiv|purchas|bought)|when (did we )?(receive|buy|purchase)/.test(l))return{title:p.name+': last received '+(A.lastRec[p.id]||'never recorded'),head:[],rows:[]};
 if(/last sold|when (did we )?sell|last sale/.test(l))return{title:p.name+': last sold '+(A.lastSale[p.id]||'never recorded'),head:[],rows:[]};
 if(/\b(price|cost)\b/.test(l))return{title:p.name+': selling price '+money(p.price)+(cv?', cost '+money(p.cost||0):''),head:[],rows:[]};
 const L=wkStock(p.id),tot_=r3(L.reduce((a,x)=>a+(x.quar?0:x.q),0));
 return tbl(p.name+': '+tot_+' on hand'+(/where/.test(l)?'':''),['Place','Lot','Qty'],L.map(x=>[x.name+(x.quar?' (quarantine)':''),x.lot||'',x.q]),L.length?'':'No stock anywhere.')}
function askPanel(){const ex=['What is low?','What expires in 30 days?','Best sellers','Slow stock','Stock value'];
 const a=askA;return `<div class="tb"><input id="ask_q" style="flex:1" placeholder="For example: how many rice do we have" value="${esc(askQ)}" onkeydown="if(event.key==='Enter')askGo(this.value)"><button onclick="askGo($('#ask_q').value)">Ask</button></div><div class="tb">${ex.map(x=>`<button class="b2 sm" onclick="askGo('${x}')">${x}</button>`).join('')}</div>
 ${a?`<p><b>${esc(a.title)}</b></p>${a.head.length?`<div class="tw"><table><tr>${a.head.map(h=>`<th>${esc(h)}</th>`).join('')}</tr>${a.rows.map(r=>`<tr>${r.map(v=>`<td>${esc(v)}</td>`).join('')}</tr>`).join('')}</table></div>`:''}${a.note?`<p class="mu">${esc(a.note)}</p>`:''}`:''}<p class="mu">Answers come from your own records using fixed question types. This is not an AI model, so it will say when it does not understand.</p>`}
window.askGo=v=>{askQ=String(v||'');askA=askStock(askQ);render()};
function askPage(){return `<h2>Ask about stock</h2>${ro()}<div class="pn">${askPanel()}</div>`}

/* ============ coupons and gift cards ============ */
if(!COLL.includes('vouchers'))COLL.push('vouchers');
Object.keys(ROLES).forEach(k=>{const p=ROLES[k].p;if((p.includes('*')||p.includes('v:prods')||p.includes('pos.disc.high'))&&!p.includes('v:vouch'))p.push('v:vouch')});
const vList=()=>(S.vouchers||[]).filter(v=>!v.del);
const vFind=(code,kind)=>{code=String(code||'').trim().toUpperCase();return code?vList().find(v=>v.code===code&&(!kind||v.kind===kind)):null};
const vUses=code=>S.sales.filter(s=>!s.del&&s.coupon===code&&!s.couponVoid).length+S.invoices.filter(i=>!i.del&&i.coupon===code&&!i.couponVoid).length;
const gGiftUsed=code=>r2(S.sales.concat(S.invoices).filter(s=>!s.del).reduce((a,s)=>a+(s.gifts||[]).filter(g=>g.code===code).reduce((b,g)=>b+g.amt,0),0));
const gBal=v=>r2((v.amt||0)-gGiftUsed(v.code));
const vWhen=(v,d)=>(!v.from||d>=v.from)&&(!v.to||d<=v.to);
function couponValue(code,base){const v=vFind(code,'coupon');if(!v||!v.on||!vWhen(v,today())||base<=0)return 0;if(v.minSpend>0&&base<v.minSpend)return 0;if(v.max>0&&vUses(v.code)>=v.max)return 0;
 return v.mode==='pct'?r2(base*Math.min(100,v.val)/100):Math.min(r2(v.val),r2(base))}
function couponWhy(code,base){const v=vFind(code,'coupon');if(!v)return 'No such coupon.';if(!v.on)return 'This coupon is switched off.';if(!vWhen(v,today()))return 'This coupon is not valid today.';
 if(v.minSpend>0&&base<v.minSpend)return 'Spend at least '+money(v.minSpend)+' to use this coupon.';if(v.max>0&&vUses(v.code)>=v.max)return 'This coupon has been used up.';return ''}
function giftWhy(code){const v=vFind(code,'gift');if(!v)return 'No such gift card.';if(!v.on)return 'This gift card is switched off.';if(v.to&&today()>v.to)return 'This gift card expired on '+v.to+'.';if(gBal(v)<=0)return 'This gift card has no balance.';return ''}
window.couponApply=()=>{if(pays.length)return alert('Apply the coupon before adding payments. Remove the payments first.');const code=String($('#cp_c').value||'').trim().toUpperCase();if(!code)return;
 const c=calc(),base=r2(c.net+c.cp);const w=couponWhy(code,base);if(w)return alert(w);coupon=code;payModal()};
window.couponOff=()=>{if(pays.length)return alert('Remove the payments first.');coupon='';payModal()};
window.vouchNew=()=>{if(!need('prod.edit'))return;openForm('New coupon',[{k:'code',label:'Code (customers type or scan this)'},{k:'mode',label:'Type',type:'select',opts:[['pct','Percent off the sale'],['amt','Fixed amount off']]},{k:'val',label:'Value (percent or amount)',type:'number',val:10},{k:'minSpend',label:'Minimum spend (0 = none)',type:'number',val:0},{k:'max',label:'Total uses allowed (0 = unlimited)',type:'number',val:0},{k:'from',label:'Valid from',type:'date'},{k:'to',label:'Valid until',type:'date'},{k:'note',label:'Note'}],o=>{
  const code=String(o.code||'').trim().toUpperCase();if(!/^[A-Z0-9_-]{3,20}$/.test(code))throw new Error('Code: 3 to 20 letters, digits, - or _.');if(vFind(code))throw new Error('That code already exists.');
  if(!(o.val>0)||(o.mode==='pct'&&o.val>100))throw new Error('Enter a value above 0 (percent up to 100).');if(o.from&&o.to&&o.to<o.from)throw new Error('The end date is before the start date.');
  S.vouchers.push({id:nid('VC'),kind:'coupon',code,mode:o.mode,val:+o.val,minSpend:+o.minSpend||0,max:Math.max(0,Math.round(o.max||0)),from:o.from||'',to:o.to||'',note:o.note||'',on:true,branchId:'',by:U.id,t:now(),u:now()});log('coupon created',code);save();render()},'Create')};
const gCode=()=>{const A='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';let c;do{c='GC-';for(let i=0;i<8;i++)c+=A[Math.floor(Math.random()*A.length)]}while(vFind(c));return c};
window.giftNew=()=>{if(!need('pos.sell'))return;openForm('Sell a gift card',[{k:'amt',label:'Amount',type:'number',val:5000},{k:'pay',label:'Customer pays by',type:'select',opts:[['1000','Cash'],['1010','Card or bank transfer']]},{k:'to',label:'Expires (optional)',type:'date'},{k:'note',label:'For (name, optional)'}],o=>{
  if(!(o.amt>0))throw new Error('Enter an amount above 0.');const a=r2(o.amt),code=gCode();
  S.vouchers.push({id:nid('VC'),kind:'gift',code,amt:a,to:o.to||'',note:o.note||'',on:true,branchId:cur(),by:U.id,byName:U.name,date:today(),t:now(),u:now()});
  je(code,'Gift card sold',[{acc:o.pay,dr:a},{acc:'2300',cr:a}]);log('gift card sold',code+' '+a);save();render();
  modal(`<h3>Gift card</h3><p style="font-size:26px;text-align:center"><b>${code}</b></p><p style="text-align:center">Value ${money(a)}</p><p class="mu">Give the customer this code. Anyone with the code can spend it.</p><div class="ac"><button onclick="closeM()">Done</button></div>`)},'Sell')};
window.vouchToggle=id=>{if(!need('prod.edit'))return;const v=getById('vouchers',id);if(!v)return;v.on=!v.on;touch(v);log('voucher '+(v.on?'on':'off'),v.code);save();render()};
window.vouchView=id=>{const v=getById('vouchers',id);if(!v)return;const L=S.sales.filter(s=>!s.del&&(v.kind==='coupon'?s.coupon===v.code:(s.gifts||[]).some(g=>g.code===v.code))).sort((a,b)=>b.t-a.t);
 modal(`<h3>${esc(v.code)}</h3><p>${v.kind==='gift'?'Gift card: issued '+money(v.amt)+', balance <b>'+money(gBal(v))+'</b>':'Coupon: used '+vUses(v.code)+(v.max?' of '+v.max:'')+' time(s)'}</p><div class="tw"><table><tr><th>Sale</th><th>Date</th><th class="ra">Amount</th></tr>${L.map(s=>`<tr><td>${esc(s.no)}</td><td>${s.date}</td><td class="ra">${money(v.kind==='gift'?s.gifts.filter(g=>g.code===v.code).reduce((a,g)=>a+g.amt,0):s.couponAmt||0)}</td></tr>`).join('')||'<tr><td colspan="3" class="mu">Not used yet.</td></tr>'}</table></div><div class="ac"><button onclick="closeM()">Close</button></div>`)};
function vouchPage(){if(!can('v:vouch'))return '<p class="mu">No permission.</p>';
 const L=vList().sort((a,b)=>b.t-a.t),liab=r2(L.filter(v=>v.kind==='gift').reduce((a,v)=>a+gBal(v),0));
 return `<h2>Coupons and gift cards</h2>${ro()}<div class="tb">${B('prod.edit','<button onclick="vouchNew()">+ Coupon</button>')}${B('pos.sell','<button class="b2" onclick="giftNew()">Sell gift card</button>')}</div>
 <p class="mu">Coupons take money off a sale. Gift cards are prepaid: the money is kept as a liability (account 2300) until the card is spent. Enter a coupon code or pay with a gift card on the POS payment screen. Balances are worked out from the sales, so they stay right if several tills use the same card. If two tills spend the same last balance while offline, the card can go below zero: check Gift card liability in the books.</p>
 <p>Gift card balance outstanding: <b>${money(liab)}</b></p>
 <div class="tw pn"><table><tr><th>Code</th><th>Type</th><th>Value</th><th>Left / used</th><th>Valid</th><th>Status</th><th></th></tr>${L.map(v=>`<tr><td><b>${esc(v.code)}</b></td><td>${v.kind==='gift'?'Gift card':'Coupon'}</td><td>${v.kind==='gift'?money(v.amt):v.mode==='pct'?v.val+'%':money(v.val)}${v.minSpend>0?'<br><span class="mu">min '+money(v.minSpend)+'</span>':''}</td><td>${v.kind==='gift'?money(gBal(v))+' left':vUses(v.code)+(v.max?' / '+v.max:'')+' used'}</td><td>${esc(v.from||'')}${v.from||v.to?' to ':''}${esc(v.to||'')}</td><td>${v.on?'On':'<span class="low">Off</span>'}</td><td class="ra"><button class="b2 sm" onclick="vouchView('${v.id}')">History</button>${B('prod.edit',`<button class="b2 sm" onclick="vouchToggle('${v.id}')">${v.on?'Switch off':'Switch on'}</button>`)}</td></tr>`).join('')||'<tr><td colspan="7" class="mu">None yet.</td></tr>'}</table></div>`}

/* ============ product variants (size, colour and so on) ============ */
/* Each variant is an ordinary product (own SKU, barcode, stock, price), tied to its family by vg. Everything that works for products works for variants. */
const vgList=()=>{const m={};for(const p of S.products)if(p.vg&&!p.del){(m[p.vg]=m[p.vg]||{vg:p.vg,name:p.vbase||p.vg,items:[]}).items.push(p)}return Object.values(m).sort((a,b)=>a.name.localeCompare(b.name))};
const vAttrParse=t=>{const out=[];for(const ln of String(t||'').split(/\n/)){const i=ln.indexOf(':');if(i<1)continue;const k=ln.slice(0,i).trim(),vs=[...new Set(ln.slice(i+1).split(',').map(x=>x.trim()).filter(Boolean))];if(k&&vs.length)out.push({k,vs})}return out};
const vCombos=A=>A.reduce((acc,a)=>acc.flatMap(c=>a.vs.map(v=>c.concat([[a.k,v]]))),[[]]);
const vCode=x=>String(x).toUpperCase().replace(/[^A-Z0-9]/g,'').slice(0,4)||'X';
let vgSel='';
window.vgNew=(vg)=>{if(!need('prod.edit'))return;const fam=vg?vgList().find(g=>g.vg===vg):null,b=fam?fam.items[0]:null;
 openForm(fam?'Add variants to '+fam.name:'New product with variants',[
  {k:'name',label:'Product name',val:fam?fam.name:''},{k:'sku',label:'Base SKU (variants get -S, -RED and so on)',val:fam?fam.vg:''},
  {k:'category',label:'Category',type:'select',opts:[['','(none)']].concat(catNames().map(c=>[c,c])),val:b?b.category:''},
  {k:'cost',label:'Cost',type:'number',val:b?b.cost:0},{k:'price',label:'Selling price',type:'number',val:b?b.price:0},{k:'tax',label:'Tax %',type:'number',val:b?b.tax:S.settings.taxRate},
  {k:'attrs',label:'Attributes: one per line, like  Size: S, M, L',type:'textarea',val:fam?Object.entries(fam.items.reduce((m,p)=>{for(const k in p.vattrs||{}){(m[k]=m[k]||new Set()).add(p.vattrs[k])}return m},{})).map(([k,v])=>k+': '+[...v].join(', ')).join('\n'):'Size: S, M, L\nColour: Red, Blue'}],o=>{
  const name=String(o.name||'').trim(),sku=String(o.sku||'').trim();if(!name||!sku)throw new Error('Name and base SKU are required.');
  const A=vAttrParse(o.attrs);if(!A.length)throw new Error('Add at least one attribute line, like  Size: S, M, L');if(A.length>3)throw new Error('Use at most 3 attributes.');
  const C=vCombos(A);if(C.length>200)throw new Error('That makes '+C.length+' variants. The limit is 200 at a time.');if(!(o.price>=0)||!(o.cost>=0))throw new Error('Cost and price cannot be negative.');
  if(!fam&&S.products.some(p=>p.vg===sku&&!p.del))throw new Error('A variant family with that base SKU already exists. Open it and use Add variants.');
  let made=0,skip=0;const seen=new Set(S.products.map(p=>p.sku));
  for(const c of C){const at={};c.forEach(([k,v])=>at[k]=v);const key=JSON.stringify(c);
   if(fam&&fam.items.some(p=>JSON.stringify(Object.entries(p.vattrs||{}))===key)){skip++;continue}
   const vsku=sku+'-'+c.map(x=>vCode(x[1])).join('-');if(seen.has(vsku)){skip++;continue}seen.add(vsku);
   S.products.push({id:nid('PR'),sku:vsku,name:name+' - '+c.map(x=>x[1]).join(' / '),barcode:'',category:o.category||'',uom:b?b.uom:'pcs',cost:+o.cost||0,price:+o.price||0,tax:+o.tax||0,reorder:0,packs:[],vendor:'',vg:sku,vbase:name,vattrs:at,x:{},u:now()});made++}
  log('variants created',name+': '+made+' made, '+skip+' skipped');save();vgSel=sku;render();alert(made+' variant(s) created'+(skip?', '+skip+' skipped (already there).':'.')+' Add barcodes under Products.')},'Create')};
function varsPage(){if(!can('prod.edit')&&!can('v:stock'))return '<p class="mu">No permission.</p>';const own=repOwn(),G=vgList(),g=G.find(x=>x.vg===vgSel);
 const list=`<div class="tw pn"><table><tr><th>Family</th><th>Variants</th><th class="ra">On hand</th><th></th></tr>${G.map(x=>`<tr><td>${esc(x.name)} <span class="mu">${esc(x.vg)}</span></td><td>${x.items.length}</td><td class="ra">${r3(x.items.reduce((a,p)=>a+(own[p.id]||0),0))}</td><td class="ra"><button class="b2 sm" onclick="vgSel='${x.vg}';render()">Open</button></td></tr>`).join('')||'<tr><td colspan="4" class="mu">No variant families yet.</td></tr>'}</table></div>`;
 if(!g)return `<p class="mu">Use variants when one product comes in sizes, colours or other options. Each variant is a normal product with its own SKU, barcode, stock and price, so scanning, selling, counting and transfers all work as before.</p><div class="tb">${B('prod.edit','<button onclick="vgNew()">+ Product with variants</button>')}</div>${list}`;
 const keys=[...new Set(g.items.flatMap(p=>Object.keys(p.vattrs||{})))];let grid='';
 if(keys.length===2){const r=[...new Set(g.items.map(p=>p.vattrs[keys[0]]))],c=[...new Set(g.items.map(p=>p.vattrs[keys[1]]))];
  grid=`<h4>On hand by ${esc(keys[0])} and ${esc(keys[1])}</h4><div class="tw pn"><table><tr><th></th>${c.map(x=>`<th class="ra">${esc(x)}</th>`).join('')}<th class="ra">Total</th></tr>${r.map(a=>{const row=c.map(b=>{const p=g.items.find(p=>p.vattrs[keys[0]]===a&&p.vattrs[keys[1]]===b);return p?r3(own[p.id]||0):null});return `<tr><td><b>${esc(a)}</b></td>${row.map(v=>`<td class="ra">${v===null?'<span class="mu">-</span>':v}</td>`).join('')}<td class="ra"><b>${r3(row.reduce((t,v)=>t+(v||0),0))}</b></td></tr>`}).join('')}</table></div>`}
 const cv=can('v:cost');
 return `<div class="tb"><button class="b2" onclick="vgSel='';render()">Back</button>${B('prod.edit',`<button onclick="vgNew('${g.vg}')">Add variants</button>`)}</div><h3>${esc(g.name)}</h3>${grid}
 <div class="tw pn"><table><tr><th>SKU</th><th>Variant</th>${cv?'<th class="ra">Cost</th>':''}<th class="ra">Price</th><th class="ra">On hand</th></tr>${g.items.sort((a,b)=>a.sku.localeCompare(b.sku)).map(p=>`<tr><td>${esc(p.sku)}</td><td>${esc(Object.values(p.vattrs||{}).join(' / '))}</td>${cv?`<td class="ra">${money(p.cost)}</td>`:''}<td class="ra">${money(p.price)}</td><td class="ra">${r3(own[p.id]||0)}</td></tr>`).join('')}</table></div>`}

/* ============ analytic accounts (profit by project, department or cost centre) ============ */
if(!COLL.includes('analytics'))COLL.push('analytics');
const anList=()=>(S.analytics||[]).filter(a=>!a.del);
const anOpts=()=>[['','(none)']].concat(anList().filter(a=>!a.off).map(a=>[a.id,a.code+' · '+a.name]));
const anName=id=>{const a=id&&getById('analytics',id);return a?a.code+' · '+a.name:'(not tagged)'};
let anFrom='',anTo='';
window.anNew=id=>{if(!need('je.manual'))return;const a=id&&getById('analytics',id);openForm(a?'Edit analytic account':'New analytic account',[{k:'code',label:'Code (short)',val:a?a.code:''},{k:'name',label:'Name (project, department, event)',val:a?a.name:''},{k:'off',label:'Status',type:'select',opts:[['','Active'],['1','Closed (cannot be chosen for new entries)']],val:a&&a.off?'1':''}],o=>{
  const code=String(o.code||'').trim().toUpperCase(),name=String(o.name||'').trim();if(!code||!name)throw new Error('Code and name are required.');
  if(anList().some(x=>x.code===code&&(!a||x.id!==a.id)))throw new Error('That code is already used.');
  if(a){Object.assign(a,{code,name,off:!!o.off});touch(a)}else S.analytics.push({id:nid('AN'),code,name,off:false,u:now()});log('analytic account',code)},'Save')};
window.anDel=id=>{if(!need('je.manual'))return;const a=getById('analytics',id);if(!a)return;if(S.journals.some(j=>j.lines.some(l=>l.an===id)))return alert('This account has postings. Close it instead of deleting it.');a.del=true;touch(a);save();render()};
window.anBranch=v=>{if(!need('je.manual'))return;S.settings.anBranch=S.settings.anBranch||{};if(v)S.settings.anBranch[cur()]=v;else delete S.settings.anBranch[cur()];save();render()};
function anData(from,to){const R={};const row=k=>R[k]=R[k]||{inc:0,exp:0};
 for(const j of S.journals.filter(inS)){if(from&&j.date<from)continue;if(to&&j.date>to)continue;
  for(const l of j.lines){const ac=getById('accounts',l.acc);if(!ac||(ac.type!=='income'&&ac.type!=='expense'))continue;const r=row(l.an||'');if(ac.type==='income')r.inc=r2(r.inc+l.cr-l.dr);else r.exp=r2(r.exp+l.dr-l.cr)}}
 return Object.entries(R).map(([k,v])=>({id:k,...v,net:r2(v.inc-v.exp)})).sort((a,b)=>b.net-a.net)}
window.anSet=()=>{anFrom=$('#an_f').value;anTo=$('#an_t').value;render()};
window.anView=id=>{const L=[];for(const j of S.journals.filter(inS)){if(anFrom&&j.date<anFrom)continue;if(anTo&&j.date>anTo)continue;for(const l of j.lines){if((l.an||'')!==id)continue;const ac=getById('accounts',l.acc);if(!ac||(ac.type!=='income'&&ac.type!=='expense'))continue;L.push({j,l,ac})}}
 modal(`<h3>${esc(anName(id))}</h3><div class="tw"><table><tr><th>Date</th><th>Entry</th><th>Account</th><th class="ra">Amount</th></tr>${L.sort((a,b)=>b.j.date.localeCompare(a.j.date)).slice(0,200).map(x=>`<tr><td>${x.j.date}</td><td>${esc(x.j.no)} <span class="mu">${esc(x.j.ref||'')}</span></td><td>${esc(x.ac.id+' '+x.ac.name)}</td><td class="ra">${x.ac.type==='income'?'+':'-'}${money(Math.abs(x.l.cr-x.l.dr))}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">Nothing.</td></tr>'}</table></div><div class="ac"><button onclick="closeM()">Close</button></div>`,true)}
function anPage(){const D=anData(anFrom,anTo),t=D.reduce((a,x)=>({inc:a.inc+x.inc,exp:a.exp+x.exp}),{inc:0,exp:0});
 const dflt=(S.settings.anBranch||{})[cur()]||'';
 return `<div class="tb"><label>From <input id="an_f" type="date" value="${anFrom}"></label><label>To <input id="an_t" type="date" value="${anTo}"></label><button class="b2" onclick="anSet()">Show</button>${B('je.manual','<button onclick="anNew()">+ Analytic account</button>')}</div>
 <p class="mu">Tag an expense or a manual journal line with an analytic account to see profit by project, department or event. Entries with no tag are shown as "not tagged".</p>
 <div class="tw pn"><table><tr><th>Analytic account</th><th class="ra">Income</th><th class="ra">Expenses</th><th class="ra">Profit</th><th></th></tr>${D.map(x=>`<tr><td>${esc(anName(x.id))}</td><td class="ra">${money(x.inc)}</td><td class="ra">${money(x.exp)}</td><td class="ra ${x.net<0?'low':''}">${money(x.net)}</td><td class="ra"><button class="b2 sm" onclick="anView('${x.id}')">Lines</button></td></tr>`).join('')||'<tr><td colspan="5" class="mu">No income or expenses in this period.</td></tr>'}<tr><td><b>Total</b></td><td class="ra"><b>${money(r2(t.inc))}</b></td><td class="ra"><b>${money(r2(t.exp))}</b></td><td class="ra"><b>${money(r2(t.inc-t.exp))}</b></td><td></td></tr></table></div>
 <h4>Accounts</h4><div class="tw pn"><table><tr><th>Code</th><th>Name</th><th>Status</th><th></th></tr>${anList().map(a=>`<tr><td>${esc(a.code)}</td><td>${esc(a.name)}</td><td>${a.off?'Closed':'Active'}</td><td class="ra">${B('je.manual',`<button class="b2 sm" onclick="anNew('${a.id}')">Edit</button><button class="b2 sm" onclick="anDel('${a.id}')">Delete</button>`)}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">None yet.</td></tr>'}</table></div>
 ${can('je.manual')?`<p>Tag everything posted at this branch to: <select onchange="anBranch(this.value)">${anOpts().map(o=>`<option value="${o[0]}" ${o[0]===dflt?'selected':''}>${esc(o[1])}</option>`).join('')}</select><br><span class="mu">Income and expense lines that carry no tag of their own get this one, for example when each branch or outlet is its own cost centre.</span></p>`:''}`}

/* ============ helpdesk (customer tickets with response deadlines) ============ */
if(!COLL.includes('tickets'))COLL.push('tickets');
['manager','sales','sales_mgr','supervisor'].forEach(k=>{if(ROLES[k]&&!ROLES[k].p.includes('v:desk'))ROLES[k].p.push('v:desk','desk.edit')});
const TK_PRI=[['low','Low'],['normal','Normal'],['high','High'],['urgent','Urgent']],TK_ST=[['new','New'],['open','In progress'],['pending','Waiting for customer'],['solved','Solved'],['closed','Closed']];
const tkHrs=p=>{const h=(S.settings.slaHrs||{})[p];return h>0?h:({low:72,normal:24,high:8,urgent:2})[p]};
const tkDone=t=>t.status==='solved'||t.status==='closed';
const tkLate=t=>t.due&&(tkDone(t)?(t.solvedAt||0)>t.due:now()>t.due);
const tkLeft=t=>{const m=Math.round((t.due-now())/60000),a=Math.abs(m),s=a>=1440?Math.round(a/1440)+' d':a>=60?Math.floor(a/60)+' h '+(a%60)+' m':a+' m';return m<0?s+' overdue':s+' left'};
let tkFilter='open';
window.tkNew=()=>{if(!need('desk.edit'))return;openForm('New ticket',[{k:'title',label:'Subject'},{k:'descr',label:'What happened',type:'textarea'},{k:'custId',label:'Customer',type:'select',opts:[['','(not a customer on file)']].concat(S.partners.filter(x=>x.type!=='vendor'&&!x.del).map(x=>[x.id,x.name]))},{k:'ref',label:'Sale, invoice or delivery number (optional)'},{k:'priority',label:'Priority',type:'select',opts:TK_PRI,val:'normal'},{k:'asg',label:'Assign to',type:'select',opts:[['','(nobody yet)']].concat(S.users.filter(u=>u.active!==false).map(u=>[u.id,u.name])),val:U.id}],o=>{
  if(!String(o.title||'').trim())throw new Error('Write a subject.');const t0=now();
  const t={id:nid('TK'),no:nextNo('TKT'),title:o.title.trim(),descr:o.descr||'',custId:o.custId,ref:(o.ref||'').trim(),priority:o.priority,status:'new',asg:o.asg,branchId:cur(),t:t0,due:t0+tkHrs(o.priority)*3600000,notes:[{t:t0,by:U.name,txt:'Ticket opened'+(o.asg?' and assigned to '+userName(o.asg):'')}],by:U.id,u:now()};
  S.tickets.push(t);log('ticket opened',t.no+' '+t.title)},'Open ticket')};
window.tkView=id=>{const t=getById('tickets',id);if(!t)return;const c=t.custId?pn(t.custId):'';
 modal(`<h3>${esc(t.no)} · ${esc(t.title)}</h3><p>${c?'Customer: <b>'+esc(c)+'</b> · ':''}${t.ref?'Ref '+esc(t.ref)+' · ':''}${esc((TK_PRI.find(x=>x[0]===t.priority)||[])[1])} priority · <span class="${tkLate(t)?'low':''}">${tkDone(t)?(tkLate(t)?'Solved late':'Solved in time'):tkLeft(t)}</span></p>${t.descr?`<p>${esc(t.descr)}</p>`:''}
 <div class="fg"><label>Status<select id="tk_s" onchange="tkSet('${t.id}','status',this.value)">${TK_ST.map(s=>`<option value="${s[0]}" ${s[0]===t.status?'selected':''}>${s[1]}</option>`).join('')}</select></label><label>Priority<select onchange="tkSet('${t.id}','priority',this.value)">${TK_PRI.map(s=>`<option value="${s[0]}" ${s[0]===t.priority?'selected':''}>${s[1]}</option>`).join('')}</select></label><label>Assigned to<select onchange="tkSet('${t.id}','asg',this.value)"><option value="">(nobody)</option>${S.users.filter(u=>u.active!==false).map(u=>`<option value="${u.id}" ${u.id===t.asg?'selected':''}>${esc(u.name)}</option>`).join('')}</select></label></div>
 <div class="tw"><table>${t.notes.slice().reverse().map(n=>`<tr><td class="mu" style="white-space:nowrap">${new Date(n.t).toLocaleString()}</td><td><b>${esc(n.by)}</b>: ${esc(n.txt)}</td></tr>`).join('')}</table></div>
 <div class="tb"><input id="tk_n" placeholder="Add a note or reply" style="flex:1"><button onclick="tkNote('${t.id}')">Add</button></div><div class="ac"><button class="b2" onclick="closeM();render()">Close</button></div>`,true)};
window.tkNote=id=>{const t=getById('tickets',id),v=String($('#tk_n').value||'').trim();if(!t||!v)return;t.notes.push({t:now(),by:U.name,txt:v});touch(t);save();tkView(id)};
window.tkSet=(id,k,v)=>{if(!need('desk.edit'))return;const t=getById('tickets',id);if(!t||t[k]===v)return;const old=t[k];
 if(k==='priority'){t.priority=v;t.due=t.t+tkHrs(v)*3600000;t.notes.push({t:now(),by:U.name,txt:'Priority changed to '+v+'. New deadline set from when the ticket was opened.'})}
 else if(k==='asg'){t.asg=v;t.notes.push({t:now(),by:U.name,txt:'Assigned to '+(v?userName(v):'nobody')})}
 else{t.status=v;if(tkDone({status:v})){if(!t.solvedAt)t.solvedAt=now()}else delete t.solvedAt;t.notes.push({t:now(),by:U.name,txt:'Status: '+(TK_ST.find(s=>s[0]===v)||[])[1]+(v==='solved'&&t.due&&now()>t.due?' (after the deadline)':'')})}
 touch(t);log('ticket '+k,t.no+' '+old+' to '+v);save();tkView(id)};
window.tkSla=()=>{if(!need('desk.edit'))return;openForm('Response deadlines (hours)',TK_PRI.map(p=>({k:p[0],label:p[1],type:'number',val:tkHrs(p[0])})),o=>{const h={};for(const p of TK_PRI){if(!(o[p[0]]>0))throw new Error('Every deadline must be above 0 hours.');h[p[0]]=o[p[0]]}S.settings.slaHrs=h})};
function deskPage(){if(!can('v:desk'))return '<p class="mu">No permission.</p>';const all=(S.tickets||[]).filter(t=>!t.del);
 const F={open:t=>!tkDone(t),mine:t=>!tkDone(t)&&t.asg===U.id,late:t=>tkLate(t)&&!tkDone(t),solved:t=>tkDone(t),all:()=>true};const L=all.filter(F[tkFilter]||F.open).sort((a,b)=>(tkDone(a)-tkDone(b))||a.due-b.due);
 const n=k=>all.filter(F[k]).length;
 return `<h2>Helpdesk</h2>${ro()}<div class="tb">${B('desk.edit','<button onclick="tkNew()">+ Ticket</button><button class="b2" onclick="tkSla()">Deadlines</button>')}</div>
 <div class="tabs">${[['open','Open'],['mine','Mine'],['late','Overdue'],['solved','Solved'],['all','All']].map(t=>`<button class="${tkFilter===t[0]?'on':''}" onclick="tkFilter='${t[0]}';render()">${t[1]} (${n(t[0])})</button>`).join('')}</div>
 <div class="tw pn"><table><tr><th>No.</th><th>Subject</th><th>Customer</th><th>Priority</th><th>Status</th><th>Assigned</th><th>Deadline</th></tr>${L.map(t=>`<tr onclick="tkView('${t.id}')" style="cursor:pointer"><td>${esc(t.no)}</td><td>${esc(t.title)}</td><td>${esc(t.custId?pn(t.custId):'')}</td><td>${esc((TK_PRI.find(x=>x[0]===t.priority)||[])[1])}</td><td>${esc((TK_ST.find(x=>x[0]===t.status)||[])[1])}</td><td>${esc(userName(t.asg))}</td><td class="${tkLate(t)?'low':''}">${tkDone(t)?(tkLate(t)?'Solved late':'Solved in time'):tkLeft(t)}</td></tr>`).join('')||'<tr><td colspan="7" class="mu">No tickets here.</td></tr>'}</table></div>`}
