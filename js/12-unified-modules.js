/* One menu entry per module. Purchases, Inventory and Accounting each show the server-checked screens first and the older tools on a second button, under one heading. */
const UNI_VIEW={};
function uniSwitch(id,v){UNI_VIEW[id]=v;render()}
function uniMake(id,title,srvFn,oldFn,srvLbl,oldLbl){
 return function(){
  const strip=h=>String(h).replace(/<h2>[\s\S]*?<\/h2>/,'');
  if(typeof API==='undefined'||!API.configured())return oldFn();
  const v=UNI_VIEW[id]||'srv';
  return `<h2>${esc(title)}</h2><div class="tb"><button class="${v==='srv'?'':'b2'}" onclick="uniSwitch('${id}','srv')">${esc(srvLbl)}</button><button class="${v==='old'?'':'b2'}" onclick="uniSwitch('${id}','old')">${esc(oldLbl)}</button></div>`+strip(v==='srv'?srvFn():oldFn())}}
{const poOld=poPage,whOld=wmsPage,mfOld=mfgPage,stOld=stockPage,acOld=acctPage;
 window.poPage=uniMake('po','Purchases',psrvPage,poOld,'Orders, bills & prices','Other purchasing tools');
 window.stockPage=uniMake('stock','Inventory',sstockPage,stOld,'Stock & reservations','Transfers, counts & other tools');
 window.wmsPage=uniMake('wms','Warehouse',whPage,whOld,'Warehouse operations','Tasks & other tools');
 window.mfgPage=uniMake('mfg','Manufacturing',mfPage,mfOld,'Production & planning','Other manufacturing tools');
 window.acctPage=uniMake('acct','Accounting',asrvPage,acOld,'Ledger & reports','Other accounting tools');}
