/* ============ helpers ============ */
const $=(s,r=document)=>r.querySelector(s),$$=(s,r=document)=>[...r.querySelectorAll(s)];
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const r2=n=>Math.round((+n+Number.EPSILON)*100)/100;
const _nf=new Intl.NumberFormat(undefined,{minimumFractionDigits:2,maximumFractionDigits:2});   // made once: building a formatter per call is very slow on long lists
const money=n=>(S.settings.currency||'')+_nf.format(+n||0);
const today=()=>{const d=new Date();return d.getFullYear()+'-'+String(d.getMonth()+1).padStart(2,'0')+'-'+String(d.getDate()).padStart(2,'0')};
const now=()=>Date.now();
let S=null,U=null,page='dash',acct='journal',rtab='cust',cart=[],disc=0,cust='',redeem=0,apprU=null,q='',coupon='';
const cur=()=>S.settings.branchId;
const scope=()=>can('scope.all')?(S.settings.scope||cur()):cur();
const inSc=(bid,s)=>s==='ALL'||bid===s||(typeof s==='string'&&s.startsWith('CO:')&&((getById('branches',bid)||{}).companyId||'~')===s.slice(3));
const inS=x=>inSc(x.branchId,scope());
const br=id=>S.branches.find(b=>b.id===(id||cur()));
const nid=p=>p+'_'+cur()+'_'+now().toString(36)+Math.random().toString(36).slice(2,6);
const nextNo=p=>{const t=CLOUD?devTag():'',k=p+cur()+t;S.seq[k]=(S.seq[k]||0)+1;return p+'-'+br().code+(t?'-'+t:'')+'-'+String(S.seq[k]).padStart(4,'0')};
// Fast lookup by id: a Map of positions that is rebuilt when the list changes, and always double-checked, so it never returns a stale or wrong record.
const byIdFn=(get,fb)=>{let m=new Map(),a=null,l=0;return id=>{const arr=get();
 if(a!==arr||arr.length<l){m=new Map();a=arr;l=0}
 for(;l<arr.length;l++)if(!m.has(arr[l].id))m.set(arr[l].id,l);   // only new rows are added, so appending stays cheap
 const i=m.get(id);if(i!==undefined&&arr[i]&&arr[i].id===id)return arr[i];const f=arr.find(x=>x.id===id);if(f){a=null}return f||fb()}};
const prod=byIdFn(()=>S.products,()=>({name:'?',sku:'?',cost:0,price:0}));
const partnerById=byIdFn(()=>S.partners,()=>({name:'?'}));
const _byIdC={};const getById=(c,id)=>(_byIdC[c]||(_byIdC[c]=byIdFn(()=>S[c],()=>undefined)))(id);
const pn=id=>partnerById(id).name;
const tx=p=>p.tax??S.settings.taxRate;
const lc=l=>l.c*(1-(l.d||0)/100);
const locName=id=>(getById('locations',id)||{name:id}).name;
const locOf=(type,b)=>S.locations.find(l=>l.branchId===(b||cur())&&l.type===type);
const isWH=b=>{const x=S.branches.find(y=>y.id===(b||cur()));return !!(x&&x.kind==='warehouse')};/* only a Warehouse branch has a receiving bay, zones and put-away; a Shop branch receives straight onto its Shop Floor */
const recLoc=b=>isWH(b)?locOf('receiving',b):(locOf('shop',b)||locOf('receiving',b));
const touch=o=>(o.u=now(),o);
/* Paid and credited amounts per document, grouped once and remembered until a payment or return is added (otherwise every invoice rescans every payment). */
const sumIdx=(get,key,val)=>{let m=null,a=null,n=-1,last='';const f=k=>{const arr=get(),l=arr.length?arr[arr.length-1].id:'';if(m===null||a!==arr||n!==arr.length||last!==l){m=new Map();for(const x of arr){const kk=key(x);m.set(kk,(m.get(kk)||0)+val(x))}a=arr;n=arr.length;last=l}return m.get(k)||0};f.bust=()=>{m=null};return f};
const _paidIdx=sumIdx(()=>S.payments,p=>p.kind+'|'+p.doc,p=>p.amt),_credIdx=sumIdx(()=>S.returns,r=>r.docKind+'|'+r.docId,r=>r.credit);
const paid=(k,id)=>_paidIdx(k+'|'+id);
const credited=(k,id)=>_credIdx(k+'|'+id);
const bustSums=()=>{_paidIdx.bust();_credIdx.bust();bcVer++};
const invDue=i=>r2(i.total-credited('inv',i.id)-paid('inv',i.id));
const billDue=b=>r2(b.total-credited('bill',b.id)-paid('bill',b.id));
const ptBal=c=>S.points.filter(p=>p.cust===c).reduce((a,p)=>a+p.pts,0);
/* Stock totals are worked out from the whole move ledger, so they are remembered until a move is added or removed.
   The ledger is append-only (a correction is a new move), so its length and last id are enough to know when to recalculate. Callers only read the result. */
const _mm={};
const memoM=(kind,b,f,add)=>{const mv=S.moves,n=mv.length,bsig=S.branches.map(x=>x.id+':'+(x.companyId||'')).join(','),sg=n+'|'+(n?mv[n-1].id:'')+'|'+bsig,k=kind+'|'+b,c=_mm[k];
 if(c&&c.a===mv&&c.sg===sg)return c.v;
 /* new movements only added at the end: update a copy of the last answer instead of re-reading every movement ever made (a sale stays fast at millions of rows) */
 if(add&&c&&c.a===mv&&c.bsig===bsig&&c.n>0&&c.n<n&&mv[c.n-1].id===c.last){const v=Object.assign({},c.v);for(let i=c.n;i<n;i++)add(v,mv[i]);_mm[k]={a:mv,sg,v,n,last:mv[n-1].id,bsig};return v}
 const v=f();_mm[k]={a:mv,sg,v,n,last:n?mv[n-1].id:'',bsig};return v};
function stockIdx(b){b=b||scope();return memoM('idx',b,()=>{const m={};for(const x of S.moves)if(inSc(x.branchId,b)){const k=x.loc+'|'+x.p;m[k]=(m[k]||0)+x.q}return m},(m,x)=>{if(inSc(x.branchId,b)){const k=x.loc+'|'+x.p;m[k]=(m[k]||0)+x.q}})}
function tot(){const b=scope();return memoM('tot',b,()=>{const m={};for(const x of S.moves)if(inSc(x.branchId,b))m[x.p]=(m[x.p]||0)+x.q;return m},(m,x)=>{if(inSc(x.branchId,b))m[x.p]=(m[x.p]||0)+x.q})}
function totalQty(p){let t=0;for(const x of S.moves)if(x.p===p)t+=x.q;return t}
function je(ref,memo,lines,o){o=o||{};lines=lines.map(l=>{const x={acc:l.acc,dr:r2(l.dr||0),cr:r2(l.cr||0)};if(l.fa!==undefined)x.fa=r2(l.fa);if(l.an)x.an=l.an;return x}).filter(l=>l.dr||l.cr);
 {const dan=S.settings.anBranch&&S.settings.anBranch[cur()];if(dan)lines.forEach(l=>{if(!l.an){const ac=getById('accounts',l.acc);if(ac&&(ac.type==='income'||ac.type==='expense'))l.an=dan}})}
 const d=r2(lines.reduce((a,l)=>a+l.dr,0)),c=r2(lines.reduce((a,l)=>a+l.cr,0));if(d!==c)throw new Error('Unbalanced journal entry');
 if(!lines.length)return;const date=o.date||today();chkPeriod(date);
 const j={id:nid('J'),no:nextNo('JE'),date,t:now(),branchId:cur(),ref,memo,lines,by:U?U.id:''};if(o.closing)j.closing=true;if(o.fx)j.fx=o.fx;S.journals.push(j);return j}
function log(act,detail){S.audit.push({id:nid('A'),t:now(),branchId:cur(),user:U?U.name:'-',act,detail:detail||''})}
function dl(name,text,type){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:type||'application/json'}));a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)}
function printDoc(h){$('#print').innerHTML=h;window.print()}
function modal(h,w){$('#modal').innerHTML=`<div class="mb" onmousedown="if(event.target===this)closeM()"><div class="md ${w?'w':''}">${h}</div></div>`}
function closeM(){$('#modal').innerHTML=''}

/* ============ SHA-256 (for passwords) ============ */
function sha256(str){str=unescape(encodeURIComponent(str));
 const rr=(v,a)=>(v>>>a)|(v<<(32-a)),mp=Math.pow,mw=mp(2,32),words=[],bl=str.length*8;let hash=[],k=[],pc=0,comp={},result='';
 for(let c=2;pc<64;c++)if(!comp[c]){for(let i=0;i<313;i+=c)comp[i]=c;hash[pc]=(mp(c,.5)*mw)|0;k[pc++]=(mp(c,1/3)*mw)|0}
 str+='\x80';while(str.length%64-56)str+='\x00';
 for(let i=0;i<str.length;i++)words[i>>2]|=str.charCodeAt(i)<<((3-i)%4)*8;
 words[words.length]=(bl/mw)|0;words[words.length]=bl;
 for(let j=0;j<words.length;){const w=words.slice(j,j+=16),old=hash;hash=hash.slice(0,8);
  for(let i=0;i<64;i++){const w15=w[i-15],w2=w[i-2],a=hash[0],e=hash[4];
   const t1=hash[7]+(rr(e,6)^rr(e,11)^rr(e,25))+((e&hash[5])^((~e)&hash[6]))+k[i]+(w[i]=(i<16)?w[i]:(w[i-16]+(rr(w15,7)^rr(w15,18)^(w15>>>3))+w[i-7]+(rr(w2,17)^rr(w2,19)^(w2>>>10))|0));
   const t2=(rr(a,2)^rr(a,13)^rr(a,22))+((a&hash[1])^(a&hash[2])^(hash[1]&hash[2]));
   hash=[(t1+t2)|0].concat(hash);hash[4]=(hash[4]+t1)|0}
  for(let i=0;i<8;i++)hash[i]=(hash[i]+old[i])|0}
 for(let i=0;i<8;i++)for(let j=3;j+1;j--){const b=(hash[i]>>(j*8))&255;result+=((b<16)?0:'')+b.toString(16)}
 return result}
const hashPw=(u,pw)=>sha256(u.salt+':'+u.username+':'+pw);
function mkUser(name,username,role,branchId,pw){const salt=Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2);username=username.trim().toLowerCase();
 const u={id:'U'+Math.random().toString(36).slice(2,9),name,username,role,branchId:branchId||'ALL',salt,active:true,u:now()};u.hash=hashPw(u,pw);return u}

/* ============ roles & permissions ============ */
const ROLES={
 admin:{label:'Administrator',p:['*']},
 manager:{label:'Manager',p:['v:dash','stock.approve','v:web','v:pos','v:po','v:stock','v:dos','v:ret','v:prods','v:partners','v:acct','v:set','scope.all','sync','audit','pos.sell','pos.disc','pos.disc.high','po.create','po.receive','bill.create','pay','stock.move','xfer','stock.adjust','v:quotes','v:sales','do.create','do.pick','do.load','do.deliver','prod.edit','partner.edit','return.make','return.approve','return.vendor','je.manual','loyalty.adjust','putaway.edit','landed.cost','po.approve','vendor.price','bill.override','pos.session','period.close']},
 purchasing:{label:'Purchasing',p:['v:dash','v:po','v:stock','v:prods','v:partners','v:ret','po.create','bill.create','landed.cost','vendor.price','prod.edit','partner.edit','return.vendor']},
 warehouse:{label:'Warehouse / Logistics',p:['v:dash','v:stock','v:po','v:dos','v:ret','v:prods','po.receive','stock.move','xfer','stock.adjust','putaway.edit','do.pick','do.load','do.deliver','return.vendor']},
 sales:{label:'Sales / POS',p:['v:dash','v:pos','v:dos','v:ret','v:prods','v:partners','pos.sell','pos.disc','pos.session','v:quotes','v:sales','do.create','partner.edit','return.make']},
 accounts:{label:'Accounts',p:['v:dash','v:sales','v:acct','v:po','v:dos','v:ret','v:stock','v:prods','v:partners','scope.all','bill.create','landed.cost','bill.override','pay','je.manual','audit','period.close']}};
Object.keys(ROLES).forEach(k=>{if(k!=='admin')ROLES[k].p.push('v:ops','v:inbox');if(ROLES[k].p.includes('v:stock'))ROLES[k].p.push('v:sstock');if(ROLES[k].p.includes('v:po'))ROLES[k].p.push('v:psrv');if(ROLES[k].p.includes('v:acct'))ROLES[k].p.push('v:asrv')});ROLES.manager.p.push('ops.manage');
const can=(p,u)=>{if(!u&&p.startsWith('v:')&&window.ASO_DENIED&&window.ASO_DENIED.includes(p.slice(2)))return false;u=u||U;if(!u)return false;const r=ROLES[u.role];return !!r&&(r.p.includes('*')||r.p.includes(p))};
const need=p=>can(p)?true:(alert('Your role ('+(U?ROLES[U.role].label:'none')+') is not allowed to do this.'),false);
const B=(p,h)=>can(p)?h:'';
function approve(perm,cb){if(can(perm))return cb(U);
 window._okAp=async()=>{let u=null;const un=$('#ap_u').value.trim().toLowerCase(),pw=$('#ap_p').value;
  if(CLOUD){try{const p=await DB.verify(un,pw);u=p&&p.active!==false?mapP(p):null}catch(e){u=null}}
  else{u=S.users.find(x=>x.active!==false&&x.username===un);if(u&&u.hash!==hashPw(u,pw))u=null}
  if(!u||!can(perm,u))return alert('Approval denied. A supervisor with the right permission must sign in.');closeM();log('approval',perm+' by '+u.name);cb(u)};
 modal(`<h3>Supervisor approval needed</h3><p class="mu">Ask a manager to enter their own login.</p><div class="fg"><label>Username<input id="ap_u" autocomplete="off"></label><label>Password<input id="ap_p" type="password" onkeydown="if(event.key==='Enter')_okAp()"></label></div><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_okAp()">Approve</button></div>`)}

/* ============ persistence ============ */
const ST='kv';
const idb=()=>new Promise((res,rej)=>{const r=indexedDB.open('stockroom',1);r.onupgradeneeded=()=>r.result.createObjectStore(ST);r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
/* Saving on the device. Big lists are stored in chunks of 2,000 rows and only the chunks that changed are rewritten,
   so a sale at 100,000 products costs a few milliseconds instead of rewriting everything. A chunk counts as changed when its row count,
   first or last id, or newest update stamp changes. Everything is written in ONE transaction, so a power cut never leaves half a save.
   When the app is hidden or closed, everything is rewritten once as a safety net. Older single-blob data is converted on the first save. */
const CH=2000,BIGSAVE=600,BATCH=250;let lastS=null,SIGS={},LASTN={},saving=Promise.resolve();
const chSig=(arr,i)=>{let m=0;const a=i*CH,e=Math.min(arr.length,a+CH);for(let k=a;k<e;k++){const r=arr[k],u=r.u||r.t||0;if(u>m)m=u}return (e-a)+'|'+m+'|'+(arr[a]&&arr[a].id)+'|'+(arr[e-1]&&arr[e-1].id)};
const collsOf=o=>COLL.filter(c=>Array.isArray(o[c]));
function primeSigs(o){SIGS={};LASTN={};for(const c of collsOf(o)){const n=Math.ceil(o[c].length/CH);LASTN[c]=n;for(let i=0;i<n;i++)SIGS['c:'+c+':'+i]=chSig(o[c],i)}lastS=o}
async function load(){try{const d=await idb();const get=(k,tx)=>new Promise(res=>{const g=tx.objectStore(ST).get(k);g.onsuccess=()=>res(g.result);g.onerror=()=>res(undefined)});
  const tx=d.transaction(ST),m=await get('m',tx);
  if(!m||m.fmt!==2){return await new Promise(res=>{const g=d.transaction(ST).objectStore(ST).get('s');g.onsuccess=()=>res(g.result||null);g.onerror=()=>res(null)})}
  const o=Object.assign({},m.rest),jobs=[];
  for(const c in m.colls){o[c]=[];for(let i=0;i<m.colls[c];i++)jobs.push(get('c:'+c+':'+i,tx).then(v=>{if(!v)console.warn('missing chunk',c,i);return [c,i,v||[]]}))}
  const parts=await Promise.all(jobs);const by={};parts.forEach(([c,i,v])=>{(by[c]=by[c]||[])[i]=v});for(const c in by)o[c]=[].concat(...by[c]);
  primeSigs(o);return o}catch(e){try{return JSON.parse(localStorage.getItem('sr'))}catch(e2){return null}}}
function persist(force){const run=async()=>{
  const snap=S;if(!snap)return;const d=await idb(),full=force||lastS!==snap,arrays=collsOf(snap),colls={},rest={},ops=[],newSigs={},newN={};
  for(const k of Object.keys(snap)){if(arrays.includes(k))colls[k]=Math.ceil(snap[k].length/CH);else rest[k]=snap[k]}
  for(const c of arrays){const arr=snap[c],n=colls[c];newN[c]=n;for(let i=0;i<n;i++){const key='c:'+c+':'+i,sg=chSig(arr,i);newSigs[key]=sg;if(full||SIGS[key]!==sg)ops.push([key,arr.slice(i*CH,(i+1)*CH)])}}
  const stale=[];if(lastS===snap)for(const c of arrays)for(let i=colls[c];i<(LASTN[c]||0);i++)stale.push('c:'+c+':'+i);   // list got shorter
  const run1=(fn)=>new Promise((res,rej)=>{const tx=d.transaction(ST,'readwrite'),st=tx.objectStore(ST);tx.oncomplete=res;tx.onerror=()=>rej(tx.error);tx.onabort=()=>rej(tx.error||new Error('aborted'));fn(st)});
  if(ops.length<=BIGSAVE){   // normal size: everything in ONE transaction, so a power cut never leaves half a save
   await run1(st=>{if(lastS!==snap)st.clear();for(const [k,v] of ops)st.put(v,k);for(const k of stale)st.delete(k);st.put({fmt:2,colls,rest},'m');if(lastS!==snap||full)st.delete('s')})}
  else{   // very large data (about a million rows or more): one transaction would be refused by the browser, so write in batches and switch to the new index (m) last
   for(let i=0;i<ops.length;i+=BATCH){const part=ops.slice(i,i+BATCH);await run1(st=>{for(const [k,v] of part)st.put(v,k)})}
   const keep=new Set(Object.keys(newSigs));let old=[];if(lastS!==snap){old=await new Promise(res=>{const tx=d.transaction(ST),g=tx.objectStore(ST).getAllKeys();g.onsuccess=()=>res(g.result||[]);g.onerror=()=>res([])})}
   await run1(st=>{for(const k of old)if(typeof k==='string'&&k.startsWith('c:')&&!keep.has(k))st.delete(k);for(const k of stale)st.delete(k);st.put({fmt:2,colls,rest},'m');st.delete('s')})}
  SIGS=newSigs;LASTN=newN;lastS=snap};
  saving=saving.then(run).catch(e=>{window._saveErr=String(e&&e.message||e);try{localStorage.setItem('sr',JSON.stringify(S))}catch(e2){try{toast('This device could not save your data ('+window._saveErr+'). Download a backup now (Settings).')}catch(e3){}}});return saving}
let svT;function save(){clearTimeout(svT);svT=setTimeout(async()=>{await persist(false);if(CLOUD&&U)pushSoon()},150)}
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='hidden'&&S)persist(true)});
addEventListener('pagehide',()=>{if(S)persist(true)});

/* ============ seed & migration ============ */
const ACCTS=[['1000','Cash','asset'],['1010','Bank','asset'],['1100','Accounts Receivable','asset'],['1200','Inventory','asset'],['1250','Inventory in Transit','asset'],['1300','VAT Input (recoverable)','asset'],['2100','Accounts Payable','liability'],['2110','Goods Received Not Invoiced','liability'],['2200','VAT Output (payable)','liability'],['2300','Gift Card Liability','liability'],['2400','Tips Payable','liability'],['4030','Delivery Fees','income'],['3000','Owner Equity','equity'],['4000','Sales Revenue','income'],['4010','Sales Discounts','income'],['4020','Sales Returns & Refunds','income'],['5000','Cost of Goods Sold','expense'],['5100','Inventory Adjustments','expense'],['5200','Purchase Price Variance','expense'],['5300','Cash Over / Short','expense'],['6000','General Expenses','expense'],['1500','Fixed Assets (cost)','asset'],['1510','Accumulated Depreciation','asset'],['3100','Retained Earnings','equity'],['5400','FX Gain / Loss','expense'],['6100','Depreciation Expense','expense'],['6200','Gain / Loss on Asset Disposal','expense'],['6300','Bank Charges','expense'],['6010','Rent','expense'],['6020','Salaries & Wages','expense'],['6030','Utilities (power, water, internet)','expense'],['6040','Transport & Fuel','expense'],['6050','Repairs & Maintenance','expense'],['6060','Marketing & Advertising','expense'],['6070','Office & Supplies','expense']];
const DEFS={posGateway:false,loyOn:true,loyPer:1,loyAmt:100,loyVal:1,loyMin:50,loyMax:50,maxDisc:10,refundAbove:20000,lockMin:15,poApprove:0,matchTol:2,posSess:true,termsDays:30,fyStart:1,baseCode:'NGN'};
function addLoc(L,b,name,type){const id='L_'+b+'_'+name.replace(/\W/g,'');if(!L.find(x=>x.id===id))L.push({id,branchId:b,name,type,u:now()})}
function seed(){const b='B1',L=[];
 [['HRA',24],['HRB',20],['HRC',20],['HRD',20],['HRE',20]].forEach(([p,n])=>{for(let i=1;i<=n;i++)addLoc(L,b,p+i,'storage')});
 addLoc(L,b,'RECEIVING BAY','receiving');addLoc(L,b,'ISSUING BAY','issuing');addLoc(L,b,'DISPATCH','dispatch');addLoc(L,b,'SHOP FLOOR','shop');
 return{v:2,settings:{company:'ASO-TECH SERVICES',currency:'₦',taxRate:7.5,branchId:b,scope:b,...DEFS},seq:{},
 branches:[{id:b,code:'MAIN',name:'Main Branch',u:now()}],products:[],partners:[{id:'P_walkin',name:'Walk-in Customer',type:'customer',phone:'',email:'',disc:0,u:now()}],
 locations:L,accounts:ACCTS.map(a=>({id:a[0],name:a[1],type:a[2],u:now()})),moves:[],po:[],sales:[],journals:[],bills:[],invoices:[],payments:[],dos:[],users:[],points:[],returns:[],audit:[]}}
const COLL=['branches','products','partners','locations','accounts','moves','po','sales','journals','bills','invoices','payments','dos','users','points','returns','audit','sfields','srules','lots','counts','waves','putrules','vprices','sessions','cashmoves','holds','periods','budgets','fxrates','bstmt','recs','fassets','xfers','quotes','preqs','tasks','opsruns'];
function migrate(){COLL.forEach(c=>S[c]=S[c]||[]);S.seq=S.seq||{};S.settings=Object.assign({},DEFS,S.settings);if(S.settings.company==='My Company')S.settings.company='ASO-TECH SERVICES';
 ACCTS.forEach(a=>{if(!getById('accounts',a[0]))S.accounts.push({id:a[0],name:a[1],type:a[2],u:now()})});
 S.accounts.forEach(a=>{if(a.bank===undefined&&(a.id==='1000'||a.id==='1010'))a.bank=true})}

/* ============ shell ============ */
const NAV=[['dash','Dashboard'],['ops','Operations'],['pos','POS'],['sales','Sales'],['po','Purchases'],['stock','Inventory'],['web','Online store'],['work','Worker mode'],['rest','Restaurant'],['desk','Helpdesk'],['vouch','Coupons & gifts'],['mfg','Manufacturing'],['qm','Quality'],['wms','Warehouse'],['proj','Projects'],['bi','Insights'],['crm','CRM'],['hr','HR & Payroll'],['ret','Returns'],['prods','Products'],['partners','Contacts'],['acct','Accounting'],['studio','Studio'],['inbox','Inbox'],['set','Settings']];
const IC={
asrv:'<path d="M4 4h16v16H4z"/><path d="M4 9h16M9 4v16"/>',
psrv:'<path d="M6 2l-3 4v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
sstock:'<path d="M3 7l9-4 9 4-9 4-9-4z"/><path d="M3 12l9 4 9-4"/><path d="M3 17l9 4 9-4"/>',
inbox:'<path d="M22 12h-6l-2 3h-4l-2-3H2"/><path d="M5.5 5h13L22 12v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2v-6z"/>',
wms:'<path d="M3 7l9-4 9 4v10l-9 4-9-4z"/><path d="M3 7l9 4 9-4M12 11v10"/>',proj:'<rect x="3" y="4" width="18" height="4" rx="1"/><rect x="3" y="10" width="12" height="4" rx="1"/><rect x="3" y="16" width="16" height="4" rx="1"/>',bi:'<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',crm:'<circle cx="9" cy="8" r="4"/><path d="M2 21v-2a5 5 0 0 1 5-5h4a5 5 0 0 1 5 5v2M17 3a4 4 0 0 1 0 8M22 21v-2a4 4 0 0 0-3-4"/>',hr:'<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M8 10h8M8 14h5"/>',
mfg:'<path d="M2 20h20V10l-6 4V10l-6 4V4H6v16"/>',qm:'<path d="M9 12l2 2 4-4"/><circle cx="12" cy="12" r="9"/>',
ops:'<path d="M22 12h-4l-3 9L9 3l-3 9H2"/>',
dash:'<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/>',
pos:'<circle cx="9" cy="21" r="1"/><circle cx="20" cy="21" r="1"/><path d="M1 1h4l2.7 13.4a2 2 0 0 0 2 1.6h9.7a2 2 0 0 0 2-1.6L23 6H6"/>',
po:'<path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"/><path d="M3 6h18"/><path d="M16 10a4 4 0 0 1-8 0"/>',
vouch:'<path d="M3 8h18v4H3zM12 8v13M5 12v9h14v-9M8 8a2.5 2.5 0 1 1 4-2 2.5 2.5 0 1 1 4 2"/>',
desk:'<path d="M4 5h16v11H9l-5 4z"/>',
rest:'<path d="M6 3v8M10 3v8M6 7h4M8 11v10M16 3c-2 2-2 6 0 8v10"/>',
work:'<rect x="7" y="2" width="10" height="20" rx="2"/><path d="M11 18h2"/>',
web:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>',
stock:'<path d="M21 16V8a2 2 0 0 0-1-1.7l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.7l7 4a2 2 0 0 0 2 0l7-4a2 2 0 0 0 1-1.7z"/><path d="M3.3 7L12 12l8.7-5M12 22V12"/>',
dos:'<rect x="1" y="3" width="15" height="13"/><path d="M16 8h4l3 3v5h-7z"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/>',
ret:'<path d="M1 4v6h6"/><path d="M3.5 15a9 9 0 1 0 2.1-9.4L1 10"/>',
prods:'<path d="M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L2 12V2h10l8.6 8.6a2 2 0 0 1 0 2.8z"/><path d="M7 7h.01"/>',
partners:'<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>',
acct:'<path d="M12 1v22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
studio:'<path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M1 14h6M9 8h6M17 16h6"/>',
set:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
sales:'<path d="M12 1v22"/><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"/>',
orders:'<path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/>',
trend:'<path d="M23 6l-9.5 9.5-5-5L1 18"/><path d="M17 6h6v6"/>'};
const icon=k=>`<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${IC[k]||''}</svg>`;
const hue=s=>{let n=0;for(const c of String(s))n=(n*31+c.charCodeAt(0))%360;return n};
const avatar=(name,cls)=>`<span class="av ${cls||''}" style="background:hsl(${hue(name)},55%,45%)">${esc((String(name||'?').trim()[0]||'?').toUpperCase())}</span>`;
const short=n=>{n=+n||0;const a=Math.abs(n);return (S.settings.currency||'')+(a>=1e6?(n/1e6).toFixed(1)+'M':a>=1e3?(n/1e3).toFixed(a>=1e4?0:1)+'K':String(Math.round(n)))};
let LOWN=0;
function go(p){page=p;q='';document.body.classList.remove('nav-open');render()}
function setScope(v){S.settings.scope=v;save();render()}
let _qT;function setQ(v){q=v;clearTimeout(_qT);const go=()=>{render();const i=$('#q');if(i){i.focus();i.setSelectionRange(v.length,v.length)}};if(S.products.length>5000&&v)_qT=setTimeout(go,220);else go()}   // on big catalogues wait for a pause in typing
function shell(){$('#co').textContent=S.settings.company;$('#brn').textContent=br().name;document.title=S.settings.company;
 document.body.classList.toggle('guest',!U);
 $('#scw').innerHTML=U&&can('scope.all')?`<label style="display:flex;gap:6px;align-items:center">View<select onchange="setScope(this.value)" style="width:auto"><option value="ALL" ${scope()==='ALL'?'selected':''}>All branches</option>${S.companies.map(c=>`<option value="CO:${c.id}" ${scope()==='CO:'+c.id?'selected':''}>Company: ${esc(c.name)}</option>`).join('')}${S.branches.map(b=>`<option value="${b.id}" ${scope()===b.id?'selected':''}>${esc(b.name)}</option>`).join('')}</select></label>`:'';
 $('#usr').innerHTML=U?`${avatar(U.name)}<span class="nm"><b>${esc(U.name)}</b><small>${ROLES[U.role].label}</small></span><button onclick="logout()" title="Lock the screen">Lock</button>`:'';
 $('#hu').innerHTML=U?`${avatar(U.name)}<div><b>${esc(U.name)}</b><small>${ROLES[U.role].label}</small></div>`:'';
 $('#nav').innerHTML=U?NAV.filter(n=>can('v:'+n[0])).map(n=>`<a class="${page===n[0]?'on':''}" onclick="go('${n[0]}')">${icon(n[0])}<span>${n[1]}</span></a>`).join(''):'';
 {const n=alertCount();$('#bdot').style.display=n>0?'block':'none';$('#bell').title=n>0?n+' alert(s): click to view':'No alerts'}netStat()}
function netStat(){try{offSnap()}catch(e){}const o=navigator.onLine;$('#dot').className='dot'+(o&&CS.state!=='error'&&!(CS.pend>0&&CS.oldest&&now()-CS.oldest>864e5)?'':' off');$('#net').textContent=!o?(CLOUD&&U?'offline · will sync later':'offline'):CLOUD&&U?(CS.pend>0&&CS.oldest&&now()-CS.oldest>864e5?'⚠ '+CS.pend+' unsynced for over 24h':CS.state==='synced'?(CS.pend>0?'online · '+CS.pend+' waiting to save':'online · saved'):CS.state==='error'?'sync problem':'syncing…'):'online';$('#net').title=CS.err||''}
addEventListener('online',netStat);addEventListener('offline',netStat);
let idleT;function bump(){clearTimeout(idleT);if(U&&S&&S.settings.lockMin>0)idleT=setTimeout(logout,S.settings.lockMin*60000)}
['click','keydown','touchstart'].forEach(e=>addEventListener(e,bump));
function render(){
 if(CLOUD&&!U){shell();$('#main').innerHTML=cloudGate();return}
 if(!S.users.length){shell();$('#main').innerHTML=setupPage();return}
 if(!U){shell();$('#main').innerHTML=loginPage();return}
 if(!can('v:'+page))page=homePage();
 shell();$('#main').innerHTML=({dash,pos:posPage,po:poPage,stock:stockPage,web:webPage,work:workPage,rest:restPage,desk:deskPage,log:logPage,rpt:rptPage,adm:admPage,me:mePage,inbox:inboxPage,sstock:sstockPage,psrv:psrvPage,asrv:asrvPage,vouch:vouchPage,dos:dosPage,quotes:quotesPage,sales:salesPage,ops:opsPage,mfg:mfgPage,qm:qmPage,crm:crmPage,hr:hrPage,wms:wmsPage,proj:projPage,bi:biPage,ret:retPage,prods:prodsPage,partners:partnersPage,acct:acctPage,studio:studioPage,set:settingsPage})[page]()}
const ro=()=>scope()==='ALL'||scope().startsWith('CO:')?'<p class="mu">Viewing '+(scope()==='ALL'?'all branches':'a whole company')+'. Actions are recorded for this device\'s branch.</p>':'';
const search=ph=>`<input id="q" placeholder="${ph||'Search…'}" value="${esc(q)}" oninput="setQ(this.value)">`;
const firstN=(arr,f,n)=>{const o=[];for(let i=0;i<arr.length&&o.length<n;i++)if(f(arr[i]))o.push(arr[i]);return o};
const match=(s)=>!q||s.toLowerCase().includes(q.toLowerCase());

/* ============ login / setup ============ */
let fails=0,lockUntil=0;
function setupPage(){return `<div class="login"><div class="pn"><div class="lb"><span class="logo">${icon('dash')}</span>${esc(S.settings.company)}</div><h2>Welcome. Create the administrator</h2><p class="mu">This account manages users, roles and settings. Keep the password safe.</p><div class="fg"><label>Full name<input id="su_n"></label><label>Username<input id="su_u" autocomplete="off"></label><label>Password (min 6)<input id="su_p" type="password"></label><label>Repeat password<input id="su_p2" type="password"></label></div><div class="ac"><button class="b2" onclick="restore()">Restore backup</button><button class="b2" onclick="importSync()">Import sync file</button><button onclick="doSetup()">Create &amp; sign in</button></div></div></div>`}
function doSetup(){if(CLOUD)return cloudSetup();const n=$('#su_n').value.trim(),u=$('#su_u').value.trim(),p=$('#su_p').value;
 if(!n||!u)return alert('Name and username are required');if(p.length<6)return alert('Password must be at least 6 characters');if(p!==$('#su_p2').value)return alert('Passwords do not match');
 const usr=mkUser(n,u,'admin','ALL',p);S.users.push(usr);U=usr;log('admin created');try{sessionStorage.setItem('sr_uid',usr.id)}catch(e){}save();bump();page='dash';render()}
function loginPage(){return `<div class="login"><div class="pn"><div class="lb"><span class="logo">${icon('dash')}</span>${esc(S.settings.company)}</div><h2>Sign in</h2><p class="sub">Enter your details to continue.</p><div class="fg" style="grid-template-columns:1fr"><label>Username<input id="lu" autocomplete="username"></label><label>Password<input id="lpw" type="password" autocomplete="current-password" onkeydown="if(event.key==='Enter')doLogin()"></label></div><div class="ac"><button onclick="doLogin()">Sign in</button></div></div></div>`}
function doLogin(){if(CLOUD)return cloudLogin();if(now()<lockUntil)return alert('Too many attempts. Wait '+Math.ceil((lockUntil-now())/1000)+' seconds.');
 const u=S.users.find(x=>x.username===$('#lu').value.trim().toLowerCase());
 if(!u||u.active===false||u.hash!==hashPw(u,$('#lpw').value)){if(++fails>=5){fails=0;lockUntil=now()+30000}return alert('Wrong username or password')}
 if(u.branchId&&u.branchId!=='ALL'&&u.branchId!==cur())return alert('This user belongs to another branch.');
 fails=0;U=u;try{sessionStorage.setItem('sr_uid',u.id)}catch(e){}log('login');save();bump();page=homePage();render()}
function logout(){if(CLOUD){clearInterval(pollT);S.users=[];CS.state='off';try{sessionStorage.setItem('aso_lock','1')}catch(e){}}U=null;try{sessionStorage.removeItem('sr_uid')}catch(e){}render()}
function fullSignOut(){if(!CLOUD)return logout();const un=U&&U.username;if(!confirm('Sign out completely and forget this device\'s offline access for '+un+'?'))return;
 try{const o=offGet();delete o[un];offSet(o);sessionStorage.removeItem('aso_lock')}catch(e){}DB.signOut().catch(()=>{});clearInterval(pollT);S.users=[];CS.state='off';U=null;render()}

/* ============ generic form ============ */
function fld(f){const v=f.val??'',id='f_'+f.k;
 if(f.type==='select')return `<label>${esc(f.label)}<select id="${id}">${f.opts.map(o=>`<option value="${esc(o[0])}" ${String(o[0])===String(v)?'selected':''}>${esc(o[1])}</option>`).join('')}</select></label>`;
 if(f.type==='textarea')return `<label>${esc(f.label)}<textarea id="${id}" rows="4" style="width:100%">${esc(v)}</textarea></label>`;
 return `<label>${esc(f.label)}<input id="${id}" type="${f.type||'text'}" value="${esc(v)}" ${f.type==='number'?'step="any"':''}></label>`}
function openForm(title,fields,onOk,ok){window._ok=()=>{const o={};fields.forEach(f=>{let v=$('#f_'+f.k).value;if(f.type==='number')v=v===''?0:+v;o[f.k]=v});
 try{if(onOk(o)!==false){closeM();save();render()}}catch(e){alert(e.message)}};
 modal(`<h3>${title}</h3><div class="fg">${fields.map(fld).join('')}</div><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_ok()">${ok||'Save'}</button></div>`)}
const locOpts=(types)=>S.locations.filter(l=>l.branchId===cur()&&!l.del&&!CONT.has(l.type)&&(!types||types.includes(l.type))).map(l=>[l.id,l.name]);
const prodOpts=()=>S.products.filter(p=>!p.del&&!p.arch).map(p=>[p.id,p.sku+' · '+p.name]);

/* ============ dashboard ============ */
function lineChart(vals,labels){const W=620,H=220,L=48,R=14,T=14,B=28,mx=Math.max(1,...vals)*1.15,x=i=>L+(vals.length===1?0:i*(W-L-R)/(vals.length-1)),y=v=>T+(H-T-B)*(1-v/mx);
 const pts=vals.map((v,i)=>[x(i),y(v)]),d=pts.map((p,i)=>(i?'L':'M')+p[0].toFixed(1)+' '+p[1].toFixed(1)).join(' ');
 const grid=[0,.25,.5,.75,1].map(f=>{const v=mx*f,yy=y(v);return `<line class="gl" x1="${L}" x2="${W-R}" y1="${yy}" y2="${yy}"/><text x="${L-8}" y="${yy+4}" text-anchor="end">${short(v)}</text>`}).join('');
 return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Sales for the last 7 days"><defs><linearGradient id="ga" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="var(--ac)" stop-opacity=".28"/><stop offset="1" stop-color="var(--ac)" stop-opacity="0"/></linearGradient></defs>${grid}<path d="${d} L${pts[pts.length-1][0]} ${H-B} L${pts[0][0]} ${H-B}Z" fill="url(#ga)"/><path d="${d}" fill="none" stroke="var(--ac)" stroke-width="2.5" stroke-linejoin="round"/>${pts.map((p,i)=>`<circle cx="${p[0]}" cy="${p[1]}" r="3.5" fill="var(--card)" stroke="var(--ac)" stroke-width="2"><title>${labels[i]}: ${money(vals[i])}</title></circle>`).join('')}${labels.map((l,i)=>`<text x="${x(i)}" y="${H-8}" text-anchor="middle">${l}</text>`).join('')}</svg>`}
const PAL=['#3b82f6','#22c55e','#f59e0b','#a855f7','#ef4444','#94a3b8'];
function donut(rows){const tot=rows.reduce((s,r)=>s+r[1],0);if(!tot)return '<p class="mu">No sales in the last 30 days.</p>';let off=0;const C=2*Math.PI*54;
 const arcs=rows.map((r,i)=>{const len=r[1]/tot*C,s=`<circle cx="70" cy="70" r="54" fill="none" stroke="${PAL[i%PAL.length]}" stroke-width="18" stroke-dasharray="${len.toFixed(2)} ${(C-len).toFixed(2)}" stroke-dashoffset="${(-off).toFixed(2)}" transform="rotate(-90 70 70)"><title>${esc(r[0])}: ${money(r[1])}</title></circle>`;off+=len;return s}).join('');
 return `<div class="donut"><svg viewBox="0 0 140 140" role="img" aria-label="Sales by category">${arcs}<text x="70" y="68" text-anchor="middle" style="font-size:13px;font-weight:700;fill:var(--tx)">${short(tot)}</text><text x="70" y="83" text-anchor="middle" style="font-size:9px">Total sales</text></svg><div class="legend">${rows.map((r,i)=>`<div><i style="background:${PAL[i%PAL.length]}"></i>${esc(r[0])}<span>${Math.round(r[1]/tot*100)}%</span></div>`).join('')}</div></div>`}
function dash(){const T=tot();let val=0;const low=[];
 S.products.forEach(p=>{const n=T[p.id]||0;val+=n*p.cost;if(p.reorder>0&&n<=p.reorder)low.push([p,n])});LOWN=low.length;
 const d0=today(),d1=addDays(d0,-1),salesOn=d=>S.sales.filter(s=>inS(s)&&s.date===d),sumT=a=>a.reduce((s,x)=>s+x.total,0);
 const ts=sumT(salesOn(d0)),ys=sumT(salesOn(d1)),oT=salesOn(d0).length,oY=salesOn(d1).length;
 const pur=d=>S.bills.filter(b=>inS(b)&&b.date===d).reduce((s,b)=>s+b.total,0);
 const prof=d=>{const B_=balR(d,d,{noClose:true});let v=0;for(const a of S.accounts){const x=B_[a.id]||0;if(a.type==='income')v-=x;else if(a.type==='expense')v-=x}return r2(v)};
 const pc=(a,b)=>b?Math.round((a-b)/Math.abs(b)*100):null,chg=(a,b)=>{const p=pc(a,b);return p===null?'<em>no data yesterday</em>':`<em class="${p>=0?'up':'dn_'}">${p>=0?'▲':'▼'} ${Math.abs(p)}% <span class="mu">vs yesterday</span></em>`};
 const ap=S.bills.filter(inS).reduce((a,b)=>a+Math.max(0,billDue(b)),0),ar=S.invoices.filter(inS).reduce((a,b)=>a+Math.max(0,invDue(b)),0);
 const kp=[];
 if(can('v:pos'))kp.push(['sales','#16a34a','#dcfce7','Total sales (today)',money(ts),chg(ts,ys)],['orders','#2563eb','#dbeafe','Total orders',oT,chg(oT,oY)]);
 if(can('v:po')||can('v:acct'))kp.push(['po','#7c3aed','#ede9fe','Total purchases (today)',money(pur(d0)),chg(pur(d0),pur(d1))]);
 if(can('v:acct'))kp.push(['trend','#ea580c','#ffedd5','Profit (today)',money(prof(d0)),chg(prof(d0),prof(d1))]);
 const mini=[['v:stock','Stock value',money(val)],['v:po','Open purchase orders',S.po.filter(x=>inS(x)&&poOpen(x)&&x.status!=='draft').length],['v:dos','Open deliveries',S.dos.filter(x=>inS(x)&&!['delivered','cancelled'].includes(x.status)).length],['v:acct','Payables',money(ap)],['v:acct','Receivables',money(ar)]].filter(x=>can(x[0]));
 const days=Array.from({length:7},(_,i)=>addDays(d0,i-6)),vals=days.map(d=>sumT(salesOn(d))),labs=days.map(d=>new Date(d+'T12:00:00').toLocaleDateString(undefined,{weekday:'short'}));
 const from30=addDays(d0,-29),cat={};S.sales.filter(s=>inS(s)&&s.date>=from30).forEach(s=>s.lines.forEach(l=>{const c=prod(l.p).category||'Uncategorised';cat[c]=(cat[c]||0)+(l.net||0)}));
 let cr=Object.entries(cat).sort((a,b)=>b[1]-a[1]);if(cr.length>5)cr=cr.slice(0,5).concat([['Others',cr.slice(5).reduce((s,x)=>s+x[1],0)]]);
 const hr=new Date().getHours(),greet=hr<12?'Good morning':hr<17?'Good afternoon':'Good evening';
 const act=can('audit')?S.audit.filter(inS).slice(-8).reverse():[];
 return `<h2>${greet}, ${esc(U.name.split(' ')[0])}</h2><p class="sub">Here's what's happening with your business today.</p>${ro()}<div class="tb"><button class="b2" onclick="dailySummary()">Daily summary (share)</button></div>
 ${kp.length?`<div class="cards">${kp.map(k=>`<div class="kpi"><span class="ic" style="background:${k[2]};color:${k[1]}">${icon(k[0])}</span><div><small>${k[3]}</small><b>${k[4]}</b>${k[5]}</div></div>`).join('')}</div>`:''}
 ${can('v:pos')?`<div class="g2"><div class="pn"><h3>Sales overview (last 7 days)</h3>${lineChart(vals,labs)}</div><div class="pn"><h3>Sales by category <span class="mu" style="font-weight:400">· last 30 days</span></h3>${donut(cr)}</div></div>`:''}
 ${mini.length?`<div class="cards">${mini.map(x=>`<div class="card"><small>${x[1]}</small><b>${x[2]}</b></div>`).join('')}</div>`:''}
 ${act.length?`<div class="pn"><h3>Recent activities</h3><div class="tw"><table><tr><th>Time</th><th>Activity</th><th>Details</th></tr>${act.map(a=>`<tr><td class="mu" style="white-space:nowrap">${new Date(a.t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</td><td>${esc(a.act)}<br><span class="mu">${esc(a.user)}</span></td><td>${esc(a.detail)}</td></tr>`).join('')}</table></div></div>`:''}
 ${can('v:stock')?`<div class="pn"><h3>Low stock</h3>${low.length?`<div class="tw"><table><tr><th>Product</th><th>On hand</th><th>Reorder at</th><th>Status</th></tr>${low.map(([p,n])=>`<tr><td>${esc(p.name)}</td><td class="low">${n}</td><td>${p.reorder}</td><td><span class="tag ${n<=0?'expired':'awaiting'}">${n<=0?'Out of stock':'Low stock'}</span></td></tr>`).join('')}</table></div>`:'<span class="mu">Nothing below reorder level.</span>'}</div>`:''}
 ${expPanel()}${S.products.length?'':'<div class="pn">Start in <a href="#" onclick="go(\'prods\');return false">Products</a>: add items, then create a purchase order and receive stock.</div>'}`}

/* ============ products ============ */
function prodForm(id){if(!need('prod.edit'))return;const p=getById('products',id)||{sku:'',name:'',barcode:'',category:'',uom:'pcs',cost:0,price:0,tax:S.settings.taxRate,reorder:0};
 openForm(id?'Edit product':'New product',[{k:'sku',label:'SKU',val:p.sku},{k:'name',label:'Name',val:p.name},{k:'barcode',label:'Barcode',val:p.barcode},{k:'xbc',label:'Extra barcodes (code, or code:units for a carton or pack, comma separated)',val:bcText(p)},{k:'brand',label:'Brand',val:p.brand||''},{k:'maker',label:'Manufacturer',val:p.maker||''},{k:'ptype',label:'Product type',type:'select',opts:PTYPES,val:p.ptype||''},{k:'descr',label:'Description',val:p.descr||''},{k:'img',label:'Image link (https://…)',val:p.img||''},{k:'category',label:'Category',type:'select',opts:[['','(none)']].concat([...new Set(catNames().concat(p.category?[p.category]:[]))].map(c=>[c,c])),val:p.category},{k:'sub',label:'Subcategory (must belong to the category)',type:'select',opts:allSubOpts(),val:p.sub||''},{k:'uom',label:'Unit',val:p.uom},{k:'cost',label:'Cost',type:'number',val:p.cost},{k:'price',label:'Sale price (excl. tax)',type:'number',val:p.price},{k:'tax',label:'Tax %',type:'number',val:p.tax},{k:'reorder',label:'Reorder level',type:'number',val:p.reorder},{k:'max',label:'Reorder up to (max, 0 = auto)',type:'number',val:p.max||0},{k:'vendor',label:'Preferred vendor (for reorders)',type:'select',opts:[['','none']].concat(S.partners.filter(x=>x.type!=='customer').map(x=>[x.id,x.name])),val:p.vendor||''},{k:'track',label:'Tracking',type:'select',opts:[['none','No lot / serial tracking'],['lot','By lot (batch)'],['serial','By serial number']],val:p.track||'none'},{k:'life',label:'Default shelf life in days (0 = no expiry)',type:'number',val:p.life||0}].concat(xf('product',p)),o=>{
 if(!o.sku||!o.name)throw new Error('SKU and name are required');if(o.max>0&&o.max<o.reorder)throw new Error('Max must be at least the reorder level');if(o.life<0)throw new Error('Shelf life cannot be negative');
 if(S.products.some(x=>x.sku===o.sku&&x.id!==id))throw new Error('SKU already exists');checkCatSub(o.category,o.sub);let xb=parseBc(o.xbc);if(o.img&&!/^https?:\/\//i.test(o.img))throw new Error('The image link must start with http:// or https://');
 const packCodes=((p.packs||[]).map(k=>k.barcode).filter(Boolean)),bc=bcCheckProduct(id,[o.barcode].concat(xb.map(x=>x.code),packCodes).filter(Boolean));if(bc.err)throw new Error(bc.err);
 if(bc.warn.length&&!confirm('The check digit looks wrong for: '+bc.warn.join(', ')+'.\n\nCodes like this may not scan at other shops. Save anyway?'))return false;o.barcodes=xb;delete o.xbc;scanBust();
 const x=xsave('product',p,o);let rec=p;if(id)Object.assign(p,o,{x,u:now()});else{rec={id:nid('PR'),...o,x,u:now()};S.products.push(rec)}fire('product.saved',rec)})}
let prodLim=200;function moreProds(){prodLim+=500;render()}
function prodsPage(){const T=tot();const allP=prodList(),pg=allP.slice(0,prodLim),ed=can('prod.edit'),nsel=prodSel.size,allOn=pg.length>0&&pg.every(p=>prodSel.has(p.id)),cats=catNames(),cs=ed?1:0,
 rows=pg.map(p=>`<tr${p.arch?' style="opacity:.6"':''}>${ed?`<td><input type="checkbox" style="width:auto" ${prodSel.has(p.id)?'checked':''} onchange="_psel('${p.id}',this.checked)"></td>`:''}<td>${esc(p.sku)}</td><td>${p.img&&/^https?:/i.test(p.img)?`<img src="${esc(p.img)}" loading="lazy" alt="" style="width:28px;height:28px;object-fit:cover;border-radius:4px;vertical-align:middle;margin-right:6px">`:''}${esc(p.name)}${p.brand?' <small class="mu">'+esc(p.brand)+'</small>':''}${p.arch?' <span class="tag partial">archived</span>':''}</td><td>${esc(p.category)}${p.sub?' › '+esc(p.sub):''}</td>${can('v:cost')?`<td>${money(p.cost)}</td>`:''}<td>${money(p.price)}</td><td class="${p.reorder>0&&(T[p.id]||0)<=p.reorder?'low':''}">${T[p.id]||0} ${esc(p.uom)}</td>${xc('product',p)}<td class="ra">${B('prod.edit',`<button class="b2 sm" onclick="prodForm('${p.id}')">Edit</button>`)}</td></tr>`).join('');
 return `<h2>Products</h2><div class="tb">${search('Search SKU, name, barcode, category')}<select onchange="_pc(this.value)" style="max-width:170px"><option value="">All categories</option><option value="\u0000" ${prodCat==='\u0000'?'selected':''}>(no category)</option>${cats.map(c=>`<option ${c===prodCat?'selected':''}>${esc(c)}</option>`).join('')}</select><select onchange="_pv(this.value)" style="max-width:140px"><option value="active" ${prodView==='active'?'selected':''}>Active</option><option value="arch" ${prodView==='arch'?'selected':''}>Archived</option><option value="all" ${prodView==='all'?'selected':''}>All</option></select>${B('prod.edit','<button onclick="prodForm()">+ Product</button>')}${B('prod.edit','<button class="b2" onclick="catMgr()">Categories</button>')}<button class="b2" onclick="csvProducts()">Export CSV</button>${B('prod.edit','<button class="b2" onclick="_bcAudit()">Barcode check</button>')}${B('prod.edit','<button class="b2" onclick="labelsForm()">Print labels</button>')}${can('prod.edit')?'<button class="b2" onclick="impOpen(\'products\')">Import wizard</button>':''}${B('prod.edit','<button class="b2" onclick="csvImport()">Import CSV</button>')}</div>
 ${nsel?`<div class="pn"><b>${nsel} selected</b> <span class="sp"></span> <button class="sm" onclick="_bEdit()">Edit selected</button> ${prodView==='arch'?'<button class="b2 sm" onclick="_bArch(false)">Restore</button>':'<button class="b2 sm" onclick="_bArch(true)">Archive</button>'} <button class="b2 sm" style="color:var(--er)" onclick="_bDel()">Delete (no transactions only)</button> <button class="b2 sm" onclick="_pselNone()">Clear</button>${nsel<allP.length?` <a href="#" onclick="_pselAll();return false">Select all ${allP.length} matching</a>`:''}</div>`:''}
 <div class="tw pn"><table><tr>${ed?`<th><input type="checkbox" style="width:auto" ${allOn?'checked':''} onchange="_pselPage(this.checked)" title="Select the rows shown"></th>`:''}<th>SKU</th><th>Name</th><th>Category</th>${can('v:cost')?'<th>Cost</th>':''}<th>Price</th><th>On hand</th>${xh('product')}<th></th></tr>${rows||`<tr><td colspan="${9+cs}" class="mu">No products ${prodView==='arch'?'archived':'found'}.</td></tr>`}</table>${allP.length>prodLim?`<p class="mu" style="padding:8px">Showing ${prodLim} of ${allP.length}. Search to narrow the list, or <a href="#" onclick="moreProds();return false">show 500 more</a>. Export CSV always includes every product.</p>`:''}</div>`}
function csvProducts(){const T=tot();const rows=[['sku','name','barcode','category','uom',...(can('v:cost')?['cost']:[]),'price','tax','reorder','on_hand'].concat(xfs('product').map(f=>f.label))].concat(S.products.filter(p=>!p.del).map(p=>[p.sku,p.name,p.barcode,p.category,p.uom,...(can('v:cost')?[p.cost]:[]),p.price,tx(p),p.reorder,T[p.id]||0].concat(xfs('product').map(f=>xcsv(p,f)))));
 dl('products.csv',rows.map(r=>r.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(',')).join('\n'),'text/csv')}


/* ============ batch 2: company details on documents, statements, expenses, ledger, daily summary ============ */
function brandHead(small){const c=S.settings,lg=c.logo?`<img src="${c.logo}" alt="" style="max-height:${small?44:60}px;max-width:200px;display:block;${small?'margin:0 auto 4px':'margin-bottom:4px'}">`:'';
 const l2=[c.addr,[c.phone,c.email].filter(Boolean).join(' · '),c.tin?'Tax ID: '+c.tin:''].filter(Boolean).map(esc).join('<br>');
 return small?`<div style="text-align:center">${lg}<h3 style="margin:0">${esc(c.company)}</h3>${l2?`<p class="mu" style="margin:2px 0">${l2}</p>`:''}</div>`:`<div>${lg}<h2 style="margin:0">${esc(c.company)}</h2>${l2?`<p style="margin:2px 0 8px">${l2}</p>`:''}</div>`}
function brandPanel(){if(!can('settings.edit'))return '';const c=S.settings;
 return `<div class="pn"><h3>Company details (printed on invoices, receipts, statements)</h3><div class="fg"><label>Address<input id="b_addr" value="${esc(c.addr||'')}"></label><label>Phone<input id="b_phone" value="${esc(c.phone||'')}"></label><label>Email<input id="b_email" value="${esc(c.email||'')}"></label><label>Tax ID / TIN / RC number<input id="b_tin" value="${esc(c.tin||'')}"></label><label>Receipt footer message<input id="b_foot" value="${esc(c.footer||'')}"></label><label>Phone country code for WhatsApp<input id="b_cc" value="${esc(c.cc||'234')}"></label><label>Receipt paper<select id="b_w">${[['a4','A4 / normal printer'],['80','80 mm receipt printer'],['58','58 mm receipt printer']].map(o=>`<option value="${o[0]}" ${(c.rcpW||'a4')===o[0]?'selected':''}>${o[1]}</option>`).join('')}</select></label></div>
 <div class="tb">${c.logo?`<img src="${c.logo}" alt="logo" style="max-height:50px"> <button class="b2" onclick="S.settings.logo='';save();render()">Remove logo</button>`:''}<label class="b2" style="cursor:pointer;padding:8px 14px;border-radius:8px">Choose logo<input type="file" accept="image/*" style="display:none" onchange="brandLogo(this.files[0])"></label><button onclick="saveBrand()">Save company details</button></div></div>`}
function saveBrand(){if(!need('settings.edit'))return;const c=S.settings,g=i=>$('#'+i).value.trim();c.addr=g('b_addr');c.phone=g('b_phone');c.email=g('b_email');c.tin=g('b_tin');c.footer=g('b_foot');c.cc=g('b_cc').replace(/\D/g,'')||'234';c.rcpW=$('#b_w').value;log('company details changed');save();render()}
function brandLogo(f){if(!f)return;const im=new Image();im.onload=()=>{const k=Math.min(1,260/im.width,120/im.height),cv=document.createElement('canvas');cv.width=Math.max(1,Math.round(im.width*k));cv.height=Math.max(1,Math.round(im.height*k));cv.getContext('2d').drawImage(im,0,0,cv.width,cv.height);S.settings.logo=cv.toDataURL('image/png');save();render()};im.onerror=()=>alert('That file is not a picture.');im.src=URL.createObjectURL(f)}
const waPhone=ph=>{let d=String(ph||'').replace(/\D/g,'');if(d.startsWith('0'))d=(S.settings.cc||'234')+d.slice(1);return d};
const waOpen=(ph,txt)=>window.open('https://wa.me/'+waPhone(ph)+'?text='+encodeURIComponent(txt),'_blank');
function waReceipt(id){const x=getById('sales',id),c=getById('partners',x.custId)||{};
 waOpen(c.phone,[S.settings.company,'Receipt '+x.no+' · '+x.date,''].concat(x.lines.map(l=>lineName(l).replace(/<[^>]+>/g,'')+' × '+(l.pk?r3(l.q/l.pk):l.q)+'  '+money(l.g??l.q*l.price)),['','Total: '+money(x.total),S.settings.footer||'Thank you for your business']).join('\n'))}

const AXB={};
/* statements */
let stP='',stF='',stT='';
function stmtData(pid,f,t){const inv=S.invoices.filter(i=>i.custId===pid&&inS(i)),bl=S.bills.filter(b=>b.vendorId===pid&&inS(b)),docs=inv.length||!bl.length?inv:[],kind=inv.length||!bl.length?'inv':'bill',D=kind==='inv'?inv:bl,ev=[];
 const byId={};D.forEach(d=>byId[d.id]=d);
 D.forEach(d=>ev.push({d:d.date,t:d.t||0,ref:d.no,txt:d.opening?'Opening balance':kind==='inv'?'Invoice':(d.expense?'Expense bill':'Vendor bill'),ch:d.total,cr:0}));
 S.payments.filter(x=>x.kind===kind&&byId[x.doc]).forEach(x=>ev.push({d:x.date,t:x.t||0,ref:byId[x.doc].no,txt:x.amt>=0?'Payment':'Refund',ch:x.amt<0?-x.amt:0,cr:x.amt>0?x.amt:0}));
 S.returns.filter(r=>r.docKind===kind&&byId[r.docId]).forEach(r=>ev.push({d:r.date,t:r.t||0,ref:r.no,txt:kind==='inv'?'Credit note':'Return to vendor',ch:0,cr:r.credit}));
 ev.sort((a,b)=>a.d.localeCompare(b.d)||a.t-b.t);
 let open=0;ev.forEach(e=>{if(f&&e.d<f)open=r2(open+e.ch-e.cr)});
 let run=open;const rows=ev.filter(e=>(!f||e.d>=f)&&(!t||e.d<=t)).map(e=>(run=r2(run+e.ch-e.cr),{...e,bal:run}));
 return{kind,open,rows,close:run}}
AXB.stmt=()=>{const P=S.partners.filter(x=>x.id!=='P_walkin');if(!stP||!P.some(x=>x.id===stP))stP=(P[0]||{}).id||'';
 const d=stP?stmtData(stP,stF,stT):{kind:'inv',open:0,rows:[],close:0},who=stP?pn(stP):'',cust=d.kind==='inv';
 return `<div class="tb"><select onchange="stP=this.value;render()">${P.map(x=>`<option value="${x.id}" ${x.id===stP?'selected':''}>${esc(x.name)}</option>`).join('')}</select> From <input type="date" value="${stF}" onchange="stF=this.value;render()"> To <input type="date" value="${stT}" onchange="stT=this.value;render()"><button onclick="stmtPrint()">Print</button><button class="b2" onclick="stmtCsv()">CSV</button><button class="b2" onclick="stmtWa()">WhatsApp</button></div>
 <div class="pn"><h3>${cust?'Statement of account':'Supplier account'}: ${esc(who)}</h3><p class="mu">${cust?'Positive balance = the customer owes us.':'Positive balance = we owe the supplier.'}</p><div class="tw"><table><tr><th>Date</th><th>Reference</th><th>Description</th><th class="ra">${cust?'Invoiced':'Billed'}</th><th class="ra">Paid / credited</th><th class="ra">Balance</th></tr>
 <tr><td colspan="5">Opening balance</td><td class="ra">${money(d.open)}</td></tr>${d.rows.map(e=>`<tr><td>${e.d}</td><td>${esc(e.ref)}</td><td>${e.txt}</td><td class="ra">${e.ch?money(e.ch):''}</td><td class="ra">${e.cr?money(e.cr):''}</td><td class="ra">${money(e.bal)}</td></tr>`).join('')}<tr class="tot"><td colspan="5">Closing balance</td><td class="ra">${money(d.close)}</td></tr></table></div></div>`};
function stmtPrint(){const d=stmtData(stP,stF,stT),c=getById('partners',stP)||{};
 printDoc(docHTML((d.kind==='inv'?'Statement of account: ':'Supplier account: ')+esc(c.name),`${stF||'start'} to ${stT||today()} · printed ${today()}`,['Date','Reference','Description',d.kind==='inv'?'Invoiced':'Billed','Paid / credited','Balance'],[['','','Opening balance','','',money(d.open)]].concat(d.rows.map(e=>[e.d,esc(e.ref),e.txt,e.ch?money(e.ch):'',e.cr?money(e.cr):'',money(e.bal)])).concat([['','','<b>Closing balance</b>','','','<b>'+money(d.close)+'</b>']])))}
function stmtCsv(){const d=stmtData(stP,stF,stT);dlCsv('statement-'+pn(stP).replace(/\W+/g,'-')+'.csv',[['Date','Reference','Description','Charges','Paid/credited','Balance'],['','','Opening balance','','',d.open]].concat(d.rows.map(e=>[e.d,e.ref,e.txt,e.ch||'',e.cr||'',e.bal])).concat([['','','Closing balance','','',d.close]]))}
function stmtWa(){const d=stmtData(stP,stF,stT),c=getById('partners',stP)||{};waOpen(c.phone,`${S.settings.company}\nStatement for ${c.name}\nBalance ${d.kind==='inv'?'owed to us':'we owe'}: ${money(d.close)}\nas at ${today()}`)}

/* expenses */
let exF='',exT='';
const expAccs=()=>S.accounts.filter(a=>a.type==='expense'&&!['5000','5100','5200','5300','5400'].includes(a.id)).sort((a,b)=>a.id.localeCompare(b.id));
function expForm(){if(!need('bill.create'))return;
 openForm('Record an expense',[{k:'date',label:'Date',type:'date',val:today()},{k:'acc',label:'Expense type',type:'select',opts:expAccs().map(a=>[a.id,a.id+' · '+a.name]),val:'6000'},{k:'memo',label:'Description'},{k:'amt',label:'Amount (before tax)',type:'number',val:0},{k:'vat',label:'Tax % included on top (0 if none)',type:'number',val:0},{k:'an',label:'Analytic account (project or department)',type:'select',opts:anOpts()},
  {k:'vendor',label:'Paid to / owed to',type:'select',opts:[['','— nobody (paid at once) —']].concat(S.partners.filter(x=>x.type!=='customer').map(x=>[x.id,x.name]))},{k:'pay',label:'Paid now from',type:'select',opts:[['','Not paid yet (owe it)']].concat(payOpts())}],o=>{
  if(!/^\d{4}-\d{2}-\d{2}$/.test(o.date))throw new Error('Choose a date');if(!o.memo.trim())throw new Error('Describe the expense');if(!(o.amt>0))throw new Error('Amount must be more than zero');if(o.vat<0||o.vat>100)throw new Error('Tax must be 0-100');
  if(!o.pay&&!o.vendor)throw new Error('If it is not paid yet, choose who it is owed to');
  const vat=r2(o.amt*o.vat/100),total=r2(o.amt+vat),n0=S.journals.length;
  const bill={id:nid('BL'),no:nextNo('BILL'),branchId:cur(),poId:'',vendorId:o.vendor,date:o.date,t:now(),net:r2(o.amt),tax:vat,total,expense:true,expAcc:o.acc,memo:o.memo.trim(),u:now()};
  try{je(bill.no,o.memo.trim(),[{acc:o.acc,dr:o.amt,an:o.an},{acc:'1300',dr:vat},{acc:'2100',cr:total}],{date:o.date});
   if(o.pay){S.payments.push({id:nid('PY'),kind:'bill',doc:bill.id,amt:total,acc:o.pay,date:o.date,t:now(),branchId:cur(),by:U.id});je('Pay bill '+bill.no,'Payment',[{acc:'2100',dr:total},{acc:o.pay,cr:total}],{date:o.date})}}
  catch(e){S.journals.length=n0;throw e}
  S.bills.push(bill);log('expense',bill.no+' '+o.memo+' '+total)})}
AXB.exp=()=>{const L=S.bills.filter(b=>b.expense&&inS(b)&&(!exF||b.date>=exF)&&(!exT||b.date<=exT)).sort((a,b)=>b.date.localeCompare(a.date)||b.t-a.t),by={};L.forEach(b=>{const n=(getById('accounts',b.expAcc)||{}).name||b.expAcc;by[n]=r2((by[n]||0)+b.net)});
 return `<div class="tb">${B('bill.create','<button onclick="expForm()">+ Expense</button>')} From <input type="date" value="${exF}" onchange="exF=this.value;render()"> To <input type="date" value="${exT}" onchange="exT=this.value;render()"></div>
 ${Object.keys(by).length?`<div class="pn"><h3>By type</h3><div class="tw"><table>${Object.entries(by).map(([k,v])=>`<tr><td>${esc(k)}</td><td class="ra">${money(v)}</td></tr>`).join('')}<tr class="tot"><td>Total before tax</td><td class="ra">${money(L.reduce((a,b)=>a+b.net,0))}</td></tr></table></div></div>`:''}
 <div class="tw pn"><table><tr><th>Date</th><th>No.</th><th>Type</th><th>Description</th><th>Paid to</th><th class="ra">Total</th><th>Status</th></tr>${L.map(b=>{const d=billDue(b);return `<tr><td>${b.date}</td><td>${b.no}</td><td>${esc((getById('accounts',b.expAcc)||{}).name||'')}</td><td>${esc(b.memo)}</td><td>${b.vendorId?esc(pn(b.vendorId)):''}</td><td class="ra">${money(b.total)}</td><td>${d===0?'<span class="tag received">paid</span>':`<span class="low">owing ${money(d)}</span>`}</td></tr>`}).join('')||'<tr><td colspan="7" class="mu">No expenses recorded.</td></tr>'}</table></div>`};

/* account ledger */
let ledA='',ledF='',ledT='';
function ledData(id,f,t){const a=getById('accounts',id);let open=0;const rows=[];
 S.journals.filter(inS).sort((x,y)=>x.date.localeCompare(y.date)||x.t-y.t).forEach(j=>j.lines.forEach(l=>{if(l.acc!==id)return;const v=r2(l.dr-l.cr);if(f&&j.date<f)open=r2(open+v);else if(!t||j.date<=t)rows.push({d:j.date,no:j.no,ref:j.ref,memo:j.memo,dr:l.dr,cr:l.cr,v})}));
 let run=open;rows.forEach(r=>{run=r2(run+r.v);r.bal=nat(a,run)});return{a,open:nat(a,open),rows,close:nat(a,run)}}
AXB.led=()=>{const A=S.accounts.slice().sort((a,b)=>a.id.localeCompare(b.id));if(!ledA||!A.some(a=>a.id===ledA))ledA=(A.find(a=>a.id==='1000')||A[0]).id;const d=ledData(ledA,ledF,ledT);
 return `<div class="tb"><select onchange="ledA=this.value;render()">${A.map(a=>`<option value="${a.id}" ${a.id===ledA?'selected':''}>${a.id} · ${esc(a.name)}</option>`).join('')}</select> From <input type="date" value="${ledF}" onchange="ledF=this.value;render()"> To <input type="date" value="${ledT}" onchange="ledT=this.value;render()"><button onclick="ledPrint()">Print</button><button class="b2" onclick="ledCsv()">CSV</button></div>
 <div class="pn"><h3>${esc(d.a.name)} ledger</h3><div class="tw"><table><tr><th>Date</th><th>Journal</th><th>Reference</th><th class="ra">Debit</th><th class="ra">Credit</th><th class="ra">Balance</th></tr><tr><td colspan="5">Opening balance</td><td class="ra">${money(d.open)}</td></tr>${d.rows.map(r=>`<tr><td>${r.d}</td><td>${r.no}</td><td>${esc(r.ref)}<br><span class="mu">${esc(r.memo)}</span></td><td class="ra">${r.dr?money(r.dr):''}</td><td class="ra">${r.cr?money(r.cr):''}</td><td class="ra">${money(r.bal)}</td></tr>`).join('')}<tr class="tot"><td colspan="5">Closing balance</td><td class="ra">${money(d.close)}</td></tr></table></div></div>`};
function ledPrint(){const d=ledData(ledA,ledF,ledT);printDoc(docHTML('Ledger: '+esc(d.a.id+' '+d.a.name),`${ledF||'start'} to ${ledT||today()}`,['Date','Journal','Reference','Debit','Credit','Balance'],[['','','Opening balance','','',money(d.open)]].concat(d.rows.map(r=>[r.d,r.no,esc(r.ref+' '+r.memo),r.dr?money(r.dr):'',r.cr?money(r.cr):'',money(r.bal)])).concat([['','','<b>Closing balance</b>','','','<b>'+money(d.close)+'</b>']])))}
function ledCsv(){const d=ledData(ledA,ledF,ledT);dlCsv('ledger-'+d.a.id+'.csv',[['Date','Journal','Reference','Memo','Debit','Credit','Balance'],['','','','Opening balance','','',d.open]].concat(d.rows.map(r=>[r.d,r.no,r.ref,r.memo,r.dr||'',r.cr||'',r.bal])).concat([['','','','Closing balance','','',d.close]]))}

/* owner's daily summary */
let dsD='';
function dsText(d){const sl=S.sales.filter(x=>inS(x)&&x.date===d),sum=a=>r2(a.reduce((t,x)=>t+x,0)),by={};
 sl.forEach(x=>(x.pays||[{m:x.method,amt:x.total}]).forEach(y=>{by[y.m]=r2((by[y.m]||0)+y.amt)}));
 const inP=sum(S.payments.filter(x=>x.kind==='inv'&&x.date===d&&inS(x)).map(x=>x.amt)),outP=sum(S.payments.filter(x=>x.kind==='bill'&&x.date===d&&inS(x)).map(x=>x.amt));
 const ex=S.bills.filter(b=>b.expense&&b.date===d&&inS(b)),T=tot(),low=S.products.filter(p=>!pHidden(p)&&p.reorder>0&&(T[p.id]||0)<=p.reorder),soon=addDays(today(),30);
 const exp_=lotRowsAll().filter(r=>r.q>0&&r.exp&&r.exp<=soon),ar=sum(S.invoices.filter(inS).map(i=>Math.max(0,invDue(i)))),ap=sum(S.bills.filter(inS).map(b=>Math.max(0,billDue(b)))),tr=S.xfers.filter(x=>x.status==='sent'&&(scope()==='ALL'||x.from===scope()||x.to===scope()));
 return [S.settings.company+' · '+(scope()==='ALL'?'All branches':scope().startsWith('CO:')?'Company: '+((S.companies.find(c=>c.id===scope().slice(3))||{}).name||'?'):brName(scope())),'Daily summary for '+d,'',
  'Sales: '+money(sum(sl.map(x=>x.total)))+' ('+sl.length+' orders)'].concat(Object.entries(by).map(([m,v])=>'   '+(MLAB[m]||m)+': '+money(v)),
  ['Customer payments received: '+money(inP),'Supplier payments made: '+money(outP),'Expenses recorded: '+money(sum(ex.map(b=>b.total)))+' ('+ex.length+')','','Customers owe us: '+money(ar),'We owe suppliers: '+money(ap),
  'Low or out-of-stock items: '+low.length+(low.length?' ('+low.slice(0,5).map(p=>p.name).join(', ')+(low.length>5?'…':'')+')':''),'Stock expiring within 30 days: '+exp_.length+' lot(s)','Transfers in transit: '+tr.length]).join('\n')}
function dailySummary(d){dsD=d||dsD||today();const t=dsText(dsD);
 modal(`<h3>Daily summary</h3><div class="tb"><input type="date" value="${dsD}" onchange="dailySummary(this.value)"></div><pre id="dst" style="white-space:pre-wrap;font:inherit">${esc(t)}</pre><div class="ac"><button class="b2" onclick="closeM()">Close</button><button class="b2" onclick="navigator.clipboard&&navigator.clipboard.writeText($('#dst').textContent)">Copy</button><button class="b2" onclick="printDoc('<pre>'+esc($('#dst').textContent)+'</pre>')">Print</button><button onclick="waOpen('',$('#dst').textContent)">Send by WhatsApp</button></div>`)}


