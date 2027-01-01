/* One menu entry per module. Purchases, Inventory and Accounting each show the server-checked screens first and the older tools on a second button, under one heading. */
const UNI_VIEW={};
function uniSwitch(id,v){UNI_VIEW[id]=v;render()}
function uniMake(id,title,srvFn,oldFn,srvLbl,oldLbl){
 return function(){
  const strip=h=>String(h).replace(/<h2[^>]*>[\s\S]*?<\/h2>/,'');
  if(typeof API==='undefined'||!API.configured())return oldFn();
  const cut=(window.ASO_CUTOVER||[]).includes(id),v=cut?'srv':(UNI_VIEW[id]||'srv');
  return `<h2 class="nx-h">${esc(title)}</h2><div class="tb nx-tabs"><button class="${v==='srv'?'':'b2'}" onclick="uniSwitch('${id}','srv')">${esc(srvLbl)}</button>${cut?'':`<button class="${v==='old'?'':'b2'}" onclick="uniSwitch('${id}','old')">${esc(oldLbl)}</button>`}</div>`+strip(v==='srv'?srvFn():oldFn())}}
{const poOld=poPage,slOld=salesPage,qtOld=quotesPage,dsOld=dosPage,whOld=wmsPage,mfOld=mfgPage,stOld=stockPage,acOld=acctPage,crOld=crmPage,hrOld=hrPage,pjOld=projPage,dkOld=deskPage;
 window.poPage=uniMake('po','Purchases',psrvPage,poOld,'Orders, bills & prices','Other purchasing tools');
 window.stockPage=uniMake('stock','Inventory',sstockPage,stOld,'Stock & reservations','Transfers, counts & other tools');
 window.salesPage=uniMake('sales','Sales',slPage,()=>{const v=UNI_VIEW.salesOld||'rep';return `<div class="tb"><button class="${v==='rep'?'':'b2'}" onclick="UNI_VIEW.salesOld='rep';render()">Sales report</button><button class="${v==='qt'?'':'b2'}" onclick="UNI_VIEW.salesOld='qt';render()">Quotations (older screen)</button><button class="${v==='do'?'':'b2'}" onclick="UNI_VIEW.salesOld='do';render()">Deliveries (older screen)</button></div>`+(v==='qt'?qtOld():v==='do'?dsOld():slOld()).replace(/<h2>[\s\S]*?<\/h2>/,'')},'Quotes, orders & invoices','Reports & older screens');
 window.wmsPage=uniMake('wms','Warehouse',whPage,whOld,'Warehouse operations','Tasks & other tools');
 window.mfgPage=uniMake('mfg','Manufacturing',mfPage,mfOld,'Production & planning','Other manufacturing tools');
 window.crmPage=uniMake('crm','CRM',crmSrvPage,crOld,'Leads & customers','Other CRM tools');
 window.hrPage=uniMake('hr','HR & Payroll',hrSrvPage,hrOld,'Staff & payroll','Recruitment & other tools');
 window.projPage=uniMake('proj','Projects',prjSrvPage,pjOld,'Projects & tasks','Older project tools');
 window.deskPage=uniMake('desk','Helpdesk',deskSrvPage,dkOld,'Tickets','Older helpdesk screen');
 window.logPage=()=>typeof API!=='undefined'&&API.configured()?logSrvPage():'<h2>Logistics</h2><p class="mu">Logistics needs the server. Connect the server in config.js first.</p>';
 window.acctPage=uniMake('acct','Accounting',asrvPage,acOld,'Ledger & reports','Other accounting tools');}

/* Logistics is a new module: one menu entry, same permission style as the others */
(()=>{if(!NAV.some(n=>n[0]==='log'))NAV.splice(Math.max(0,NAV.findIndex(n=>n[0]==='stock')+1),0,['log','Logistics']);['manager','warehouse','sales','accounts','driver'].forEach(k=>{if(ROLES[k]&&!ROLES[k].p.includes('v:log'))ROLES[k].p.push('v:log')})})();

/* Reports: a new module, one menu entry, server-computed */
window.rptPage=()=>typeof API!=='undefined'&&API.configured()?rptSrvPage():'<h2>Reports</h2><p class="mu">Reports need the server. Connect the server in config.js first.</p>';
(()=>{if(!NAV.some(n=>n[0]==='rpt'))NAV.splice(Math.max(0,NAV.findIndex(n=>n[0]==='acct')+1),0,['rpt','Reports']);['manager','sales','accounts'].forEach(k=>{if(ROLES[k]&&!ROLES[k].p.includes('v:rpt'))ROLES[k].p.push('v:rpt')})})();

/* Administration: administrators only; the server checks again. */
window.admPage=()=>typeof API!=='undefined'&&API.configured()?admSrvPage():'<h2>Administration</h2><p class="mu">Administration needs the server. Connect the server in config.js first.</p>';
(()=>{if(!NAV.some(n=>n[0]==='adm'))NAV.push(['adm','Administration'])})();
/* What the administrator has switched off or cut over, fetched from the server for the signed-in person. Checked at most once a minute. */
{let last=0,busy=false;const sh0=window.shell;
 window.admSync=async(force)=>{if(busy||typeof API==='undefined'||!API.configured()||typeof U==='undefined'||!U)return;if(!force&&Date.now()-last<60000)return;busy=true;last=Date.now();
  try{const m=await API.get('/me'),c=await API.get('/cutover'),d=(m.user&&m.user.denied)||[],ch=JSON.stringify([d,c.active]),was=JSON.stringify([window.ASO_DENIED||[],window.ASO_CUTOVER||[]]);window.ASO_DENIED=d;window.ASO_CUTOVER=c.active||[];if(ch!==was)render()}catch(x){}finally{busy=false}};
 window.shell=function(){const r=sh0.apply(this,arguments);setTimeout(()=>window.admSync(),0);return r}}

/* My security: every signed-in person */
(()=>{if(!NAV.some(n=>n[0]==='me'))NAV.push(['me','My security']);Object.keys(ROLES).forEach(k=>{if(k!=='cashier'&&ROLES[k].p.includes('*')===false&&!ROLES[k].p.includes('v:me'))ROLES[k].p.push('v:me')})})();
