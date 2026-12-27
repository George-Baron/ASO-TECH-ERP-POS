/* ============ accounting ============ */
const bal=()=>{const m={};for(const j of S.journals)if(inS(j))for(const l of j.lines)m[l.acc]=(m[l.acc]||0)+l.dr-l.cr;return m};
const nat=(a,v)=>['asset','expense'].includes(a.type)?v:-v;
function acctForm(){if(!need('je.manual'))return;openForm('New account',[{k:'id',label:'Code'},{k:'name',label:'Name'},{k:'type',label:'Type',type:'select',opts:['asset','liability','equity','income','expense'].map(x=>[x,x])}],o=>{if(!o.id||!o.name)throw new Error('Code and name required');if(S.accounts.some(a=>a.id===o.id))throw new Error('Code exists');S.accounts.push({...o,u:now()})})}
function acctPage(){const tabs=[['journal','Journal'],['chart','Chart of accounts'],['tb','Trial balance'],['pl','Profit &amp; loss'],['bs','Balance sheet'],['ap','Payables'],['ar','Receivables'],['rec','Bank rec'],['age','Ageing'],['tax','Tax'],['bsd','Balance sheet at date'],['cf','Cash flow'],['cmp','Compare periods'],['stmt','Statements'],['exp','Expenses'],['led','Ledger'],['ana','Analytic'],['fx','Currencies'],['bud','Budgets'],['per','Periods'],['fa','Fixed assets']];
 const B_=bal(),A=S.accounts.slice().sort((a,b)=>a.id.localeCompare(b.id));let body='';
 if(acct==='journal')body=`<div class="tb">${B('je.manual','<button onclick="jeForm()">+ Manual entry</button>')}</div><div class="tw pn"><table><tr><th>No.</th><th>Date</th><th>Ref</th><th>Lines</th></tr>${S.journals.filter(inS).sort((a,b)=>b.t-a.t).slice(0,100).map(j=>`<tr><td>${j.no}</td><td>${j.date}</td><td>${esc(j.ref)}<br><span class="mu">${esc(j.memo)}</span></td><td>${j.lines.map(l=>`${l.acc} ${esc((getById('accounts',l.acc)||{}).name)}: ${l.dr?'Dr '+money(l.dr):'Cr '+money(l.cr)}`).join('<br>')}</td></tr>`).join('')}</table></div>`;
 if(acct==='chart')body=`<div class="tb">${B('je.manual','<button onclick="acctForm()">+ Account</button>')}</div><div class="tw pn"><table><tr><th>Code</th><th>Name</th><th>Type</th><th>Balance</th></tr>${A.map(a=>`<tr><td>${a.id}</td><td>${esc(a.name)}</td><td>${a.type}</td><td>${money(nat(a,B_[a.id]||0))}</td></tr>`).join('')}</table></div>`;
 if(acct==='tb'){let d=0,c=0;body=`<div class="tw pn"><table><tr><th>Account</th><th>Debit</th><th>Credit</th></tr>${A.map(a=>{const v=B_[a.id]||0;if(!v)return'';v>0?d+=v:c-=v;return`<tr><td>${a.id} ${esc(a.name)}</td><td>${v>0?money(v):''}</td><td>${v<0?money(-v):''}</td></tr>`}).join('')}<tr class="tot"><td>Total</td><td>${money(d)}</td><td>${money(c)}</td></tr></table></div>`}
 const sum=t=>A.filter(a=>a.type===t).reduce((s,a)=>s+nat(a,B_[a.id]||0),0);const sec=t=>A.filter(a=>a.type===t&&B_[a.id]).map(a=>`<tr><td>${esc(a.name)}</td><td class="ra">${money(nat(a,B_[a.id]))}</td></tr>`).join('');
 const profit=sum('income')-sum('expense');
 if(acct==='ana')body=anPage();
 if(acct==='pl')body=`<div class="tw pn"><table><tr><th colspan="2">Income (discounts and returns shown as negatives)</th></tr>${sec('income')}<tr class="tot"><td>Net income</td><td class="ra">${money(sum('income'))}</td></tr><tr><th colspan="2">Expenses</th></tr>${sec('expense')}<tr class="tot"><td>Total expenses</td><td class="ra">${money(sum('expense'))}</td></tr><tr class="tot"><td>Net profit</td><td class="ra">${money(profit)}</td></tr></table></div>`;
 if(acct==='bs')body=`<div class="tw pn"><table><tr><th colspan="2">Assets</th></tr>${sec('asset')}<tr class="tot"><td>Total assets</td><td class="ra">${money(sum('asset'))}</td></tr><tr><th colspan="2">Liabilities</th></tr>${sec('liability')}<tr class="tot"><td>Total liabilities</td><td class="ra">${money(sum('liability'))}</td></tr><tr><th colspan="2">Equity</th></tr>${sec('equity')}<tr><td>Current period profit</td><td class="ra">${money(profit)}</td></tr><tr class="tot"><td>Total equity</td><td class="ra">${money(sum('equity')+profit)}</td></tr></table></div>`;
 const dueRow=(kind,b,due,who)=>`<tr><td>${b.no}</td><td>${esc(who)}</td><td>${b.date}</td><td>${money(b.total)}</td><td>${due<0?'<span class="low">'+money(due)+' (refund due)</span>':money(due)}</td><td class="ra">${kind==='inv'?`<button class="b2 sm" onclick="printInv('${b.id}')">Print</button> `:''}${due!==0&&b.branchId===cur()?B('pay',`<button class="sm" onclick="payForm('${kind}','${b.id}')">${due<0?'Refund':kind==='bill'?'Pay':'Receive'}</button>`):due===0?'<span class="tag received">settled</span>':''}</td></tr>`;
 if(acct==='ap')body=`<div class="tw pn"><table><tr><th>Bill</th><th>Vendor</th><th>Date</th><th>Total</th><th>Outstanding</th><th></th></tr>${S.bills.filter(inS).map(b=>dueRow('bill',b,billDue(b),pn(b.vendorId))).join('')}</table></div>`;
 if(acct==='ar')body=`<div class="tw pn"><table><tr><th>Invoice</th><th>Customer</th><th>Date</th><th>Total</th><th>Outstanding</th><th></th></tr>${S.invoices.filter(inS).map(b=>dueRow('inv',b,invDue(b),pn(b.custId))).join('')}</table></div>`;
 if(AX[acct])body=AX[acct]();
 return `<h2>Accounting</h2>${ro()}<div class="tabs">${tabs.map(t=>`<button class="${acct===t[0]?'on':''}" onclick="acct='${t[0]}';render()">${t[1]}</button>`).join('')}</div>${body}`}

/* ============ accounting module: periods, FX, bank rec, ageing, tax, budgets, fixed assets ============ */
const AX={},AXS={asOf:'',plF:'',plT:'',bank:'',stDate:'',stBal:'',ticks:new Set(),agKind:'inv',agDetail:false,taxF:'',taxT:'',fy:0,budView:'vs',budThru:11,faThru:'',revDate:''};
Object.assign(AX,AXB);
function ax(k,v){AXS[k]=v;render()}
const liveRecs=()=>S.recs.filter(r=>!r.void),liveSt=()=>S.bstmt.filter(s=>!s.del);
const sg=(acc,v)=>({acc,dr:v>0?r2(v):0,cr:v<0?r2(-v):0});
const baseCode=()=>S.settings.baseCode||'NGN';
const isBase=c=>!c||c===baseCode();
const accOf=id=>getById('accounts',id)||{id,name:id,type:'asset'};
const accCur=id=>accOf(id).cur||baseCode();
const sortedAcc=()=>S.accounts.slice().sort((a,b)=>a.id.localeCompare(b.id));
const fxCodes=()=>[...new Set(S.fxrates.map(r=>r.code))].sort();
const fmtN=n=>(+n||0).toLocaleString(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});
const ymd=d=>d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0');
const dayDiff=(a,b)=>Math.round((new Date(b+'T12:00:00')-new Date(a+'T12:00:00'))/864e5);
const monthEnd=(y,m)=>ymd(new Date(y,m+1,0));
const inR=(d,f,t)=>(!f||d>=f)&&(!t||d<=t);
const dlCsv=(name,rows)=>dl(name,rows.map(r=>r.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(',')).join('\n'),'text/csv');
const accOptions=(skip)=>sortedAcc().filter(a=>a.id!==skip).map(a=>[a.id,a.id+' '+a.name]);
const payOpts=()=>[['1000','Cash'],['1010','Bank / transfer / card']].concat(S.accounts.filter(a=>a.bank&&!['1000','1010'].includes(a.id)&&isBase(a.cur)).map(a=>[a.id,a.name]));
function rateOf(code,date){if(isBase(code))return 1;const rs=S.fxrates.filter(r=>r.code===code).sort((a,b)=>a.date<b.date?-1:1);
 if(!rs.length)throw new Error('No exchange rate set for '+code+' (Accounting → Currencies)');let r=rs[0];for(const x of rs)if(x.date<=date)r=x;return r.rate}
const fm=(code,n)=>{if(isBase(code))return money(n);const r=S.fxrates.find(x=>x.code===code&&x.sym);return (r?r.sym:code+' ')+fmtN(n)};
function balR(f,t,o){o=o||{};const m={};for(const j of S.journals){if(!inS(j)||!inR(j.date,f,t)||(o.noClose&&j.closing))continue;for(const l of j.lines)m[l.acc]=(m[l.acc]||0)+l.dr-l.cr}return m}

/* post an entry written in one currency (foreign units) and convert to base; keeps foreign amounts on foreign-currency accounts */
function postFx(ref,memo,lines,code,rate,date){
 const L=lines.map(l=>{const ac=accCur(l.acc);
  if(isBase(code)&&!isBase(ac))throw new Error('Account '+l.acc+' holds '+ac+'. Post this entry in '+ac+'.');
  if(!isBase(code)&&!isBase(ac)&&ac!==code)throw new Error('Account '+l.acc+' holds '+ac+', not '+code+'.');
  const x={acc:l.acc,dr:r2((l.dr||0)*rate),cr:r2((l.cr||0)*rate)};if(l.an)x.an=l.an;if(!isBase(code)&&ac===code)x.fa=r2((l.dr||0)-(l.cr||0));return x});
 if(!isBase(code)){const fd=r2(lines.reduce((s,l)=>s+(l.dr||0),0)),fc=r2(lines.reduce((s,l)=>s+(l.cr||0),0));if(fd!==fc)throw new Error('Debits and credits must balance in '+code+'.');
  const diff=r2(L.reduce((s,l)=>s+l.dr-l.cr,0));
  if(diff&&Math.abs(diff)<=0.05){const dl_=L.filter(l=>l.dr),cl=L.filter(l=>l.cr);if(diff>0){if(dl_.length)dl_[dl_.length-1].dr=r2(dl_[dl_.length-1].dr-diff);else cl[0].cr=r2(cl[0].cr+diff)}else{if(cl.length)cl[cl.length-1].cr=r2(cl[cl.length-1].cr+diff);else dl_[0].dr=r2(dl_[0].dr-diff)}}}
 return je(ref,memo,L,{date,fx:isBase(code)?undefined:{code,rate}})}

/* ---------- manual journal (date + currency) ---------- */
function jeForm(){if(!need('je.manual'))return;const A=accOptions().map(a=>`<option value="${a[0]}">${esc(a[1])}</option>`).join('');
 const AN=anOpts().map(a=>`<option value="${a[0]}">${esc(a[1])}</option>`).join('');const row=`<tr><td><select class="ja">${A}</select></td><td><input class="jd" type="number" step="any"></td><td><input class="jc" type="number" step="any"></td><td><select class="jn">${AN}</select></td></tr>`;
 window._addJ=()=>$('#jl').insertAdjacentHTML('beforeend',row);
 window._jcur=()=>{const c=$('#jcu').value;$('#jr').value=isBase(c)?1:(()=>{try{return rateOf(c,$('#jdt').value||today())}catch(e){return ''}})();$('#jr').disabled=isBase(c)};
 window._okJ=()=>{try{const code=$('#jcu').value,date=$('#jdt').value||today(),rate=isBase(code)?1:+$('#jr').value;if(!(rate>0))throw new Error('Enter an exchange rate');
  const L=$$('#jl tr').map(t=>({acc:t.querySelector('.ja').value,dr:+t.querySelector('.jd').value||0,cr:+t.querySelector('.jc').value||0,an:t.querySelector('.jn').value})).filter(l=>l.dr||l.cr);
  if(!L.length)throw new Error('Add at least one line');
  postFx('Manual',($('#jm').value||'Manual entry')+(isBase(code)?'':' ('+code+' @ '+rate+')'),L,code,rate,date);log('manual journal',$('#jm').value);closeM();save();render()}catch(e){alert(e.message)}};
 modal(`<h3>Manual journal entry</h3><div class="fg"><label>Memo<input id="jm"></label><label>Date<input id="jdt" type="date" value="${today()}"></label><label>Currency<select id="jcu" onchange="_jcur()">${[baseCode()].concat(fxCodes()).map(c=>`<option>${esc(c)}</option>`).join('')}</select></label><label>Rate (${esc(baseCode())} per 1 unit)<input id="jr" type="number" step="any" value="1" disabled></label></div><div class="tw"><table><thead><tr><th>Account</th><th>Debit</th><th>Credit</th><th>Analytic</th></tr></thead><tbody id="jl">${row+row}</tbody></table></div><button class="b2 sm" onclick="_addJ()">+ Line</button><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_okJ()">Post</button></div>`,true)}

/* ---------- fiscal periods ---------- */
function chkPeriod(d){const p=S.periods.find(x=>x.status==='closed'&&d>=x.start&&d<=x.end);if(p)throw new Error('Period "'+p.name+'" is closed. Reopen it (Accounting → Periods) or post in an open period.')}
const fyOf=d=>{const m0=(S.settings.fyStart||1)-1,x=new Date(d+'T12:00:00');return x.getMonth()>=m0?x.getFullYear():x.getFullYear()-1};
const fyLabel=y=>(S.settings.fyStart||1)===1?'FY '+y:'FY '+y+'/'+String(y+1).slice(2);
function genYear(y){if(!need('period.close'))return;const m0=(S.settings.fyStart||1)-1;
 for(let i=0;i<12;i++){const d=new Date(y,m0+i,1),s=ymd(d),id='PD_'+s;if(!S.periods.some(p=>p.id===id))S.periods.push({id,name:d.toLocaleString(undefined,{month:'short',year:'numeric'}),start:s,end:monthEnd(d.getFullYear(),d.getMonth()),fy:y,status:'open',u:now()})}
 log('periods generated',fyLabel(y));save();render()}
function setFyStart(v){if(!need('period.close'))return;S.settings.fyStart=+v;save();render()}
function setPeriod(id,st){if(!need('period.close'))return;const p=S.periods.find(x=>x.id===id);
 if(st==='closed'){if(p.end>=today())return alert('Only periods that have ended can be closed.');
  const prev=S.periods.filter(x=>x.end<p.start&&x.status==='open');if(prev.length&&!confirm('Earlier periods are still open ('+prev.map(x=>x.name).join(', ')+'). Close this one anyway?'))return}
 p.status=st;p.by=U.name;touch(p);log('period '+st,p.name);save();render()}
function yearEnd(fy){if(!need('period.close'))return;const ps=S.periods.filter(p=>p.fy===fy);if(!ps.length)return;
 const start=ps.map(p=>p.start).sort()[0],end=ps.map(p=>p.end).sort().pop();
 if(end>=today())return alert('The year has not ended yet.');
 if(ps.every(p=>(p.ye||[]).includes(cur())))return alert('Year-end already posted for this branch.');
 const B_={};for(const j of S.journals)if(j.branchId===cur()&&!j.closing&&inR(j.date,start,end))for(const l of j.lines)B_[l.acc]=(B_[l.acc]||0)+l.dr-l.cr;
 const L=[];let net=0;for(const a of S.accounts)if(['income','expense'].includes(a.type)){const v=r2(B_[a.id]||0);if(v){L.push(sg(a.id,-v));net+=v}}
 net=r2(net);if(!L.length)return alert('No income or expenses to close in this year for this branch.');
 if(!confirm('Post year-end closing entry for '+fyLabel(fy)+'? Net '+(net<0?'profit ':'loss ')+money(Math.abs(net))+' moves to Retained Earnings (3100).'))return;
 try{L.push(sg('3100',net));je('YE-'+fy,'Year-end closing '+fyLabel(fy),L,{date:end,closing:true})}catch(e){return alert(e.message+'\n(The last period of the year must still be open when you post this.)')}
 ps.forEach(p=>{p.ye=(p.ye||[]).concat(cur());touch(p)});log('year-end',fyLabel(fy));save();render()}
AX.per=()=>{const cy=fyOf(today()),fys=[...new Set(S.periods.map(p=>p.fy))].sort(),mn=Array.from({length:12},(_,i)=>new Date(2000,i,1).toLocaleString(undefined,{month:'long'}));
 return `<div class="pn"><h3>Fiscal periods</h3><p class="mu">Closing a period locks it: nothing can be posted dated inside it (including manual entries and depreciation) until it is reopened. Only periods that have ended can be closed. Post the year-end closing entry <b>before</b> closing the last period of a year.</p>
 <div class="tb"><label style="display:flex;gap:6px;align-items:center">Fiscal year starts in<select style="width:auto" onchange="setFyStart(this.value)" ${can('period.close')?'':'disabled'}>${mn.map((m,i)=>`<option value="${i+1}" ${(S.settings.fyStart||1)===i+1?'selected':''}>${m}</option>`).join('')}</select></label>
 ${B('period.close',`<button onclick="genYear(${cy})">Generate ${fyLabel(cy)}</button><button class="b2" onclick="genYear(${cy-1})">${fyLabel(cy-1)}</button><button class="b2" onclick="genYear(${cy+1})">${fyLabel(cy+1)}</button>`)}</div></div>
 ${fys.map(fy=>{const ps=S.periods.filter(p=>p.fy===fy).sort((a,b)=>a.start<b.start?-1:1),ended=ps.every(p=>p.end<today()),done=ps.every(p=>(p.ye||[]).includes(cur()));
 return `<div class="pn"><div class="tb"><h3 style="margin:0">${fyLabel(fy)}</h3><span class="sp"></span>${done?'<span class="tag received">year-end posted</span>':ended?B('period.close',`<button class="b2 sm" onclick="yearEnd(${fy})">Post year-end closing entry</button>`):''}</div><div class="tw"><table><tr><th>Period</th><th>From</th><th>To</th><th>Status</th><th></th></tr>${ps.map(p=>`<tr><td>${esc(p.name)}</td><td>${p.start}</td><td>${p.end}</td><td><span class="tag ${p.status==='closed'?'expired':'received'}">${p.status}</span></td><td class="ra">${B('period.close',p.status==='closed'?`<button class="b2 sm" onclick="setPeriod('${p.id}','open')">Reopen</button>`:`<button class="sm" onclick="setPeriod('${p.id}','closed')">Close</button>`)}</td></tr>`).join('')}</table></div></div>`}).join('')||'<div class="pn mu">No periods yet. Generate a fiscal year above.</div>'}`};

/* ---------- profit & loss with date range ---------- */
AX.pl=()=>{const B_=balR(AXS.plF,AXS.plT,{noClose:true}),A=sortedAcc();const sum=t=>A.filter(a=>a.type===t).reduce((s,a)=>s+nat(a,B_[a.id]||0),0);
 const sec=t=>A.filter(a=>a.type===t&&B_[a.id]).map(a=>`<tr><td>${esc(a.name)}</td><td class="ra">${money(nat(a,B_[a.id]))}</td></tr>`).join('');
 window._plCsv=()=>dlCsv('profit-loss.csv',[['Account','Amount']].concat(A.filter(a=>['income','expense'].includes(a.type)&&B_[a.id]).map(a=>[a.name,nat(a,B_[a.id])]),[['Net profit',r2(sum('income')-sum('expense'))]]));
 return `<div class="tb"><label style="width:auto">From<input type="date" value="${AXS.plF}" onchange="ax('plF',this.value)"></label><label style="width:auto">To<input type="date" value="${AXS.plT}" onchange="ax('plT',this.value)"></label><button class="b2 sm" onclick="AXS.plF=AXS.plT='';render()">All time</button><button class="b2 sm" onclick="_plCsv()">Export CSV</button><span class="mu">Year-end closing entries are excluded.</span></div>
 <div class="tw pn"><table><tr><th colspan="2">Income (discounts and returns shown as negatives)</th></tr>${sec('income')}<tr class="tot"><td>Net income</td><td class="ra">${money(sum('income'))}</td></tr><tr><th colspan="2">Expenses</th></tr>${sec('expense')}<tr class="tot"><td>Total expenses</td><td class="ra">${money(sum('expense'))}</td></tr><tr class="tot"><td>Net profit</td><td class="ra">${money(sum('income')-sum('expense'))}</td></tr></table></div>`};

/* ---------- currencies ---------- */
function fxPos(date){const rows=[];for(const a of S.accounts){if(isBase(a.cur))continue;let F=0,G=0;
  for(const j of S.journals)if(j.branchId===cur()&&j.date<=date)for(const l of j.lines)if(l.acc===a.id){G+=l.dr-l.cr;F+=l.fa||0}
  let rate=0;try{rate=rateOf(a.cur,date)}catch(e){}F=r2(F);G=r2(G);const target=r2(F*rate);rows.push({a,F,G,rate,target,diff:rate?r2(target-G):0})}return rows}
function revalue(){if(!need('je.manual'))return;const date=AXS.revDate||today();if(date>today())return alert('Choose today or an earlier date.');
 const rows=fxPos(date);if(rows.some(r=>!r.rate))return alert('Add an exchange rate for every foreign currency first.');
 const L=[];rows.forEach(r=>{if(Math.abs(r.diff)>=0.01){const x=sg(r.a.id,r.diff);x.fa=0;L.push(x);L.push(sg('5400',-r.diff))}});
 if(!L.length)return alert('Nothing to revalue; carrying amounts already match the rates.');
 try{je('FX-REVAL','Revaluation of foreign-currency accounts at '+date,L,{date});log('fx revaluation',date);save();render()}catch(e){alert(e.message)}}
function rateForm(){if(!need('je.manual'))return;openForm('Exchange rate',[{k:'code',label:'Currency code (e.g. USD)'},{k:'sym',label:'Symbol (e.g. $)'},{k:'rate',label:'Rate: '+baseCode()+' per 1 unit',type:'number'},{k:'date',label:'Effective date',type:'date',val:today()}],o=>{
  o.code=o.code.trim().toUpperCase();if(!/^[A-Z]{3,5}$/.test(o.code))throw new Error('Enter a currency code like USD');if(o.code===baseCode())throw new Error('That is the base currency');if(!(o.rate>0))throw new Error('Rate must be above 0');
  const id='FX_'+o.code+'_'+o.date,ex=S.fxrates.find(x=>x.id===id);if(ex)Object.assign(ex,o,{u:now()});else S.fxrates.push({id,...o,u:now()});log('fx rate',o.code+' '+o.rate)})}
function baseForm(){if(!need('settings.edit'))return;openForm('Base currency',[{k:'code',label:'Base currency code (e.g. NGN)',val:baseCode()}],o=>{o.code=o.code.trim().toUpperCase();if(!/^[A-Z]{3,5}$/.test(o.code))throw new Error('Enter a currency code');if(S.fxrates.length||S.accounts.some(a=>a.cur))throw new Error('Cannot change after foreign currencies are in use');S.settings.baseCode=o.code})}
AX.fx=()=>{const d=AXS.revDate||today(),pos=fxPos(d);
 return `<div class="pn"><h3>Currencies &amp; exchange rates</h3><p class="mu">Base currency: <b>${esc(baseCode())}</b> (${esc(S.settings.currency)}). ${B('settings.edit','<a href="#" onclick="baseForm();return false">change code</a>')}. Create foreign-currency bank/cash accounts under <b>Bank rec → + Bank account</b>, then post entries in that currency with <b>Journal → + Manual entry</b>. Customer invoices, bills and POS stay in the base currency.</p>
 <div class="tb">${B('je.manual','<button onclick="rateForm()">+ Exchange rate</button>')}</div>
 <div class="tw"><table><tr><th>Currency</th><th>Symbol</th><th>Rate (${esc(baseCode())} per 1)</th><th>Effective</th></tr>${S.fxrates.slice().sort((a,b)=>a.code===b.code?(a.date<b.date?1:-1):a.code<b.code?-1:1).map(r=>`<tr><td>${esc(r.code)}</td><td>${esc(r.sym)}</td><td>${fmtN(r.rate)}</td><td>${r.date}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">No rates yet.</td></tr>'}</table></div></div>
 <div class="pn"><h3>Revaluation (unrealised FX gain / loss)</h3><p class="mu">Compares what each foreign-currency account is carried at with its foreign balance at the rate on the chosen date, and posts the difference to 5400 FX Gain / Loss. Safe to repeat: it only posts what is still missing. Uses this branch's entries.</p>
 <div class="tb"><label style="width:auto">As at<input type="date" value="${d}" onchange="ax('revDate',this.value)"></label>${B('je.manual','<button onclick="revalue()">Post revaluation</button>')}</div>
 <div class="tw"><table><tr><th>Account</th><th>Foreign balance</th><th>Rate</th><th>Carried (${esc(baseCode())})</th><th>At rate</th><th>Gain / (loss)</th></tr>${pos.map(r=>`<tr><td>${r.a.id} ${esc(r.a.name)}</td><td>${fm(r.a.cur,r.F)}</td><td>${r.rate?fmtN(r.rate):'<span class="low">missing</span>'}</td><td>${money(r.G)}</td><td>${money(r.target)}</td><td class="${r.diff<0?'low':''}">${money(r.diff)}</td></tr>`).join('')||'<tr><td colspan="6" class="mu">No foreign-currency accounts.</td></tr>'}</table></div></div>`};

/* ---------- bank reconciliation ---------- */
function parseCsv(t){const rows=[];let r=[],c='',q=false;for(let i=0;i<t.length;i++){const ch=t[i];if(q){if(ch==='"'){if(t[i+1]==='"'){c+='"';i++}else q=false}else c+=ch}else if(ch==='"')q=true;else if(ch===','){r.push(c);c=''}else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&t[i+1]==='\n')i++;r.push(c);c='';if(r.some(x=>x.trim()))rows.push(r);r=[]}else c+=ch}r.push(c);if(r.some(x=>x.trim()))rows.push(r);return rows}
function parseD(s){s=String(s||'').trim();let m=s.match(/^(\d{4})-(\d{2})-(\d{2})/);if(m)return m[1]+'-'+m[2]+'-'+m[3];m=s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{4})$/);if(m)return m[3]+'-'+m[2].padStart(2,'0')+'-'+m[1].padStart(2,'0');return ''}
function parseAmt(s){s=String(s||'').trim();if(!s)return 0;const neg=/^\(.*\)$/.test(s)||/^-/.test(s)||/cr$/i.test(s);const v=Math.abs(+s.replace(/[^0-9.]/g,'')||0);return neg?-v:v}
function glLines(a){const fx=!isBase(accCur(a)),out=[];for(const j of S.journals){if(!inS(j))continue;j.lines.forEach((l,i)=>{if(l.acc!==a)return;const amt=fx?(l.fa||0):l.dr-l.cr;if(Math.abs(amt)<0.005)return;out.push({key:j.id+'#'+i,date:j.date,ref:j.ref,memo:j.memo,amt:r2(amt)})})}return out}
function bankForm(){if(!need('je.manual'))return;let n=1011;while(S.accounts.some(a=>a.id===String(n)))n++;
 openForm('New bank / cash account',[{k:'id',label:'Account code',val:String(n)},{k:'name',label:'Name (e.g. GTB USD account)'},{k:'cur',label:'Currency',type:'select',opts:[[baseCode(),baseCode()+' (base)']].concat(fxCodes().map(c=>[c,c]))}],o=>{
  if(!o.id||!o.name)throw new Error('Code and name required');if(S.accounts.some(a=>a.id===o.id))throw new Error('Code exists');
  S.accounts.push({id:o.id,name:o.name,type:'asset',bank:true,cur:isBase(o.cur)?'':o.cur,u:now()});AXS.bank=o.id;AXS.ticks=new Set()})}
function recTick(k,on){const sl=liveSt().find(x=>x.key===k&&!x.rec);if(on)AXS.ticks.add(k);else{AXS.ticks.delete(k);if(sl){sl.key='';touch(sl)}}render()}
function recAuto(){const a=AXS.bank,sd=AXS.stDate||today(),cl=new Set();liveRecs().forEach(r=>r.keys.forEach(k=>cl.add(k)));
 const pool=glLines(a).filter(x=>!cl.has(x.key)&&x.date<=addDays(sd,7)&&!liveSt().some(s=>s.key===x.key));let n=0;
 liveSt().filter(s=>s.acc===a&&!s.rec&&!s.key&&s.date<=sd).sort((x,y)=>x.date<y.date?-1:1).forEach(s=>{
  const c=pool.filter(g=>Math.abs(g.amt-s.amt)<0.005&&Math.abs(dayDiff(g.date,s.date))<=7).sort((x,y)=>Math.abs(dayDiff(x.date,s.date))-Math.abs(dayDiff(y.date,s.date)))[0];
  if(c){s.key=c.key;touch(s);AXS.ticks.add(c.key);pool.splice(pool.indexOf(c),1);n++}});
 save();render();if(!n)alert('No new matches found (same amount within 7 days).')}
function recFinish(){if(!need('je.manual'))return;const a=AXS.bank,keys=[...AXS.ticks];if(!keys.length)return alert('Tick the items that appear on the statement.');
 {const cl=new Set();liveRecs().forEach(r=>r.keys.forEach(k=>cl.add(k)));const g=glLines(a),cb=r2(g.filter(x=>cl.has(x.key)).reduce((t,x)=>t+x.amt,0)),tk=r2(g.filter(x=>keys.includes(x.key)).reduce((t,x)=>t+x.amt,0));if(Math.abs(r2((+AXS.stBal||0)-cb-tk))>=0.005)return alert('The difference to the statement is not zero, so this cannot be finished yet.')}
 const rec={id:nid('RC'),no:nextNo('REC'),acc:a,date:AXS.stDate||today(),endBal:r2(+AXS.stBal||0),keys,branchId:cur(),by:U.name,t:now(),u:now()};S.recs.push(rec);
 liveSt().forEach(s=>{if(s.key&&keys.includes(s.key)&&!s.rec){s.rec=rec.id;touch(s)}});AXS.ticks=new Set();AXS.stBal='';log('reconciliation',rec.no+' '+a);save();render()}
function recUndo(id){if(!need('je.manual'))return;const r=S.recs.find(x=>x.id===id),later=liveRecs().some(x=>x.acc===r.acc&&x.t>r.t);if(later)return alert('Undo the most recent reconciliation first.');
 if(!confirm('Undo reconciliation '+r.no+'? Its items become unreconciled again.'))return;S.bstmt.forEach(s=>{if(s.rec===id){s.rec='';touch(s)}});r.void=true;touch(r);log('reconciliation undone',r.no);save();render()}
function stForm(){if(!need('je.manual'))return;openForm('Statement line',[{k:'date',label:'Date',type:'date',val:today()},{k:'desc',label:'Description'},{k:'amt',label:'Amount (deposit +, withdrawal −)',type:'number'}],o=>{if(!o.amt)throw new Error('Enter an amount');S.bstmt.push({id:nid('BS'),acc:AXS.bank,date:o.date,desc:o.desc,amt:r2(o.amt),key:'',rec:'',branchId:cur(),u:now()})})}
function stImport(){if(!need('je.manual'))return;const i=document.createElement('input');i.type='file';i.accept='.csv,.txt';i.onchange=async()=>{try{
  const rows=parseCsv(await i.files[0].text());if(rows.length<2)throw new Error('The file has no rows');const h=rows[0].map(x=>x.trim().toLowerCase());
  const ci=(...n)=>h.findIndex(x=>n.some(y=>x.includes(y)));const cd=ci('date'),cs=ci('desc','narr','detail','particular','memo'),cdep=ci('deposit','credit'),cwd=ci('withdraw','debit'),ca=ci('amount');
  if(cd<0||(ca<0&&cdep<0&&cwd<0))throw new Error('Need a header row with Date and Amount (or Deposit/Withdrawal) columns');
  let add=0,dup=0,bad=0;rows.slice(1).forEach(r=>{const date=parseD(r[cd]);const amt=r2(ca>=0&&cdep<0&&cwd<0?parseAmt(r[ca]):parseAmt(r[cdep])-Math.abs(parseAmt(r[cwd])));if(!date||!amt){bad++;return}
   const desc=cs>=0?r[cs].trim():'';if(liveSt().some(s=>s.acc===AXS.bank&&s.date===date&&s.amt===amt&&s.desc===desc)){dup++;return}
   S.bstmt.push({id:nid('BS'),acc:AXS.bank,date,desc,amt,key:'',rec:'',branchId:cur(),u:now()});add++});
  save();render();alert(`Imported ${add} line(s). Skipped ${dup} duplicate(s) and ${bad} unreadable row(s).`)}catch(e){alert('Import failed: '+e.message)}};i.click()}
function stDel(id){if(!need('je.manual'))return;const s=S.bstmt.find(x=>x.id===id);if(s.rec)return;if(s.key)AXS.ticks.delete(s.key);s.del=true;s.key='';touch(s);save();render()}
function stPost(id){if(!need('je.manual'))return;const s=S.bstmt.find(x=>x.id===id),cc=accCur(s.acc);
 openForm('Post entry for statement line',[{k:'acc',label:'Other side of the entry (e.g. bank charges, interest income, customer receipt)',type:'select',opts:accOptions(s.acc),val:s.amt<0?'6300':'1100'},{k:'memo',label:'Memo',val:s.desc}],o=>{
  const a=Math.abs(s.amt),rate=rateOf(cc,s.date),L=s.amt>0?[{acc:s.acc,dr:a},{acc:o.acc,cr:a}]:[{acc:o.acc,dr:a},{acc:s.acc,cr:a}];
  const j=postFx('Bank '+s.date,o.memo||'Bank entry',L,cc,rate,s.date);if(!j)return;const k=j.id+'#'+j.lines.findIndex(l=>l.acc===s.acc);s.key=k;touch(s);AXS.ticks.add(k);log('bank entry',s.desc+' '+s.amt)},'Post & match')}
AX.rec=()=>{const banks=S.accounts.filter(a=>a.bank).sort((a,b)=>a.id.localeCompare(b.id));
 if(!banks.length)return `<div class="pn">No bank accounts yet. ${B('je.manual','<button onclick="bankForm()">+ Bank account</button>')}</div>`;
 if(!banks.some(b=>b.id===AXS.bank)){AXS.bank=banks[0].id;AXS.ticks=new Set()}
 const a=AXS.bank,cc=accCur(a),f=n=>fm(cc,n),sd=AXS.stDate||today(),cl=new Set();liveRecs().forEach(r=>r.keys.forEach(k=>cl.add(k)));
 const gl=glLines(a),book=r2(gl.reduce((s,x)=>s+x.amt,0)),clBal=r2(gl.filter(x=>cl.has(x.key)).reduce((s,x)=>s+x.amt,0));
 const list=gl.filter(x=>!cl.has(x.key)&&x.date<=sd).sort((x,y)=>x.date<y.date?-1:x.date>y.date?1:0);
 [...AXS.ticks].forEach(k=>{if(!list.some(x=>x.key===k))AXS.ticks.delete(k)});
 const tk=r2(list.filter(x=>AXS.ticks.has(x.key)).reduce((s,x)=>s+x.amt,0)),end=r2(+AXS.stBal||0),calc=r2(clBal+tk),diff=r2(end-calc),ok=Math.abs(diff)<0.005&&AXS.ticks.size>0;
 const sl=liveSt().filter(s=>s.acc===a&&!s.rec).sort((x,y)=>x.date<y.date?-1:1),recs=liveRecs().filter(r=>r.acc===a).sort((x,y)=>y.t-x.t);
 return `<div class="pn"><div class="tb"><label style="width:auto">Account<select onchange="AXS.bank=this.value;AXS.ticks=new Set();render()">${banks.map(b=>`<option value="${b.id}" ${b.id===a?'selected':''}>${b.id} ${esc(b.name)}${isBase(b.cur)?'':' ('+esc(b.cur)+')'}</option>`).join('')}</select></label>
 <label style="width:auto">Statement date<input type="date" value="${sd}" onchange="ax('stDate',this.value)"></label><label style="width:auto">Statement ending balance (${esc(cc)})<input type="number" step="any" value="${AXS.stBal}" onchange="ax('stBal',this.value)"></label><span class="sp"></span>${B('je.manual','<button class="b2 sm" onclick="bankForm()">+ Bank account</button>')}</div>
 <div class="cards"><div class="card"><small>Book balance</small><b>${f(book)}</b></div><div class="card"><small>Already reconciled</small><b>${f(clBal)}</b></div><div class="card"><small>Ticked now</small><b>${f(tk)}</b></div><div class="card"><small>Difference to statement</small><b class="${ok?'':'low'}">${f(diff)}</b></div></div>
 <h4>Ledger items not yet reconciled (up to statement date)</h4><div class="tw"><table><tr><th></th><th>Date</th><th>Ref</th><th>Memo</th><th class="ra">Amount</th></tr>${list.map(x=>`<tr><td><input type="checkbox" style="width:auto" ${AXS.ticks.has(x.key)?'checked':''} onchange="recTick('${x.key}',this.checked)"></td><td>${x.date}</td><td>${esc(x.ref)}</td><td>${esc(x.memo)}</td><td class="ra ${x.amt<0?'low':''}">${f(x.amt)}</td></tr>`).join('')||'<tr><td colspan="5" class="mu">Nothing outstanding.</td></tr>'}</table></div>
 <div class="ac">${B('je.manual',`<button class="b2" onclick="recAuto()">Auto-match with statement lines</button><button ${ok?'':'disabled style="opacity:.5"'} onclick="recFinish()">Finish reconciliation</button>`)}</div><p class="mu">Finish is available when the difference is zero.</p></div>
 <div class="pn"><div class="tb"><h3 style="margin:0">Bank statement lines</h3><span class="sp"></span>${B('je.manual','<button class="b2 sm" onclick="stImport()">Import CSV</button><button class="b2 sm" onclick="stForm()">+ Line</button>')}</div><p class="mu">CSV needs a header row with Date, Description and Amount (or Deposit / Withdrawal) columns. Lines the bank charged that are not in your books can be posted straight from here.</p>
 <div class="tw"><table><tr><th>Date</th><th>Description</th><th class="ra">Amount</th><th>Status</th><th></th></tr>${sl.map(s=>`<tr><td>${s.date}</td><td>${esc(s.desc)}</td><td class="ra ${s.amt<0?'low':''}">${f(s.amt)}</td><td>${s.key?'<span class="tag partial">matched</span>':'<span class="tag">unmatched</span>'}</td><td class="ra">${B('je.manual',`${s.key?'':`<button class="sm" onclick="stPost('${s.id}')">Post entry</button> `}<button class="b2 sm" onclick="stDel('${s.id}')">×</button>`)}</td></tr>`).join('')||'<tr><td colspan="5" class="mu">No open statement lines.</td></tr>'}</table></div></div>
 <div class="pn"><h3>Past reconciliations</h3><div class="tw"><table><tr><th>No.</th><th>Statement date</th><th class="ra">Ending balance</th><th>Items</th><th>By</th><th></th></tr>${recs.map((r,i)=>`<tr><td>${r.no}</td><td>${r.date}</td><td class="ra">${f(r.endBal)}</td><td>${r.keys.length}</td><td>${esc(r.by)}</td><td class="ra">${i===0?B('je.manual',`<button class="b2 sm" onclick="recUndo('${r.id}')">Undo</button>`):''}</td></tr>`).join('')||'<tr><td colspan="6" class="mu">None yet.</td></tr>'}</table></div></div>`};

/* ---------- ageing ---------- */
const AGE=['Current','1–30','31–60','61–90','90+'];
function ageRows(kind,asOf){const docs=kind==='inv'?S.invoices:S.bills,out=[];
 for(const d of docs){if(!inS(d)||d.date>asOf)continue;
  const pd=S.payments.filter(p=>p.kind===kind&&p.doc===d.id&&p.date<=asOf).reduce((s,p)=>s+p.amt,0),cr=S.returns.filter(r=>r.docKind===kind&&r.docId===d.id&&(r.date||'')<=asOf).reduce((s,r)=>s+r.credit,0);
  const due=r2(d.total-cr-pd);if(Math.abs(due)<0.005)continue;const pid=kind==='inv'?d.custId:d.vendorId,p=getById('partners',pid)||{},terms=p.terms>0?p.terms:(S.settings.termsDays||0);
  const dueDate=addDays(d.date,terms),days=dayDiff(dueDate,asOf),b=days<=0?0:days<=30?1:days<=60?2:days<=90?3:4;out.push({pid,name:pn(pid),no:d.no,date:d.date,dueDate,due,days,b})}
 return out}
AX.age=()=>{const kind=AXS.agKind,asOf=AXS.asOf||today(),rows=ageRows(kind,asOf),by={};
 rows.forEach(r=>{const x=by[r.pid]=by[r.pid]||{name:r.name,b:[0,0,0,0,0],t:0};x.b[r.b]=r2(x.b[r.b]+r.due);x.t=r2(x.t+r.due)});
 const list=Object.values(by).sort((a,b)=>b.t-a.t),T=[0,0,0,0,0];list.forEach(x=>x.b.forEach((v,i)=>T[i]=r2(T[i]+v)));
 window._agCsv=()=>dlCsv((kind==='inv'?'receivables':'payables')+'-ageing-'+asOf+'.csv',[['Name','Document','Date','Due date','Days overdue','Outstanding','Bucket']].concat(rows.map(r=>[r.name,r.no,r.date,r.dueDate,Math.max(0,r.days),r.due,AGE[r.b]])));
 return `<div class="pn"><div class="tb"><div class="tabs" style="margin:0"><button class="${kind==='inv'?'on':''}" onclick="ax('agKind','inv')">Receivables (customers)</button><button class="${kind==='bill'?'on':''}" onclick="ax('agKind','bill')">Payables (vendors)</button></div>
 <label style="width:auto">As at<input type="date" value="${asOf}" onchange="ax('asOf',this.value)"></label><label style="width:auto">Default terms (days)<input type="number" value="${S.settings.termsDays||0}" style="width:90px" onchange="S.settings.termsDays=+this.value||0;save();render()"></label><label style="display:flex;gap:6px;align-items:center;width:auto"><input type="checkbox" style="width:auto" ${AXS.agDetail?'checked':''} onchange="ax('agDetail',this.checked)">Show documents</label><button class="b2 sm" onclick="_agCsv()">Export CSV</button></div>
 <p class="mu">Due date = document date + the contact's payment terms (set per contact; blank uses the default). Positions are as at the chosen date, using payments and credits dated on or before it.</p>
 <div class="tw"><table><tr><th>${kind==='inv'?'Customer':'Vendor'}</th>${AGE.map(a=>`<th class="ra">${a}</th>`).join('')}<th class="ra">Total</th></tr>${list.map(x=>`<tr><td>${esc(x.name)}</td>${x.b.map(v=>`<td class="ra">${v?money(v):''}</td>`).join('')}<td class="ra"><b>${money(x.t)}</b></td></tr>`).join('')||`<tr><td colspan="7" class="mu">Nothing outstanding.</td></tr>`}<tr class="tot"><td>Total</td>${T.map(v=>`<td class="ra">${money(v)}</td>`).join('')}<td class="ra">${money(T.reduce((s,v)=>s+v,0))}</td></tr></table></div></div>
 ${AXS.agDetail?`<div class="pn tw"><table><tr><th>Name</th><th>Document</th><th>Date</th><th>Due</th><th>Days overdue</th><th>Bucket</th><th class="ra">Outstanding</th></tr>${rows.sort((a,b)=>b.days-a.days).map(r=>`<tr><td>${esc(r.name)}</td><td>${r.no}</td><td>${r.date}</td><td>${r.dueDate}</td><td>${Math.max(0,r.days)}</td><td>${AGE[r.b]}</td><td class="ra">${money(r.due)}</td></tr>`).join('')}</table></div>`:''}`};

/* ---------- tax (VAT) ---------- */
function vatBal(to){let o=0,i=0;for(const j of S.journals)if(j.branchId===cur()&&j.date<=to)for(const l of j.lines){if(l.acc==='2200')o+=l.cr-l.dr;if(l.acc==='1300')i+=l.dr-l.cr}return[r2(o),r2(i)]}
function vatSettle(){if(!need('je.manual'))return;const to=AXS.taxT;if(!to||to>today())return alert('Set the "To" date (today or earlier) for the return you are settling.');
 const[o,i]=vatBal(to),net=r2(o-i);if(!o&&!i)return alert('No VAT balances to settle.');
 openForm('Settle VAT to '+to,[{k:'acc',label:net>=0?'Paid from':'Refund received into',type:'select',opts:payOpts(),val:'1010'}],x=>{
  const L=[sg('2200',o),sg('1300',-i),sg(x.acc,-net)];je('VAT-'+to,'VAT settlement to '+to+' (this branch)',L,{date:to});log('vat settled',to+' '+net)},'Post settlement')}
AX.tax=()=>{const f=AXS.taxF,t=AXS.taxT,B_=balR(f,t,{noClose:true});const out=r2(-(B_['2200']||0)),inn=r2(B_['1300']||0),net=r2(out-inn);
 const sales=r2(-((B_['4000']||0)+(B_['4010']||0)+(B_['4020']||0))),purch=r2(S.bills.filter(b=>inS(b)&&inR(b.date,f,t)).reduce((s,b)=>s+(b.net||0),0)-S.returns.filter(r=>r.kind==='vend'&&inS(r)&&inR(r.date,f,t)).reduce((s,r)=>s+(r.net||0),0));
 const led=[];for(const j of S.journals){if(!inS(j)||j.closing||!inR(j.date,f,t))continue;j.lines.forEach(l=>{if(l.acc==='2200'||l.acc==='1300')led.push({d:j.date,no:j.no,ref:j.ref,memo:j.memo,o:l.acc==='2200'?l.cr-l.dr:0,i:l.acc==='1300'?l.dr-l.cr:0})})}led.sort((a,b)=>a.d<b.d?-1:1);
 window._taxCsv=()=>dlCsv('vat-report.csv',[['Date','Entry','Ref','Memo','Output VAT','Input VAT']].concat(led.map(x=>[x.d,x.no,x.ref,x.memo,r2(x.o),r2(x.i)]),[['','','','Totals',out,inn],['','','','Net VAT '+(net>=0?'payable':'refundable'),net,'']]));
 const pcs=S.periods.slice().sort((a,b)=>a.start<b.start?-1:1);
 return `<div class="pn"><h3>VAT return</h3><div class="tb"><label style="width:auto">From<input type="date" value="${f}" onchange="ax('taxF',this.value)"></label><label style="width:auto">To<input type="date" value="${t}" onchange="ax('taxT',this.value)"></label>
 ${pcs.length?`<label style="width:auto">Period<select onchange="const p=S.periods.find(x=>x.id===this.value);if(p){AXS.taxF=p.start;AXS.taxT=p.end}render()"><option value="">Pick…</option>${pcs.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join('')}</select></label>`:''}<button class="b2 sm" onclick="_taxCsv()">Export CSV</button><button class="b2 sm" onclick="printDoc(document.getElementById('taxp').innerHTML)">Print</button>${B('je.manual','<button class="b2 sm" onclick="vatSettle()">Settle VAT…</button>')}</div>
 <div id="taxp"><div class="cards"><div class="card"><small>Taxable sales (net of discounts &amp; returns)</small><b>${money(sales)}</b></div><div class="card"><small>Output VAT (on sales)</small><b>${money(out)}</b></div><div class="card"><small>Taxable purchases (bills)</small><b>${money(purch)}</b></div><div class="card"><small>Input VAT (recoverable)</small><b>${money(inn)}</b></div><div class="card"><small>${net>=0?'Net VAT payable':'Net VAT refundable'}</small><b class="${net>0?'low':''}">${money(Math.abs(net))}</b></div></div>
 <div class="tw"><table><tr><th>Date</th><th>Entry</th><th>Description</th><th class="ra">Output VAT</th><th class="ra">Input VAT</th></tr>${led.map(x=>`<tr><td>${x.d}</td><td>${x.no}</td><td>${esc(x.ref)} <span class="mu">${esc(x.memo)}</span></td><td class="ra">${x.o?money(x.o):''}</td><td class="ra">${x.i?money(x.i):''}</td></tr>`).join('')||'<tr><td colspan="5" class="mu">No VAT entries in this range.</td></tr>'}<tr class="tot"><td colspan="3">Totals</td><td class="ra">${money(out)}</td><td class="ra">${money(inn)}</td></tr></table></div></div>
 <p class="mu">Figures come straight from the VAT Output (2200) and VAT Input (1300) ledgers, so returns and corrections are included. "Settle VAT" clears both accounts for this branch up to the To date against cash or bank.</p></div>`};

/* ---------- budgets ---------- */
function budRows(fy){return S.budgets.filter(b=>b.fy===fy)}
function budSave(fy){if(!need('je.manual'))return;for(const a of S.accounts){if(!['income','expense'].includes(a.type))continue;const m=Array.from({length:12},(_,i)=>{const e=$('#bg_'+a.id+'_'+i);return e?r2(+e.value||0):0}),id='BG_'+fy+'_'+a.id,ex=S.budgets.find(x=>x.id===id);
  if(ex){ex.m=m;touch(ex)}else if(m.some(v=>v))S.budgets.push({id,fy,acc:a.id,m,u:now()})}
 log('budget saved',fyLabel(fy));save();alert('Budget saved.');render()}
function budFill(id){const v=+prompt('Annual amount to spread evenly over 12 months')||0;if(!v)return;const m=r2(v/12);for(let i=0;i<12;i++)$('#bg_'+id+'_'+i).value=i===11?r2(v-m*11):m}
AX.bud=()=>{const fy=AXS.fy||fyOf(today()),m0=(S.settings.fyStart||1)-1,view=AXS.budView,A=sortedAcc().filter(a=>['income','expense'].includes(a.type)),bm=Array.from({length:12},(_,i)=>new Date(fy,m0+i,1).toLocaleString(undefined,{month:'short'}));
 const bud=id=>(S.budgets.find(x=>x.id==='BG_'+fy+'_'+id)||{m:Array(12).fill(0)}).m;
 const head=`<div class="tb"><label style="width:auto">Year starting<input type="number" value="${fy}" style="width:100px" onchange="ax('fy',+this.value)"></label><span class="mu">${fyLabel(fy)}</span><div class="tabs" style="margin:0"><button class="${view==='vs'?'on':''}" onclick="ax('budView','vs')">Budget vs actual</button><button class="${view==='edit'?'on':''}" onclick="ax('budView','edit')">Edit budget</button></div></div>`;
 if(view==='edit')return `<div class="pn">${head}<p class="mu">Enter monthly amounts as positive numbers for both income and expenses (amount planned). Use ⇢ to spread an annual figure.</p><div class="tw"><table><tr><th>Account</th>${bm.map(m=>`<th>${m}</th>`).join('')}<th></th></tr>${A.map(a=>`<tr><td style="white-space:nowrap">${a.id} ${esc(a.name)}</td>${bud(a.id).map((v,i)=>`<td><input class="dn" id="bg_${a.id}_${i}" type="number" step="any" value="${v||''}" ${can('je.manual')?'':'disabled'}></td>`).join('')}<td><button class="b2 sm" title="Spread annual amount" onclick="budFill('${a.id}')">⇢</button></td></tr>`).join('')}</table></div><div class="ac">${B('je.manual',`<button onclick="budSave(${fy})">Save budget</button>`)}</div></div>`;
 const thru=Math.min(11,+AXS.budThru||0),from=ymd(new Date(fy,m0,1)),to=monthEnd(fy,m0+thru),B_=balR(from,to,{noClose:true});
 const rows=A.map(a=>{const bg=r2(bud(a.id).slice(0,thru+1).reduce((s,v)=>s+v,0)),ac=r2(nat(a,B_[a.id]||0)),v=a.type==='income'?r2(ac-bg):r2(bg-ac);return{a,bg,ac,v,p:bg?Math.round(ac/bg*100):null}}).filter(r=>r.bg||r.ac);
 const tot=t=>{const rs=rows.filter(r=>r.a.type===t);return{bg:r2(rs.reduce((s,r)=>s+r.bg,0)),ac:r2(rs.reduce((s,r)=>s+r.ac,0))}},ti=tot('income'),te=tot('expense');
 window._budCsv=()=>dlCsv('budget-vs-actual-'+fy+'.csv',[['Account','Type','Budget','Actual','Favourable/(Unfavourable)','% of budget']].concat(rows.map(r=>[r.a.name,r.a.type,r.bg,r.ac,r.v,r.p??''])));
 const tr=r=>`<tr><td>${r.a.id} ${esc(r.a.name)}</td><td class="ra">${money(r.bg)}</td><td class="ra">${money(r.ac)}</td><td class="ra ${r.v<0?'low':''}">${money(r.v)}</td><td class="ra">${r.p===null?'–':r.p+'%'}</td></tr>`;
 return `<div class="pn">${head}<div class="tb"><label style="width:auto">Through<select onchange="ax('budThru',+this.value)" style="width:auto">${bm.map((m,i)=>`<option value="${i}" ${i===thru?'selected':''}>${m}</option>`).join('')}</select></label><span class="mu">${from} to ${to}</span><button class="b2 sm" onclick="_budCsv()">Export CSV</button></div>
 <div class="tw"><table><tr><th>Account</th><th class="ra">Budget</th><th class="ra">Actual</th><th class="ra">Favourable / (unfav.)</th><th class="ra">% used</th></tr><tr><th colspan="5">Income</th></tr>${rows.filter(r=>r.a.type==='income').map(tr).join('')}<tr class="tot"><td>Total income</td><td class="ra">${money(ti.bg)}</td><td class="ra">${money(ti.ac)}</td><td class="ra">${money(ti.ac-ti.bg)}</td><td></td></tr><tr><th colspan="5">Expenses</th></tr>${rows.filter(r=>r.a.type==='expense').map(tr).join('')}<tr class="tot"><td>Total expenses</td><td class="ra">${money(te.bg)}</td><td class="ra">${money(te.ac)}</td><td class="ra">${money(te.bg-te.ac)}</td><td></td></tr><tr class="tot"><td>Net profit</td><td class="ra">${money(ti.bg-te.bg)}</td><td class="ra">${money(ti.ac-te.ac)}</td><td class="ra">${money((ti.ac-te.ac)-(ti.bg-te.bg))}</td><td></td></tr></table></div>${rows.length?'':'<p class="mu">No budget or activity for this range. Use Edit budget to set one.</p>'}</div>`};

/* ---------- fixed assets & depreciation ---------- */
function depPlan(a,maxM){const out=[];if(a.status==='disposed'){let acc=0;(a.dep||[]).slice().sort((x,y)=>x.ym<y.ym?-1:1).forEach(d=>{acc=r2(acc+d.amt);out.push({ym:d.ym,amt:d.amt,acc,nbv:r2(a.cost-acc),posted:true})});return out}
 let acc=0,y=+a.date.slice(0,4),m=+a.date.slice(5,7)-1,k=0;const base=r2(a.cost-a.salvage);
 while(k<maxM){const ym=y+'-'+String(m+1).padStart(2,'0');let amt;
  if(a.method==='db'){const nbv=a.cost-acc;amt=Math.min(r2(nbv*a.rate/1200),r2(nbv-a.salvage))}else amt=k>=a.life?0:k===a.life-1?r2(base-acc):Math.min(r2(base/a.life),r2(base-acc));
  const done=(a.dep||[]).find(x=>x.ym===ym);if(amt<=0.004&&!done)break;if(done)amt=done.amt;
  acc=r2(acc+amt);out.push({ym,amt,acc,nbv:r2(a.cost-acc),posted:!!done});m++;if(m>11){m=0;y++}k++}
 return out}
const accumOf=a=>r2((a.dep||[]).reduce((s,d)=>s+d.amt,0));
function postDep(through,only){const byM={};
 S.fassets.filter(a=>a.branchId===cur()&&a.status==='active'&&(!only||a.id===only)).forEach(a=>depPlan(a,720).forEach(p=>{if(!p.posted&&p.ym<=through)(byM[p.ym]=byM[p.ym]||[]).push({a,amt:p.amt})}));
 let n=0,tot=0;for(const ym of Object.keys(byM).sort()){const tl=r2(byM[ym].reduce((s,x)=>s+x.amt,0)),y=+ym.slice(0,4),m=+ym.slice(5)-1;
  try{const j=je('DEP-'+ym,'Depreciation '+ym,[{acc:'6100',dr:tl},{acc:'1510',cr:tl}],{date:monthEnd(y,m)});byM[ym].forEach(x=>{(x.a.dep=x.a.dep||[]).push({ym,amt:x.amt,jid:j.id});touch(x.a)});n++;tot=r2(tot+tl)}
  catch(e){save();throw new Error(e.message+' ('+n+' month(s) were posted before stopping.)')}}
 return{n,tot}}
function runDep(){if(!need('je.manual'))return;const thru=AXS.faThru||today().slice(0,7);if(thru>today().slice(0,7))return alert('Choose the current month or earlier.');
 try{const r=postDep(thru);log('depreciation',thru+' '+r.tot);save();render();alert(r.n?'Posted depreciation for '+r.n+' month(s), total '+money(r.tot)+'.':'Nothing to post up to '+thru+'.')}catch(e){save();render();alert(e.message)}}
const FA_SRC=()=>[['','Do not post (already on the books)'],['1010','Paid from Bank'],['1000','Paid from Cash'],['2100','On credit (Accounts Payable)'],['3000','Contributed by owner']];
function assetForm(id){if(!need('je.manual'))return;const a=S.fassets.find(x=>x.id===id);if(a&&(a.dep||[]).length)return alert('Depreciation has been posted for this asset, so it can no longer be edited.');
 const p=a||{name:'',cat:'',cost:0,salvage:0,life:60,method:'sl',rate:20,date:today()};
 openForm(a?'Edit asset':'New fixed asset',[{k:'name',label:'Name',val:p.name},{k:'cat',label:'Category',val:p.cat},{k:'cost',label:'Cost',type:'number',val:p.cost},{k:'salvage',label:'Residual (salvage) value',type:'number',val:p.salvage},{k:'date',label:'In service from',type:'date',val:p.date},{k:'method',label:'Method',type:'select',opts:[['sl','Straight line'],['db','Declining balance']],val:p.method},{k:'life',label:'Useful life (months) – straight line',type:'number',val:p.life},{k:'rate',label:'Annual rate % – declining balance',type:'number',val:p.rate}].concat(a?[]:[{k:'src',label:'Purchase entry',type:'select',opts:FA_SRC(),val:''}]),o=>{
  if(!o.name)throw new Error('Name required');if(!(o.cost>0))throw new Error('Cost must be above 0');if(o.salvage<0||o.salvage>=o.cost)throw new Error('Residual must be 0 or more and below cost');if(!o.date)throw new Error('Date required');
  if(o.method==='sl'&&!(o.life>=1))throw new Error('Useful life must be at least 1 month');if(o.method==='db'&&!(o.rate>0&&o.rate<=100))throw new Error('Rate must be between 0 and 100');
  if(a){Object.assign(a,{name:o.name,cat:o.cat,cost:o.cost,salvage:o.salvage,date:o.date,method:o.method,life:Math.round(o.life),rate:o.rate});touch(a);return}
  if(o.src)je('ASSET','Purchase of '+o.name,[{acc:'1500',dr:o.cost},{acc:o.src,cr:o.cost}],{date:o.date});
  S.fassets.push({id:nid('FA'),no:nextNo('FA'),branchId:cur(),name:o.name,cat:o.cat,cost:o.cost,salvage:o.salvage,date:o.date,method:o.method,life:Math.round(o.life),rate:o.rate,dep:[],status:'active',u:now()});log('asset added',o.name)})}
function assetSched(id){const a=S.fassets.find(x=>x.id===id),pl=depPlan(a,720);
 modal(`<h3>${esc(a.name)} · depreciation schedule</h3><p class="mu">${a.method==='sl'?'Straight line over '+a.life+' months':'Declining balance at '+a.rate+'% a year'} · first charge in ${a.date.slice(0,7)} · residual ${money(a.salvage)}</p><div class="tw" style="max-height:55vh;overflow:auto"><table><tr><th>Month</th><th class="ra">Charge</th><th class="ra">Accumulated</th><th class="ra">Net book value</th><th></th></tr>${pl.map(p=>`<tr><td>${p.ym}</td><td class="ra">${money(p.amt)}</td><td class="ra">${money(p.acc)}</td><td class="ra">${money(p.nbv)}</td><td>${p.posted?'<span class="tag received">posted</span>':''}</td></tr>`).join('')}</table></div><div class="ac"><button class="b2" onclick="_schedCsv()">Export CSV</button><button onclick="closeM()">Close</button></div>`,true);
 window._schedCsv=()=>dlCsv('depreciation-'+a.no+'.csv',[['Month','Charge','Accumulated','NBV','Posted']].concat(pl.map(p=>[p.ym,p.amt,p.acc,p.nbv,p.posted?'yes':''])))}
function disposeForm(id){if(!need('je.manual'))return;const a=S.fassets.find(x=>x.id===id);
 openForm('Dispose of '+a.name,[{k:'date',label:'Disposal date',type:'date',val:today()},{k:'proceeds',label:'Sale proceeds (0 if scrapped)',type:'number',val:0},{k:'acc',label:'Proceeds received into',type:'select',opts:payOpts(),val:'1010'}],o=>{
  if(!o.date||o.date<a.date||o.date>today())throw new Error('Disposal date must be between the in-service date and today');if(o.proceeds<0)throw new Error('Proceeds cannot be negative');
  if((a.dep||[]).some(d=>d.ym>o.date.slice(0,7)))throw new Error('Depreciation is already posted after that date. Choose a disposal date in or after '+(a.dep||[]).map(d=>d.ym).sort().at(-1)+'.');
  postDep(o.date.slice(0,7),a.id);const ac=accumOf(a),nbv=r2(a.cost-ac);
  const L=[{acc:o.acc,dr:o.proceeds},{acc:'1510',dr:ac},{acc:'1500',cr:a.cost},sg('6200',r2(nbv-o.proceeds))];
  const j=je('DISP-'+a.no,'Disposal of '+a.name,L,{date:o.date});a.status='disposed';a.disp={date:o.date,proceeds:o.proceeds,gl:r2(o.proceeds-nbv),jid:j?j.id:''};touch(a);log('asset disposed',a.name+' '+o.proceeds)},'Dispose')}
AX.fa=()=>{const thru=AXS.faThru||today().slice(0,7),A=S.fassets.filter(inS).sort((x,y)=>x.date<y.date?-1:1),act=A.filter(a=>a.status==='active');
 const tc=r2(act.reduce((s,a)=>s+a.cost,0)),ta=r2(act.reduce((s,a)=>s+accumOf(a),0));
 return `<div class="pn"><h3>Fixed assets &amp; depreciation</h3><p class="mu">Depreciation starts in the month an asset goes into service (full month) and is posted at month-end to 6100 Depreciation Expense / 1510 Accumulated Depreciation. Running it again only posts months not yet posted. It covers this branch's assets.</p>
 <div class="tb">${B('je.manual',`<button onclick="assetForm()">+ Asset</button><span class="sp"></span><label style="display:flex;gap:6px;align-items:center;width:auto">Post through<input type="month" value="${thru}" style="width:auto" onchange="AXS.faThru=this.value"></label><button onclick="runDep()">Run depreciation</button>`)}</div>
 <div class="tw"><table><tr><th>No.</th><th>Asset</th><th>In service</th><th>Method</th><th class="ra">Cost</th><th class="ra">Accumulated</th><th class="ra">Net book value</th><th>Status</th><th></th></tr>${A.map(a=>{const ac=accumOf(a);return `<tr><td>${a.no||''}</td><td>${esc(a.name)}<br><span class="mu">${esc(a.cat)}</span></td><td>${a.date}</td><td>${a.method==='sl'?'SL '+a.life+'m':'DB '+a.rate+'%'}</td><td class="ra">${money(a.cost)}</td><td class="ra">${money(ac)}</td><td class="ra">${money(a.cost-ac)}</td><td>${a.status==='disposed'?`<span class="tag">disposed</span><br><span class="mu">${a.disp.date}: ${a.disp.gl>=0?'gain ':'loss '}${money(Math.abs(a.disp.gl))}</span>`:'<span class="tag received">active</span>'}</td><td class="ra" style="white-space:nowrap"><button class="b2 sm" onclick="assetSched('${a.id}')">Schedule</button>${a.status==='active'?B('je.manual',`${(a.dep||[]).length?'':` <button class="b2 sm" onclick="assetForm('${a.id}')">Edit</button>`} <button class="b2 sm" onclick="disposeForm('${a.id}')">Dispose</button>`):''}</td></tr>`}).join('')||'<tr><td colspan="9" class="mu">No assets yet.</td></tr>'}<tr class="tot"><td colspan="4">Active assets</td><td class="ra">${money(tc)}</td><td class="ra">${money(ta)}</td><td class="ra">${money(tc-ta)}</td><td colspan="2"></td></tr></table></div></div>`};

/* ============ studio (custom fields + automations) ============ */
const XM={product:'Products',partner:'Contacts',po:'Purchase orders',do:'Delivery orders'};
const XEV=[['product.saved','A product is saved','product'],['partner.saved','A contact is saved','partner'],['po.created','A purchase order or RFQ is created','po'],['po.confirmed','A purchase order is confirmed','po'],['po.received','Goods are received on a purchase order','po'],['do.created','A delivery order is created','do'],['do.delivered','A delivery is delivered and invoiced','do'],['sale.completed','A POS sale is completed','sale']];
const XKEYS={product:'sku, name, barcode, category, uom, cost, price, tax, reorder',partner:'name, type, phone, email, disc',po:'total, status, vendor, no, date',do:'total, status, customer, no, date',sale:'total, gross, disc, net, tax, method, no, date'};
const XTYPES=[['text','Text'],['number','Number'],['date','Date'],['select','Dropdown'],['checkbox','Yes / No'],['formula','Calculated (formula)']];
const XOPS=[['any','(no condition)'],['=','equals'],['!=','does not equal'],['>','is greater than'],['<','is less than'],['contains','contains'],['empty','is empty']];
let stab='fields';
const xfs=(m,all)=>S.sfields.filter(f=>f.model===m&&(all||f.active!==false)).sort((a,b)=>(a.order||0)-(b.order||0)||a.label.localeCompare(b.label));
function ctxOf(rec){const c={...rec,...(rec.x||{})};
 if(rec.lines&&rec.vendorId!==undefined){c.total=r2(poTotal(rec));c.vendor=pn(rec.vendorId)}
 else if(rec.lines&&rec.picks&&rec.custId!==undefined){c.total=r2(doVal(rec));c.customer=pn(rec.custId)}
 return c}
function xcalc(f,rec){try{const c=ctxOf(rec);const ex=String(f.formula||'').replace(/[A-Za-z_][A-Za-z0-9_]*/g,k=>{const v=+c[k];return isFinite(v)?'('+v+')':'(0)'});
 if(!ex.trim()||!/^[\d\s+\-*/().]*$/.test(ex))return '';const r=Function('"use strict";return ('+ex+')')();return isFinite(r)?r2(r):''}catch(e){return ''}}
function xval(rec,f){if(f.type==='formula')return xcalc(f,rec);const v=(rec.x||{})[f.key];return v===undefined||v===null?'':v}
function xshow(rec,f){const v=xval(rec,f);if(f.type==='checkbox')return v==='y'?'Yes':v==='n'?'No':'';return esc(v)}
const xcsv=(rec,f)=>{const v=xval(rec,f);return f.type==='checkbox'?(v==='y'?'Yes':v==='n'?'No':''):v};
const xh=m=>xfs(m).filter(f=>f.list!==false).map(f=>`<th>${esc(f.label)}</th>`).join('');
const xc=(m,rec)=>xfs(m).filter(f=>f.list!==false).map(f=>`<td>${xshow(rec,f)}</td>`).join('');
function xf(m,rec){return xfs(m).filter(f=>f.type!=='formula').map(f=>{const has=rec&&rec.x&&rec.x[f.key]!==undefined;const v=has?rec.x[f.key]:(rec&&rec.id?'':(f.def??''));
 const o={k:'x_'+f.key,label:esc(f.label)+(f.req?' *':''),val:v};
 if(f.type==='select'){o.type='select';o.opts=[['','—']].concat(String(f.opts||'').split(',').map(s=>s.trim()).filter(Boolean).map(s=>[s,s]))}
 else if(f.type==='checkbox'){o.type='select';o.opts=[['','—'],['y','Yes'],['n','No']]}
 else if(f.type==='number'||f.type==='date')o.type=f.type;
 return o})}
function xsave(m,rec,o){const x=Object.assign({},rec.x||{});
 for(const f of xfs(m)){if(f.type==='formula')continue;const k='x_'+f.key;if(!(k in o))continue;let v=o[k];delete o[k];
  if(f.req&&f.type!=='number'&&(v===''||v==null))throw new Error(f.label+' is required');
  if(f.type==='number'&&typeof v==='string')v=v===''?0:+v;x[f.key]=v}
 return x}
function toast(m){const t=$('#toast');if(!t)return;t.textContent=m;t.style.display='block';clearTimeout(toast.t);toast.t=setTimeout(()=>t.style.display='none',7000)}
function xtest(r,c){if(!r.cf||r.op==='any')return true;const a=c[r.cf],b=r.cv,na=+a,nb=+b,num=a!==''&&a!=null&&b!==''&&isFinite(na)&&isFinite(nb);
 const sa=String(a??'').toLowerCase(),sb=String(b??'').toLowerCase();
 switch(r.op){case'=':return num?na===nb:sa===sb;case'!=':return num?na!==nb:sa!==sb;case'>':return num&&na>nb;case'<':return num&&na<nb;case'contains':return sa.includes(sb);case'empty':return a===''||a==null}return false}
function fire(ev,rec){try{let ran=0;
 for(const r of S.srules){if(r.active===false||r.event!==ev)continue;const c=ctxOf(rec);if(!xtest(r,c))continue;
  if(r.act==='notify'){const m=String(r.p1||'').replace(/\{(\w+)\}/g,(_,k)=>c[k]??'');toast(m);log('automation',r.name+': '+m);ran++}
  else if(r.act==='setfield'){rec.x=Object.assign({},rec.x||{},{[r.p1]:r.p2});touch(rec);log('automation',r.name+' set '+r.p1+' = '+r.p2);ran++}}
 if(ran)save()}catch(e){console.error(e)}}
function xkey(label){let k=label.toLowerCase().replace(/[^a-z0-9]+/g,'_').replace(/^_+|_+$/g,'');if(/^\d/.test(k))k='f_'+k;return k}
function sfForm(id){if(!need('studio.edit'))return;
 const f=S.sfields.find(x=>x.id===id)||{model:'product',label:'',type:'text',opts:'',formula:'',def:'',req:false,list:true,order:10};
 const yn=[['y','Yes'],['n','No']],F=[];
 if(!id)F.push({k:'model',label:'Applies to',type:'select',opts:Object.keys(XM).map(k=>[k,XM[k]]),val:f.model});
 F.push({k:'label',label:'Label',val:f.label},{k:'type',label:'Type',type:'select',opts:XTYPES,val:f.type},{k:'opts',label:'Dropdown choices (comma separated)',val:f.opts},{k:'formula',label:'Formula, e.g. price - cost',val:f.formula},{k:'def',label:'Default value for new records',val:f.def},{k:'req',label:'Required (not for numbers or formulas)',type:'select',opts:yn,val:f.req?'y':'n'},{k:'list',label:'Show as a column in the list',type:'select',opts:yn,val:f.list===false?'n':'y'},{k:'order',label:'Order',type:'number',val:f.order});
 openForm(id?'Edit field: '+esc(f.label):'New custom field',F,o=>{
  const label=o.label.trim();if(!label)throw new Error('Label is required');
  if(o.type==='select'&&!o.opts.split(',').some(s=>s.trim()))throw new Error('Enter at least one dropdown choice');
  if(o.type==='formula'){if(!o.formula.trim())throw new Error('Enter a formula');if(!/^[\w\s+\-*/().]+$/.test(o.formula))throw new Error('A formula may only use field names, numbers and + - * / ( )')}
  const base={label,type:o.type,opts:o.opts,formula:o.formula,def:o.def,req:o.req==='y'&&o.type!=='formula'&&o.type!=='number',list:o.list==='y',order:o.order};
  if(id)Object.assign(f,base,{u:now()});
  else{const m=o.model,key=xkey(label);if(!key)throw new Error('Use letters or numbers in the label');
   if(XKEYS[m].split(', ').includes(key))throw new Error('"'+key+'" is already a built-in field. Choose a different label.');
   if(S.sfields.some(x=>x.model===m&&x.key===key))throw new Error('A field with this name already exists on '+XM[m]);
   S.sfields.push({id:nid('SF'),model:m,key,...base,active:true,u:now()})}
  log('studio field',label)})}
function sfToggle(id){if(!need('studio.edit'))return;const f=S.sfields.find(x=>x.id===id);f.active=f.active===false;touch(f);log('studio field',(f.active?'restored ':'archived ')+f.label);save();render()}
function srForm(id){if(!need('studio.edit'))return;
 const r=S.srules.find(x=>x.id===id)||{name:'',event:'po.received',cf:'',op:'any',cv:'',act:'notify',p1:'',p2:''};
 openForm(id?'Edit automation':'New automation',[{k:'name',label:'Name',val:r.name},{k:'event',label:'When',type:'select',opts:XEV.map(e=>[e[0],e[1]]),val:r.event},
  {k:'cf',label:'Check this field (names are listed on the How it works tab)',val:r.cf},{k:'op',label:'Condition',type:'select',opts:XOPS,val:r.op},{k:'cv',label:'Value to compare with',val:r.cv},
  {k:'act',label:'Then',type:'select',opts:[['notify','Show a message'],['setfield','Set a custom field']],val:r.act},
  {k:'p1',label:'Message (use {no}, {total}, {name} or any field name) or the custom field key to set',val:r.p1},{k:'p2',label:'Value to set (Set a custom field only; Yes/No fields use y or n)',val:r.p2}],o=>{
  if(!o.name.trim())throw new Error('Name is required');
  const ev=XEV.find(e=>e[0]===o.event),m=ev[2];
  if(o.op!=='any'&&!o.cf.trim())throw new Error('Enter the field to check, or choose (no condition)');
  if(o.act==='notify'&&!o.p1.trim())throw new Error('Enter the message to show');
  if(o.act==='setfield'){if(m==='sale')throw new Error('POS sales cannot have custom fields. Use Show a message.');
   if(!xfs(m,true).some(f=>f.key===o.p1.trim()&&f.type!=='formula'))throw new Error('There is no custom field with key "'+o.p1.trim()+'" on '+XM[m])}
  const d={name:o.name.trim(),event:o.event,cf:o.cf.trim(),op:o.op,cv:o.cv,act:o.act,p1:o.p1.trim(),p2:o.p2,u:now()};
  if(id)Object.assign(r,d);else S.srules.push({id:nid('SR'),...d,active:true});log('studio rule',o.name)})}
function srToggle(id){if(!need('studio.edit'))return;const r=S.srules.find(x=>x.id===id);r.active=r.active===false;touch(r);save();render()}
function studioPage(){const tabs=[['fields','Custom fields'],['rules','Automations'],['guide','How it works']];let body='';
 if(stab==='fields'){const rows=S.sfields.slice().sort((a,b)=>a.model.localeCompare(b.model)||(a.order||0)-(b.order||0)).map(f=>`<tr><td>${XM[f.model]}</td><td>${esc(f.label)}</td><td><code>${esc(f.key)}</code></td><td>${(XTYPES.find(t=>t[0]===f.type)||[0,f.type])[1]}${f.type==='formula'?'<br><span class="mu">'+esc(f.formula)+'</span>':f.type==='select'?'<br><span class="mu">'+esc(f.opts)+'</span>':''}</td><td>${f.req?'Yes':''}</td><td>${f.list===false?'':'Yes'}</td><td>${f.active===false?'<span class="tag">archived</span>':'active'}</td><td class="ra"><button class="b2 sm" onclick="sfForm('${f.id}')">Edit</button> <button class="b2 sm" onclick="sfToggle('${f.id}')">${f.active===false?'Restore':'Archive'}</button></td></tr>`).join('');
  body=`<div class="tb"><button onclick="sfForm()">+ Field</button></div><div class="tw pn"><table><tr><th>Applies to</th><th>Label</th><th>Key</th><th>Type</th><th>Required</th><th>In list</th><th>Status</th><th></th></tr>${rows||'<tr><td colspan="8" class="mu">No custom fields yet. Add one and it appears on that form and list straight away.</td></tr>'}</table></div>`}
 if(stab==='rules'){const rows=S.srules.map(r=>`<tr><td>${esc(r.name)}</td><td>${esc((XEV.find(e=>e[0]===r.event)||[0,r.event])[1])}</td><td>${r.op==='any'?'Always':esc(r.cf)+' '+(XOPS.find(o=>o[0]===r.op)||[0,r.op])[1]+(r.op==='empty'?'':' '+esc(r.cv))}</td><td>${r.act==='notify'?'Message: '+esc(r.p1):'Set '+esc(r.p1)+' = '+esc(r.p2)}</td><td>${r.active===false?'<span class="tag">off</span>':'on'}</td><td class="ra"><button class="b2 sm" onclick="srForm('${r.id}')">Edit</button> <button class="b2 sm" onclick="srToggle('${r.id}')">${r.active===false?'Turn on':'Turn off'}</button></td></tr>`).join('');
  body=`<div class="tb"><button onclick="srForm()">+ Automation</button></div><div class="tw pn"><table><tr><th>Name</th><th>When</th><th>Condition</th><th>Then</th><th>Status</th><th></th></tr>${rows||'<tr><td colspan="6" class="mu">No automations yet.</td></tr>'}</table></div>`}
 if(stab==='guide')body=`<div class="pn"><h3>Custom fields</h3><p>Add your own fields to Products, Contacts, Purchase orders and Delivery orders. They show up on the form, as a column in the list, and in the products CSV. Types: text, number, date, dropdown, yes/no, and calculated (a formula over other number fields, such as <code>price - cost</code>). Archiving a field hides it but keeps the data. Fields sync between branches.</p>
 <h3>Automations</h3><p>When something happens (and an optional condition is true), This app shows a message or fills in a custom field. Example: when goods are received, if <code>total</code> is greater than 500000, show "Large receipt {no}: {total}".</p>
 <h3>Field names you can use in conditions, messages and formulas</h3><table><tr><th>Applies to</th><th>Built-in names</th></tr>${Object.keys(XKEYS).map(m=>`<tr><td>${m==='sale'?'POS sales':XM[m]}</td><td>${XKEYS[m]}, plus the key of any custom field</td></tr>`).join('')}</table></div>`;
 return `<h2>Studio</h2><div class="tabs">${tabs.map(t=>`<button class="${stab===t[0]?'on':''}" onclick="stab='${t[0]}';render()">${t[1]}</button>`).join('')}</div>${body}`}

