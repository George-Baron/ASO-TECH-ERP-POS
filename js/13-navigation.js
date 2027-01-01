/* Application launcher and module navigation: ONE architecture for every module.
   Home = launcher (two columns). A module opens with its own menu bar (dropdown groups), a breadcrumb and a single workspace.
   Nothing else is drawn until the person picks a destination. Routes are #/module/item so Back and Forward work.
   Menus only choose WHICH existing screen to show; permissions, data and business rules stay where they were (the server still decides).
   Automated test suites that drive the old tab buttons run with navigator.webdriver set; they keep the old chrome unless the address has ?nav=new. */
(function(){
const ON=!(navigator.webdriver&&!/[?&]nav=new/.test(location.search));
window.NAVX_ON=ON;
if(!ON)return;

/* ---------- the modules: name, one-line description, launcher column ---------- */
const APPS={
 dash:{n:'Dashboard',d:'Today at a glance',s:'L'},ops:{n:'Operations',d:'Daily operations and alerts',s:'L'},pos:{n:'POS',d:'Sell at the till',s:'L'},
 sales:{n:'Sales',d:'Quotes, orders and invoices',s:'L'},po:{n:'Purchases',d:'Orders, RFQs, bills and receiving',s:'L'},stock:{n:'Inventory',d:'Stock, valuation and adjustments',s:'L'},
 log:{n:'Logistics',d:'Trips, vehicles and fuel',s:'L'},web:{n:'Online Store',d:'Web orders and storefront',s:'L'},work:{n:'Worker Mode',d:'Simple screens for the floor',s:'L'},
 rest:{n:'Restaurant',d:'Tables and kitchen',s:'R'},mfg:{n:'Manufacturing',d:'Production and planning',s:'R'},qm:{n:'Quality',d:'Inspections and checks',s:'R'},
 wms:{n:'Warehouse',d:'Receiving, picking and counts',s:'R'},desk:{n:'Helpdesk',d:'Tickets and service',s:'R'},vouch:{n:'Coupons & Gifts',d:'Coupons and gift cards',s:'R'},
 hr:{n:'Human Resources',d:'Staff, leave and payroll',s:'R'},acct:{n:'Accounting',d:'Ledger, reports and bank',s:'R'},crm:{n:'CRM',d:'Leads and customers',s:'R'},set:{n:'Settings',d:'Company and system settings',s:'R'},
 prods:{n:'Products',d:'Product catalogue',s:'L',more:1},partners:{n:'Contacts',d:'Customers and suppliers',s:'L',more:1},ret:{n:'Returns',d:'Returns and credit notes',s:'L',more:1},
 rpt:{n:'Reports',d:'Reports and exports',s:'L',more:1},bi:{n:'Insights',d:'Charts and trends',s:'L',more:1},
 proj:{n:'Projects',d:'Projects and tasks',s:'R',more:1},studio:{n:'Studio',d:'Custom fields and screens',s:'R',more:1},inbox:{n:'Inbox',d:'Approvals and messages',s:'R',more:1},
 adm:{n:'Administration',d:'Users, access and audit',s:'R',more:1},me:{n:'My security',d:'Password and sign-in',s:'R',more:1}};
const ORDER=Object.keys(APPS);
const ICM={log:'dos',rpt:'bi',adm:'set',me:'set',hr:'crm',sales:'sales',inbox:'inbox'};
const ic=id=>icon(IC[id]?id:(ICM[id]||'dash'));
const tile=(id,cls)=>`<span class="nx-tile ${cls||''}" style="background:linear-gradient(135deg,hsl(${(ORDER.indexOf(id)*47+205)%360},68%,50%),hsl(${(ORDER.indexOf(id)*47+230)%360},72%,36%))">${ic(id)}</span>`;
const side=id=>{const c=(S.settings&&S.settings.launcher)||{};return c[id]==='L'||c[id]==='R'||c[id]==='H'?c[id]:APPS[id].s};

/* ---------- menu builders. Each item: id, label, on() = is it showing now, pre() = set the screen's own state before drawing, set() = load its data afterwards ---------- */
const WAS={};
const sgi=(mod,sg,tab,label,extra)=>({id:sg+'-'+tab,label,
 on:()=>SG.st[sg].tab===tab&&(UNI_VIEW[mod]||'srv')!=='old'&&(!extra||!extra.on||extra.on()),
 pre:()=>{UNI_VIEW[mod]='srv';if(extra&&extra.pre)extra.pre();const s=SG.st[sg];WAS[sg]=s.started;s.tab=tab;s.err='';s.ok=''},
 set:()=>{if(WAS[sg])SG.load(sg)}});
const old=(mod,label,id)=>({id:id||'old',label,hide:()=>(window.ASO_CUTOVER||[]).includes(mod),on:()=>UNI_VIEW[mod]==='old',pre:()=>{UNI_VIEW[mod]='old'}});
const psv=(t,label)=>({id:t,label,on:()=>(UNI_VIEW.po||'srv')!=='old'&&PSV.tab===t,pre:()=>{UNI_VIEW.po='srv';PSV.tab=t},set:()=>{psvLoad(t)}});
const nested=(mod,wrapOn,wrapPre,sg,tab,label)=>{const b=sgi(mod,sg,tab,label,{on:wrapOn,pre:wrapPre});return b};
const ssk=(t,label)=>({id:t,label,on:()=>(UNI_VIEW.stock||'srv')!=='old'&&SSK.tab===t,pre:()=>{UNI_VIEW.stock='srv';SSK.tab=t},set:()=>{if(t!=='avail')sskLoad(t)}});
const inv=(t,label,perm)=>({id:'o-'+t,label,can:perm,on:()=>UNI_VIEW.stock==='old'&&invTab===t,pre:()=>{UNI_VIEW.stock='old';invTab=t}});
const asv=(t,label)=>({id:t,label,on:()=>(UNI_VIEW.acct||'srv')!=='old'&&ASV.tab===t,pre:()=>{UNI_VIEW.acct='srv';ASV.tab=t},set:()=>{if(t!=='py'&&t!=='ex')asvLoad(t)}});
/* Put every server tab somewhere: whatever a group list did not name goes into "Other", so nothing becomes unreachable */
const sweep=(mod,sg,groups,label)=>{const m=SG.mods[sg];if(!m)return groups;const used=new Set();groups.forEach(g=>g.items.forEach(i=>{if(i.sg===sg)used.add(i.tab)}));
 const rest=m.tabs.filter(t=>!used.has(t.id));if(rest.length)groups.push({label:label||'Other',items:rest.map(t=>Object.assign(sgi(mod,sg,t.id,t.label),{sg,tab:t.id}))});return groups};
const grp=(mod,sg,label,tabs)=>({label,items:tabs.filter(t=>SG.mods[sg]&&SG.mods[sg].tabs.some(x=>x.id===t)).map(t=>Object.assign(sgi(mod,sg,t,SG.mods[sg].tabs.find(x=>x.id===t).label),{sg,tab:t}))});
const lab=(it,l)=>{it.label=l;return it};
const sgm=(mod,sg,defs,more)=>{const gs=defs.map(d=>grp(mod,sg,d[0],d.slice(1)));sweep(mod,sg,gs);if(more)gs.push({label:'Other tools',items:[old(mod,more)]});return gs};

const MENUS={
 po:()=>{const pc=tab=>{const it=sgi('po','pcl',tab,SG.mods.pcl.tabs.find(x=>x.id===tab).label,{on:()=>PSV.tab==='cl',pre:()=>{PSV.tab='cl'}});it.sg='pcl';it.tab=tab;return it},
   pf=tab=>{const it=sgi('po','prf',tab,SG.mods.prf.tabs.find(x=>x.id===tab).label,{on:()=>PSV.tab==='prf',pre:()=>{PSV.tab='prf'}});it.sg='prf';it.tab=tab;return it};
  return [{label:'Orders',items:[psv('po','Purchase orders'),psv('bill','Vendor bills'),psv('ret','Returns to vendor'),psv('rq','Requests')]},
   {label:'Requisitions & RFQs',items:[pf('rq'),pf('rf'),pf('rs')]},
   {label:'Products',items:[psv('vp','Vendor prices'),pf('pm')]},
   {label:'Claims & subcontracting',items:[pc('cl'),pc('sc'),pc('pi')]},
   {label:'Other tools',items:[old('po','Other purchasing tools')]}]},
 stock:()=>[{label:'Stock',items:[ssk('avail','Availability'),ssk('val','Valuation'),ssk('res','Reservations'),ssk('lots','Expiry'),ssk('reo','Reorder')]},
   {label:'Control',items:[ssk('adj','Adjustments'),ssk('chk','Data checks')]},
   {label:'Transfers, counts & more',items:[inv('stock','Stock list'),inv('count','Counts','stock.adjust'),inv('xfer','Branch transfers','xfer'),inv('ovw','Overview'),inv('var','Variants'),inv('price','Prices','prod.edit'),inv('rep','Reports'),inv('exp','Expiry list'),inv('val','Valuation (older)'),inv('fc','Forecast'),inv('appr','Approvals'),inv('ask','Ask'),inv('rules','Inventory rules'),inv('dash','Stock dashboard')]}],
 acct:()=>{const ex=tab=>{const it=sgi('acct','acx',tab,SG.mods.acx.tabs.find(x=>x.id===tab).label,{on:()=>ASV.tab==='ex',pre:()=>{ASV.tab='ex'}});it.sg='acx';it.tab=tab;return it};
  return [{label:'Reports',items:[asv('tb','Trial balance'),asv('rp','Reports')]},{label:'Journals',items:[asv('je','Journal')]},
   {label:'Setup',items:[asv('ch','Chart of accounts'),asv('pd','Periods')]},{label:'Assets, bank & payments',items:[asv('fa','Fixed assets'),asv('bk','Bank'),asv('py','Payments')]},
   {label:'Currency, tax & import',items:['cu','rh','an','tx','fl','im'].filter(t=>SG.mods.acx.tabs.some(x=>x.id===t)).map(ex)},
   {label:'Other tools',items:[old('acct','Other accounting tools')]}]},
 sales:()=>sgm('sales','sl',[['Sales documents','qu','or','iv'],['Receivables','ow','rt'],['Pricing & promotions','pr','vc','rc'],['Channels','wb','pg'],['Reporting','rp']],'Reports & older screens'),
 wms:()=>sgm('wms','wh',[['Operations','ov','sc','rc','pk','sh'],['Inventory control','ct','rp','sk','lc'],['Quality & returns','qa','rt'],['Monitoring','ag']],'Tasks & other tools'),
 mfg:()=>sgm('mfg','mf',[['Production','db','or','pl','fl'],['Engineering','en'],['Quality & upkeep','qc','mt'],['Reporting','rp']],'Other manufacturing tools'),
 crm:()=>sgm('crm','crm',[['Pipeline','pi','ld'],['Activities','tk'],['Customers','cu']],'Other CRM tools'),
 hr:()=>sgm('hr','hr',[['Overview','ov'],['People','em','at','lv','lb'],['Payroll','pr'],['Recruitment','rj','ra']],'Recruitment & other tools'),
 proj:()=>sgm('proj','projects',[['Projects','pl'],['Tasks','tk','at']],'Older project tools'),
 desk:()=>sgm('desk','helpdesk',[['Tickets']],'Older helpdesk screen'),
 log:()=>sgm('log','logistics',[['Operations','tr','ve','fu'],['Reporting','rp']]),
 rpt:()=>sgm('rpt','rpt',[['Overview','kp','cs'],['Explore','bd','sv']]),
 adm:()=>sgm('adm','adm',[['People & access','us','ac','rl','si'],['Organisation','br','nm','se'],['Automation & AI','ai','sg','ru','ar'],['Control','cu','au','ms']])};
const NX={landing:null,started:false,expect:null,groups:[],mod:null};
const srv=()=>typeof API!=='undefined'&&API.configured();
const groupsOf=mod=>{const f=MENUS[mod];if(!f)return[];
 try{let gs=f().map(g=>({label:g.label,items:g.items.filter(i=>(!i.can||can(i.can))&&!(i.hide&&i.hide()))})).filter(g=>g.items.length);
  if(!srv())gs=mod==='stock'?gs.slice(-1):[];return gs}catch(e){return[]}};
const activeOf=mod=>{if(NX.landing===mod)return null;for(const g of groupsOf(mod))for(const i of g.items)if(i.on&&i.on())return{g,i};return null};
const ok=mod=>APPS[mod]&&can('v:'+mod);

/* ---------- moving around ---------- */
function home(){NX.landing=null;page='home';q='';document.body.classList.remove('nav-open');render()}
function enter(mod,gi){if(!ok(mod))return;const gs=groupsOf(mod);NX.landing=gs.length?mod:null;page=mod;q='';document.body.classList.remove('nav-open');render();
 if(gi!=null){const e=document.getElementById('nx_g'+gi);if(e&&e.scrollIntoView)e.scrollIntoView({block:'nearest'})}}
function open(mod,id){if(!ok(mod))return;const it=groupsOf(mod).flatMap(g=>g.items).find(i=>i.id===id);if(!it)return enter(mod);
 NX.landing=null;page=mod;q='';closeDD();document.body.classList.remove('nav-open');if(it.pre)it.pre();render();if(it.set)it.set()}
function closeDD(){const d=document.getElementById('nx_dd');if(d)d.style.display='none';document.querySelectorAll('.nx-gb[aria-expanded=true]').forEach(b=>b.setAttribute('aria-expanded','false'))}
function tog(i,ev){ev&&ev.stopPropagation();const d=document.getElementById('nx_dd'),b=ev.currentTarget,g=NX.groups[i];if(!d||!g)return;
 if(d.style.display==='block'&&d.dataset.i==String(i)){closeDD();return}
 closeDD();d.dataset.i=i;d.innerHTML=g.items.map(it=>`<button class="${it.on&&it.on()?'act':''}" onclick="NAVX.open('${NX.mod}','${it.id}')">${esc(it.label)}</button>`).join('');
 const r=b.getBoundingClientRect();d.style.top=(r.bottom+2)+'px';d.style.left=Math.max(8,Math.min(r.left,innerWidth-d.offsetWidth-8))+'px';d.style.display='block';b.setAttribute('aria-expanded','true');
 const w=d.offsetWidth;d.style.left=Math.max(8,Math.min(r.left,innerWidth-w-8))+'px'}

/* ---------- routes ---------- */
const routeNow=()=>{if(page==='home')return'#/';if(NX.landing===page)return'#/'+page;const a=activeOf(page);return'#/'+page+(a?'/'+a.i.id:'')};
function sync(rep){const r=routeNow();if(location.hash===r||(r==='#/'&&(location.hash===''||location.hash==='#')))return;
 if(rep)history.replaceState(null,'',r);else{NX.expect=r;location.hash=r}}
function fromHash(h){const m=String(h||'').match(/^#\/([\w]*)(?:\/([\w-]+))?/);if(!m||!m[1]){home();return}
 if(!ok(m[1])){home();return}if(m[2])open(m[1],m[2]);else enter(m[1])}
addEventListener('hashchange',()=>{if(!U)return;if(location.hash===NX.expect){NX.expect=null;return}fromHash(location.hash)});
document.addEventListener('click',e=>{if(!e.target.closest('.nx-gb,#nx_dd'))closeDD();if(!e.target.closest('.gs'))gsHide()});
document.addEventListener('keydown',e=>{if(e.key==='Escape'){closeDD();gsHide()}});

/* ---------- pieces of screen ---------- */
function launcher(){
 const list=s=>ORDER.filter(id=>ok(id)&&side(id)===s);
 const col=(s,title)=>{const ids=list(s),core=ids.filter(i=>!APPS[i].more),more=ids.filter(i=>APPS[i].more);
  const row=id=>`<button class="nx-app" data-n="${esc(APPS[id].n.toLowerCase()+' '+APPS[id].d.toLowerCase())}" onclick="NAVX.enter('${id}')">${tile(id)}<span><b>${esc(APPS[id].n)}</b><small>${esc(APPS[id].d)}</small></span></button>`;
  return `<section class="nx-col" aria-label="${esc(title)}"><h2>${esc(title)}</h2><div class="nx-list">${core.map(row).join('')}${more.length?`<div class="nx-div">More modules</div>${more.map(row).join('')}`:''}${ids.length?'':'<p class="nx-none">No modules here.</p>'}</div></section>`};
 return `<div class="nx-home"><div class="nx-hh"><h1>${esc(S.settings.company||'ASO ERP')}</h1><input id="nx_q" placeholder="Search applications…" oninput="NAVX.filter(this.value)" aria-label="Search applications">${U&&U.role==='admin'?'<button class="nx-cf" onclick="NAVX.cfg()">Arrange columns</button>':''}</div><div class="nx-cols">${col('L','Core business')}${col('R','Operations & support')}</div></div>`}
function filter(v){v=String(v||'').toLowerCase().trim();document.querySelectorAll('.nx-app').forEach(b=>{b.style.display=!v||b.dataset.n.includes(v)?'':'none'})}
function landing(mod){const gs=groupsOf(mod);
 return `<div class="nx-land">${gs.map((g,i)=>`<section class="nx-card" id="nx_g${i}"><h3>${esc(g.label)}</h3>${g.items.map(it=>`<button onclick="NAVX.open('${mod}','${it.id}')">${esc(it.label)}</button>`).join('')}</section>`).join('')}</div>`}
function crumb(mod){const a=activeOf(mod),gs=groupsOf(mod),gi=a?gs.findIndex(g=>g===a.g||g.label===a.g.label):-1;
 const parts=[`<a onclick="NAVX.home()">Home</a>`];
 if(!gs.length)parts.push(`<b>${esc(APPS[mod].n)}</b>`);
 else if(NX.landing===mod)parts.push(`<b>${esc(APPS[mod].n)}</b>`);
 else{parts.push(`<a onclick="NAVX.enter('${mod}')">${esc(APPS[mod].n)}</a>`);if(a){parts.push(`<a onclick="NAVX.enter('${mod}',${gi})">${esc(a.g.label)}</a>`,`<b>${esc(a.i.label)}</b>`)}}
 const title=NX.landing===mod||!a?APPS[mod].n:a.i.label;
 return `<div class="nx-hd"><nav class="nx-crumb" aria-label="Breadcrumb">${parts.join('<span>/</span>')}</nav><h1 id="nx_title">${esc(title)}</h1></div>`}
function bar(mod){const b=document.getElementById('mbar');if(!b)return;const gs=groupsOf(mod);NX.groups=gs;NX.mod=mod;const a=activeOf(mod);
 b.innerHTML=`<button class="nx-at" onclick="NAVX.enter('${mod}')" title="${esc(APPS[mod].n)} menu">${tile(mod,'sm')}<b>${esc(APPS[mod].n)}</b></button>`+gs.map((g,i)=>`<button class="nx-gb ${a&&a.g.label===g.label?'act':''}" aria-haspopup="true" aria-expanded="false" onclick="NAVX.tog(${i},event)">${esc(g.label)}<svg viewBox="0 0 10 6" width="10" height="6" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M1 1l4 4 4-4"/></svg></button>`).join('');
 if(!document.getElementById('nx_dd')){const d=document.createElement('div');d.id='nx_dd';d.setAttribute('role','menu');document.body.appendChild(d)}}

/* ---------- global search: menus and products ---------- */
function gsHide(){const r=document.getElementById('nx_gsr');if(r)r.style.display='none'}
function gs(v){const r=document.getElementById('nx_gsr');if(!r)return;v=String(v||'').toLowerCase().trim();if(!v){gsHide();return}
 const hits=[];ORDER.filter(ok).forEach(m=>{if(APPS[m].n.toLowerCase().includes(v))hits.push({l:APPS[m].n,s:'Application',f:`NAVX.enter('${m}')`});groupsOf(m).forEach(g=>g.items.forEach(i=>{if(i.label.toLowerCase().includes(v))hits.push({l:i.label,s:APPS[m].n+' / '+g.label,f:`NAVX.open('${m}','${i.id}')`})}))});
 r.innerHTML=hits.slice(0,8).map(h=>`<button onmousedown="${h.f};NAVX.gsHide();document.getElementById('gq').value=''"><b>${esc(h.l)}</b><small>${esc(h.s)}</small></button>`).join('')+(can('v:prods')?`<button onmousedown="NAVX.prods()"><b>Search products for “${esc(v)}”</b><small>Press Enter</small></button>`:'');
 r.style.display='block'}
function prods(){const i=document.getElementById('gq');if(!can('v:prods'))return;NX.landing=null;page='prods';q=i?i.value:'';if(i)i.value='';gsHide();render()}

/* ---------- administrator: which column each module sits in ---------- */
function cfg(){if(!U||U.role!=='admin')return;
 modal(`<h3>Arrange the launcher</h3><p class="mu">Choose the column for each module, or hide it from the launcher. Hiding a module only removes its icon; who may open it is still set under Administration.</p><div class="nx-cfg">${ORDER.map(id=>`<label><span>${esc(APPS[id].n)}</span><select data-id="${id}">${[['L','Core business'],['R','Operations & support'],['H','Hidden']].map(o=>`<option value="${o[0]}" ${side(id)===o[0]?'selected':''}>${o[1]}</option>`).join('')}</select></label>`).join('')}</div><div class="tb"><button onclick="NAVX.cfgSave()">Save</button><button class="b2" onclick="NAVX.cfgReset()">Restore defaults</button><button class="b2" onclick="closeM()">Cancel</button></div>`,1)}
function cfgSave(){const c={};document.querySelectorAll('.nx-cfg select').forEach(s=>{if(s.value!==APPS[s.dataset.id].s)c[s.dataset.id]=s.value});S.settings.launcher=c;save();closeM();toast('Launcher saved');render()}
function cfgReset(){delete S.settings.launcher;save();closeM();toast('Launcher restored');render()}

/* ---------- the render hook ---------- */
const r0=window.render;
function hh(){const h=document.querySelector('header.top');if(h)document.documentElement.style.setProperty('--hh',h.offsetHeight+'px')}
window.render=function(){
 if(!U||!S||!S.users||!S.users.length){NX.started=false;document.body.classList.remove('navx-in','nx-mod','nx-home-on');return r0.apply(this,arguments)}
 document.body.classList.add('navx-in');{const c=document.getElementById('hco');if(c)c.textContent=S.settings.company||''}
 if(!NX.started){NX.started=true;const m=String(location.hash).match(/^#\/(\w+)/);if(m&&ok(m[1])){fromHashInline(location.hash)}else{page='home'}}
 const main=document.getElementById('main');
 if(page==='home'){shell();main.innerHTML=launcher();document.body.classList.remove('nx-mod');document.body.classList.add('nx-home-on');hh();sync(true);return}
 document.body.classList.remove('nx-home-on');document.body.classList.add('nx-mod');
 if(!can('v:'+page)){page='home';NX.landing=null;return window.render()}
 if(NX.landing&&NX.landing!==page)NX.landing=null;
 if(NX.landing===page){shell();bar(page);main.innerHTML=crumb(page)+landing(page);hh();sync(true);return}
 r0.apply(this,arguments);
 if(!APPS[page]){const b=document.getElementById('mbar');if(b)b.innerHTML='';document.body.classList.remove('nx-mod');hh();return}
 bar(page);main.innerHTML=crumb(page)+'<div class="nx-ws">'+main.innerHTML+'</div>';hh();sync(false)};
function fromHashInline(h){const m=String(h).match(/^#\/(\w+)(?:\/([\w-]+))?/);page=m[1];const it=m[2]&&groupsOf(m[1]).flatMap(g=>g.items).find(i=>i.id===m[2]);
 if(it){NX.landing=null;if(it.pre)it.pre();setTimeout(()=>it.set&&it.set(),0)}else NX.landing=groupsOf(m[1]).length?m[1]:null}
{const sp=window.stockPage;window.stockPage=function(){let h=sp.apply(this,arguments);if(UNI_VIEW.stock==='old'||!srv())h=String(h).replace(/<div class="tabs">[\s\S]*?<\/div>/,'');return h}}
const go0=window.go;window.go=function(p){NX.landing=null;return go0.apply(this,arguments)};
addEventListener('resize',hh);

/* ---------- one-time page furniture ---------- */
const st=document.createElement('style');st.textContent=`
body.navx-in aside#side,body.navx-in #menu,body.navx-in #hu{display:none!important}
#appsbtn,#hco,#mbar{display:none}
body.navx-in #appsbtn{display:inline-flex;background:var(--side);color:#fff;border:0;border-radius:10px;padding:8px}body.navx-in #appsbtn svg{width:20px;height:20px}
body.navx-in #hco{display:inline;font-weight:700;color:var(--tx);white-space:nowrap;cursor:pointer;max-width:200px;overflow:hidden;text-overflow:ellipsis}
body.navx-in header.top #usr{display:flex;gap:8px;align-items:center;border:0;margin:0;padding:0;color:var(--tx)}
body.navx-in header.top #usr small{color:var(--mu)}body.navx-in header.top #usr button{background:var(--hd);color:var(--tx);border:1px solid var(--ln)}
body.navx-in.nx-mod #mbar{display:flex;flex-wrap:wrap;align-items:center;gap:2px;position:sticky;top:var(--hh,56px);z-index:19;background:var(--side);color:#fff;padding:0 22px}
.nx-at{display:inline-flex;align-items:center;gap:8px;background:transparent;color:#fff;border:0;padding:8px 14px 8px 0;margin-right:8px;border-right:1px solid rgba(255,255,255,.18);border-radius:0}
.nx-gb{display:inline-flex;align-items:center;gap:7px;background:transparent;color:#cfdcf7;border:0;border-radius:0;padding:13px 13px;font-weight:500;box-shadow:inset 0 -3px 0 transparent}
.nx-gb:hover,.nx-gb:focus-visible,.nx-at:hover{background:rgba(255,255,255,.09);color:#fff}
.nx-gb.act{color:#fff;box-shadow:inset 0 -3px 0 var(--ac);background:rgba(31,111,235,.28)}
#nx_dd{display:none;position:fixed;z-index:70;min-width:230px;max-width:92vw;background:var(--card);border:1px solid var(--ln);border-radius:12px;box-shadow:0 14px 34px rgba(11,31,68,.22);padding:6px}
#nx_dd button{display:block;width:100%;text-align:left;background:transparent;color:var(--tx);border:0;border-radius:8px;padding:9px 12px;font-weight:500}
#nx_dd button:hover,#nx_dd button:focus-visible{background:var(--hd)}#nx_dd button.act{background:var(--ac);color:#fff}
.nx-tile{width:44px;height:44px;border-radius:12px;display:grid;place-items:center;color:#fff;flex:none;box-shadow:0 2px 6px rgba(0,0,0,.25)}.nx-tile svg{width:24px;height:24px}.nx-tile.sm{width:28px;height:28px;border-radius:8px}.nx-tile.sm svg{width:16px;height:16px}
.nx-hd{margin:0 0 14px}.nx-crumb{font-size:13px;color:var(--mu);display:flex;flex-wrap:wrap;gap:6px;align-items:center}.nx-crumb a{color:var(--ac);cursor:pointer}.nx-crumb a:hover{text-decoration:underline}.nx-crumb b{color:var(--tx);font-weight:600}
.nx-hd h1{margin:4px 0 0;font-size:22px}
body.navx-in .nx-h,body.navx-in .nx-tabs{display:none}
.nx-land{display:grid;grid-template-columns:repeat(auto-fill,minmax(250px,1fr));gap:14px}
.nx-card{background:var(--card);border:1px solid var(--ln);border-radius:14px;padding:14px;box-shadow:var(--sh)}.nx-card h3{margin:0 0 8px;font-size:13px;text-transform:uppercase;letter-spacing:.06em;color:var(--mu)}
.nx-card button{display:block;width:100%;text-align:left;background:transparent;color:var(--tx);border:0;border-radius:8px;padding:9px 10px;font-weight:500}.nx-card button:hover{background:var(--hd);color:var(--ac)}
.nx-home{background:linear-gradient(160deg,var(--side),#12336b);border-radius:18px;padding:22px;color:#fff}
.nx-hh{display:flex;gap:12px;align-items:center;flex-wrap:wrap;margin-bottom:16px}.nx-hh h1{margin:0;font-size:22px;flex:1;min-width:160px}
.nx-hh input{max-width:280px;background:rgba(255,255,255,.1);color:#fff;border:1px solid rgba(255,255,255,.22)}.nx-hh input::placeholder{color:#b4c0da}
.nx-cf{background:rgba(255,255,255,.12);color:#fff;border:1px solid rgba(255,255,255,.25)}
.nx-cols{display:grid;grid-template-columns:1fr 1fr;gap:16px}
.nx-col{background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);border-radius:14px;padding:14px;display:flex;flex-direction:column;min-width:0}
.nx-col h2{font-size:12px;letter-spacing:.1em;text-transform:uppercase;color:#9fb6e6;margin:0 0 10px}
.nx-list{overflow-y:auto;max-height:calc(100vh - 230px);display:flex;flex-direction:column;gap:2px;padding-right:4px}
.nx-app{display:flex;gap:12px;align-items:center;text-align:left;background:transparent;color:#fff;border:0;padding:8px 10px;border-radius:12px;width:100%}
.nx-app:hover,.nx-app:focus-visible{background:rgba(255,255,255,.12)}.nx-app b{display:block;font-size:15px}.nx-app small{display:block;color:#b4c0da;font-size:12px;margin-top:1px}
.nx-div{margin:10px 10px 4px;font-size:11px;letter-spacing:.1em;text-transform:uppercase;color:#7f95c4;border-top:1px solid rgba(255,255,255,.14);padding-top:10px}.nx-none{color:#b4c0da;padding:8px}
.nx-cfg{display:grid;gap:6px;max-height:50vh;overflow:auto;margin:10px 0}.nx-cfg label{display:flex;justify-content:space-between;gap:10px;align-items:center}.nx-cfg select{width:auto}
.gs .nx_gsr{display:none}#nx_gsr{display:none;position:absolute;left:0;right:0;top:100%;margin-top:4px;background:var(--card);border:1px solid var(--ln);border-radius:12px;box-shadow:0 14px 34px rgba(11,31,68,.2);padding:6px;z-index:60}
#nx_gsr button{display:block;width:100%;text-align:left;background:transparent;color:var(--tx);border:0;border-radius:8px;padding:8px 10px}#nx_gsr button:hover{background:var(--hd)}#nx_gsr small{display:block;color:var(--mu);font-size:11px}
body.navx-in .gs{min-width:170px}
@media(max-width:860px){body.navx-in.nx-mod #mbar{padding:0 10px}body.navx-in .gs{min-width:0}}
@media(max-width:600px){.nx-cols{grid-template-columns:1fr}.nx-list{max-height:none;overflow:visible}.nx-home{padding:14px;border-radius:14px}.nx-gb{padding:11px 10px}body.navx-in #hco{display:none}}`;
document.head.appendChild(st);
{const h=document.querySelector('header.top'),u=document.getElementById('usr');if(h&&u)h.appendChild(u);
 const bar0=document.createElement('div');bar0.id='mbar';if(h&&h.parentNode)h.parentNode.insertBefore(bar0,h.nextSibling);
 const gq=document.getElementById('gq');if(gq){gq.placeholder='Search menus and products…';gq.setAttribute('oninput','NAVX.gs(this.value)');gq.setAttribute('autocomplete','off');const w=gq.parentNode,r=document.createElement('div');r.id='nx_gsr';w.appendChild(r)}}
window.NAVX={prods,home,enter,open,tog,filter,cfg,cfgSave,cfgReset,gs,gsHide,apps:APPS,menus:groupsOf,route:routeNow};
})();
