/* ============ inventory: categories, archive, safe delete, bulk edit ============ */
if(!COLL.includes('cats'))COLL.push('cats');
const pHidden=p=>!!(p.arch||p.del);
const catRows=()=>(S.cats||[]).filter(c=>!c.del);
function catNames(){const s=new Set(catRows().filter(c=>!c.parent).map(c=>c.name));for(const p of S.products)if(p.category&&!p.del)s.add(p.category);return[...s].sort((a,b)=>a.localeCompare(b))}
function subNames(cat){const s=new Set(catRows().filter(c=>c.parent===cat).map(c=>c.name));for(const p of S.products)if(p.category===cat&&p.sub&&!p.del)s.add(p.sub);return[...s].sort((a,b)=>a.localeCompare(b))}
const allSubOpts=()=>{const o=[['','—']];for(const c of catNames())for(const s of subNames(c))o.push([s,c+' › '+s]);return o};
function checkCatSub(cat,sub){if(sub&&!subNames(cat).includes(sub))throw new Error('The subcategory "'+sub+'" does not belong to category "'+(cat||'(none)')+'".')}
/* ids of products that appear in any transaction or document */
function usedProdIds(){const set=new Set(),walk=(o,d)=>{if(!o||d>5)return;if(Array.isArray(o)){for(const x of o)walk(x,d+1);return}
  if(typeof o!=='object')return;for(const k in o){const v=o[k];if((k==='p'||k==='prod'||k==='product'||k==='productId'||k==='pid')&&typeof v==='string')set.add(v);else if(v&&typeof v==='object')walk(v,d+1)}};
 for(const c of ['moves','po','sales','dos','quotes','invoices','bills','returns','boms','mos','qcs','ncrs','vprices','lots','counts','waves','xfers','preqs','tasks','wtasks','opsruns','ptime','pcosts'])if(S[c])for(const r of S[c])walk(r,0);return set}
let prodView='active',prodCat='',prodSel=new Set();
const prodPass=p=>prodView==='all'?!p.del:prodView==='arch'?(p.arch&&!p.del):(!p.arch&&!p.del);
const prodList=()=>S.products.filter(p=>prodPass(p)&&(!prodCat||(prodCat==='\u0000'?!p.category:p.category===prodCat))&&match(p.sku+p.name+(p.barcode||'')+(p.category||'')+(p.sub||'')));
window._pv=v=>{prodView=v;prodSel=new Set();prodLim=200;render()};window._pc=v=>{prodCat=v;prodSel=new Set();prodLim=200;render()};
window._psel=(id,on)=>{on?prodSel.add(id):prodSel.delete(id);render()};
window._pselPage=on=>{const L=prodList().slice(0,prodLim);L.forEach(p=>on?prodSel.add(p.id):prodSel.delete(p.id));render()};
window._pselAll=()=>{prodList().forEach(p=>prodSel.add(p.id));render()};window._pselNone=()=>{prodSel=new Set();render()};
const selProds=()=>[...prodSel].map(id=>getById('products',id)).filter(Boolean);
window._bArch=on=>{if(!need('prod.edit'))return;const L=selProds();if(!L.length)return;if(!confirm((on?'Archive ':'Restore ')+L.length+' product(s)?'+(on?' Archived products are hidden from the till, orders and lists but keep their history.':'')))return;
 L.forEach(p=>{p.arch=on;p.u=now()});log(on?'products archived':'products restored',L.length+' products');prodSel=new Set();save();render()};
window._bDel=()=>{if(!need('prod.edit'))return;const L=selProds();if(!L.length)return;const used=usedProdIds(),ok=L.filter(p=>!used.has(p.id)),no=L.length-ok.length;
 if(!ok.length)return alert('None of the selected products can be deleted: every one has transactions or is used in a document. Archive them instead.');
 if(!confirm('Delete '+ok.length+' product(s) with no transactions?'+(no?'\n\n'+no+' selected product(s) have transactions and will be left alone (archive them instead).':'')+'\n\nThis cannot be undone.'))return;
 ok.forEach(p=>{p.delSku=p.sku;p.sku='~del~'+p.id;p.barcode='';p.del=true;p.arch=true;p.u=now()});log('products deleted',ok.length+' products with no transactions');prodSel=new Set();save();render()};
window._bEdit=()=>{if(!need('prod.edit'))return;const L=selProds();if(!L.length)return;const K='keep',cc=can('v:cost');
 openForm('Edit '+L.length+' selected product(s)',[
  {k:'cat',label:'Category',type:'select',opts:[[K,'(keep as is)'],['','(none)']].concat(catNames().map(c=>[c,c])),val:K},
  {k:'sub',label:'Subcategory (must belong to the category)',type:'select',opts:[[K,'(keep as is)']].concat(allSubOpts()),val:K},
  {k:'pp',label:'Change sale price by % (e.g. 10 or -5, empty = keep)',val:''},{k:'ps',label:'or set sale price to (empty = keep)',val:''},
  ...(cc?[{k:'cp',label:'Change cost by % (empty = keep)',val:''}]:[]),
  {k:'tax',label:'Tax % (empty = keep)',val:''},{k:'ro',label:'Reorder level (empty = keep)',val:''},{k:'uom',label:'Unit (empty = keep)',val:''},
  {k:'vendor',label:'Preferred vendor',type:'select',opts:[[K,'(keep as is)'],['','none']].concat(S.partners.filter(x=>x.type!=='customer').map(x=>[x.id,x.name])),val:K}],o=>{
  const num=(v,n,min)=>{v=String(v).trim();if(v==='')return null;const x=+v;if(!isFinite(x))throw new Error(n+' must be a number.');if(min!==undefined&&x<min)throw new Error(n+' cannot be below '+min+'.');return x};
  const pp=num(o.pp,'Price change %',-100),ps=num(o.ps,'Price',0),cp=cc?num(o.cp,'Cost change %',-100):null,tax=num(o.tax,'Tax %',0),ro=num(o.ro,'Reorder level',0);
  if(pp!==null&&ps!==null)throw new Error('Use either a price change or a new price, not both.');if(tax!==null&&tax>100)throw new Error('Tax cannot be over 100.');
  if(o.sub!==K&&o.sub&&o.cat===K){const bad=L.find(p=>!subNames(p.category).includes(o.sub));if(bad)throw new Error('The subcategory does not belong to the category of '+bad.name+'. Choose the category too.')}
  if(o.cat!==K&&o.sub===K){const bad=L.find(p=>p.sub&&!subNames(o.cat).includes(p.sub));if(bad)throw new Error('Some products have a subcategory that does not belong to "'+(o.cat||'(none)')+'". Set the subcategory too.')}
  if(o.cat!==K&&o.sub!==K)checkCatSub(o.cat,o.sub);
  L.forEach(p=>{if(o.cat!==K)p.category=o.cat;if(o.sub!==K)p.sub=o.sub;else if(o.cat!==K&&p.sub&&!subNames(o.cat).includes(p.sub))p.sub='';
   if(pp!==null)p.price=r2(p.price*(1+pp/100));if(ps!==null)p.price=r2(ps);if(cp!==null)p.cost=r2(p.cost*(1+cp/100));if(tax!==null)p.tax=tax;if(ro!==null)p.reorder=ro;if(o.uom.trim())p.uom=o.uom.trim();if(o.vendor!==K)p.vendor=o.vendor;p.u=now()});
  log('products mass edit',L.length+' products');prodSel=new Set()},'Apply to '+L.length)};
/* category manager */
function catMgr(){if(!need('prod.edit'))return;const cnt={};for(const p of S.products)if(!p.del){const k=(p.category||'')+'|'+(p.sub||'');cnt[k]=(cnt[k]||0)+1}
 const nOf=c=>Object.entries(cnt).filter(([k])=>k.split('|')[0]===c).reduce((s,x)=>s+x[1],0),nSub=(c,s)=>cnt[c+'|'+s]||0;
 modal(`<h3>Categories and subcategories</h3><div class="tb"><button onclick="_catAdd('')">+ Category</button></div><div class="tw"><table><tr><th>Category</th><th>Products</th><th></th></tr>${catNames().map(c=>`<tr><td><b>${esc(c)}</b></td><td>${nOf(c)}</td><td class="ra"><button class="b2 sm" onclick="_catAdd('${esc(c).replace(/'/g,"\\'")}')">+ Sub</button> <button class="b2 sm" onclick="_catRen('${esc(c).replace(/'/g,"\\'")}','')">Rename</button> <button class="b2 sm" onclick="_catDel('${esc(c).replace(/'/g,"\\'")}','')">×</button></td></tr>`+subNames(c).map(s=>`<tr><td style="padding-left:24px">› ${esc(s)}</td><td>${nSub(c,s)}</td><td class="ra"><button class="b2 sm" onclick="_catRen('${esc(c).replace(/'/g,"\\'")}','${esc(s).replace(/'/g,"\\'")}')">Rename</button> <button class="b2 sm" onclick="_catDel('${esc(c).replace(/'/g,"\\'")}','${esc(s).replace(/'/g,"\\'")}')">×</button></td></tr>`).join('')).join('')||'<tr><td colspan="3" class="mu">No categories yet.</td></tr>'}</table></div><div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`)}
window.catMgr=catMgr;
window._catAdd=parent=>{openForm(parent?'New subcategory in '+parent:'New category',[{k:'name',label:'Name',val:''}],o=>{const n=o.name.trim();if(!n)throw new Error('Enter a name.');
  if(parent?subNames(parent).includes(n):catNames().includes(n))throw new Error('That name already exists.');S.cats.push({id:nid('CT'),name:n,parent,u:now()});log('category added',(parent?parent+' › ':'')+n);setTimeout(catMgr,0)})};
window._catRen=(cat,sub)=>{openForm('Rename '+(sub||cat),[{k:'name',label:'New name',val:sub||cat}],o=>{const n=o.name.trim();if(!n)throw new Error('Enter a name.');if(n===(sub||cat))return;
  if(sub?subNames(cat).includes(n):catNames().includes(n))throw new Error('That name already exists.');
  if(sub){S.products.forEach(p=>{if(p.category===cat&&p.sub===sub){p.sub=n;p.u=now()}});catRows().forEach(c=>{if(c.parent===cat&&c.name===sub){c.name=n;c.u=now()}})}
  else{S.products.forEach(p=>{if(p.category===cat){p.category=n;p.u=now()}});catRows().forEach(c=>{if(!c.parent&&c.name===cat){c.name=n;c.u=now()}else if(c.parent===cat){c.parent=n;c.u=now()}});
   S.prules.forEach(r=>{if(r.scope==='cat'&&r.key===cat){r.key=n;r.u=now()}})}
  log('category renamed',(sub||cat)+' → '+n);setTimeout(catMgr,0)})};
window._catDel=(cat,sub)=>{const n=S.products.filter(p=>!p.del&&p.category===cat&&(!sub||p.sub===sub)).length;if(n)return alert('Move the '+n+' product(s) out of "'+(sub||cat)+'" first.');
 if(!sub&&subNames(cat).length)return alert('Delete or move its subcategories first.');if(!confirm('Delete "'+(sub||cat)+'"?'))return;
 catRows().forEach(c=>{if((sub?c.parent===cat&&c.name===sub:!c.parent&&c.name===cat)){c.del=true;c.u=now()}});log('category deleted',sub||cat);save();catMgr()};

/* ============ inventory dashboard (every figure lists its products) ============ */
/* Definitions (also shown on the page): on hand = sum of the stock ledger; value = on hand x product cost; reserved = quantity on open delivery orders;
   incoming = ordered minus received on open purchase orders; outgoing 90d = sales/delivery/pick quantities in the last 90 days;
   non-moving = stock but nothing out in 90 days; slow = cover over 180 days; fast = cover under 30 days (cover = on hand / daily outgoing). */
/* Stock overview: every product with its places, lots, expiry and status, for reference. Read-only. */
let ovV='prod',ovBr='',ovLoc='',ovCat='',ovSt='',ovLim=300,ovRec=null;
const ovTypeName={storage:'Storage',receiving:'Receiving',issuing:'Issuing',dispatch:'Dispatch',shop:'Shop floor',quarantine:'Quarantine',scrap:'Scrap',damaged:'Damaged'};
function ovData(){const b=ovBr||scope(),idx=stockIdx(b),lm=lotStock(b),td=today(),soon=addDays(td,30),per={},rows=[];
 const P=S.products.filter(p=>!pHidden(p)&&(!ovCat||p.category===ovCat));
 const pp=id=>per[id]||(per[id]={q:0,res:0,inc:0,qua:0,dmg:0,exp:0,near:0,locs:[]});
 for(const k in idx){if(!idx[k])continue;const [l,pid]=k.split('|'),lo=getById('locations',l),o=pp(pid);if(ovLoc&&l!==ovLoc)continue;o.q+=idx[k];if(lo){if(lo.type==='quarantine')o.qua+=idx[k];else if(lo.type==='scrap'||lo.type==='damaged')o.dmg+=idx[k]}o.locs.push(locName(l)+': '+r3(idx[k]))}
 for(const o of S.po)if(inSc(o.branchId,b)&&!['draft','awaiting','received','closed','cancelled'].includes(o.status))for(const l of o.lines||[])pp(l.p).inc+=Math.max(0,(l.q||0)-(l.rec||0));
 for(const d of S.dos)if(inSc(d.branchId,b)&&!['delivered','cancelled'].includes(d.status))for(const l of d.lines||[])pp(l.p).res+=l.q||0;
 const expOf={};for(const L of S.lots)if(L.exp)expOf[L.p+'|'+L.no]=L.exp;
 for(const k in lm){if(!r3(lm[k]))continue;const [l,pid,lot]=k.split('|'),ex=lot?(expOf[pid+'|'+lot]||''):'',o=pp(pid);
  if(!ovLoc||l===ovLoc){if(ex&&lm[k]>0){if(ex<td)o.exp+=lm[k];else if(ex<=soon)o.near+=lm[k]}}}
 const stat=(p,o)=>{const s=[];if(o.q<0)s.push('Negative');else if(o.q<=0&&(p.reorder>0))s.push('Out of stock');else if(p.reorder>0&&o.q<=p.reorder)s.push('Low');if(p.max>0&&o.q>p.max)s.push('Over max');if(o.qua>0)s.push('Quarantine');if(o.dmg>0)s.push('Damaged');if(o.exp>0)s.push('Expired');if(o.near>0)s.push('Expiring soon');return s};
 const stOk=s=>!ovSt||(ovSt==='ok'?!s.length:s.includes(ovSt));
 const prow=[];for(const p of P){const o=per[p.id]||{q:0,res:0,inc:0,qua:0,dmg:0,exp:0,near:0,locs:[]};const s=stat(p,o);
  if(!(o.q||o.res||o.inc||o.qua||p.reorder>0)&&!ovSt)continue;if(!stOk(s)||!match(p.sku+p.name+(p.barcode||'')))continue;
  prow.push({p,o,s,val:r2(o.q*(p.cost||0))})}
 prow.sort((a,c)=>a.p.name.localeCompare(c.p.name));
 const pset=new Set(P.map(p=>p.id)),lrow=[];
 for(const k in lm){const q=r3(lm[k]);if(!q)continue;const [l,pid,lot]=k.split('|');if(!pset.has(pid)||(ovLoc&&l!==ovLoc))continue;const p=prod(pid),lo=getById('locations',l)||{},ex=lot?(expOf[pid+'|'+lot]||''):'';
  const s=[];if(q<0)s.push('Negative');if(lo.type==='quarantine')s.push('Quarantine');if(lo.type==='scrap'||lo.type==='damaged')s.push('Damaged');if(ex&&q>0){if(ex<td)s.push('Expired');else if(ex<=soon)s.push('Expiring soon')}
  if(!stOk(s)||!match(p.sku+p.name+lot+(lo.name||'')))continue;
  lrow.push({p,l,lo,lot,ex,q,s,val:r2(q*(p.cost||0)),br:lo.branchId||''})}
 lrow.sort((a,c)=>(a.lo.name||'').localeCompare(c.lo.name||'')||a.p.name.localeCompare(c.p.name)||(a.ex||'9999').localeCompare(c.ex||'9999'));
 return{prow,lrow}}
function ovRecon(){const b=ovBr||scope(),iss=[],seen={};
 const lots=lotStock(b),idx=stockIdx(b);
 for(const k in idx){const q=r3(idx[k]);if(q<0){const [l,p]=k.split('|');iss.push(['Negative at a location',prod(p).name+' at '+locName(l)+': '+q])}}
 for(const k in lots){const q=r3(lots[k]);const [l,p,lot]=k.split('|');if(q<0)iss.push(['Negative lot',prod(p).name+(lot?' lot '+lot:'')+' at '+locName(l)+': '+q]);
  const pr=getById('products',p);if(pr&&pr.track==='lot'&&!lot&&q>0)iss.push(['Lot-tracked product without a lot number',pr.name+' at '+locName(l)+': '+q])}
 for(const m of S.moves){if(!inSc(m.branchId,b))continue;const lo=getById('locations',m.loc);
  if(!lo){const k='nl'+m.loc;if(!seen[k]){seen[k]=1;iss.push(['Movement at an unknown location',m.loc+' ('+(m.ref||m.type)+')'])}}
  else if(lo.branchId&&m.branchId&&lo.branchId!==m.branchId){const k='bm'+m.loc+m.branchId;if(!seen[k]){seen[k]=1;iss.push(['Movement booked to another branch than its location',locName(m.loc)+' ('+brName(m.branchId)+' vs '+brName(lo.branchId)+')'])}}
  if(!getById('products',m.p)){const k='np'+m.p;if(!seen[k]){seen[k]=1;iss.push(['Movement for an unknown product',m.p+' ('+(m.ref||m.type)+')'])}}}
 const bal={};for(const k in idx){const p=k.split('|')[1];bal[p]=(bal[p]||0)+idx[k]}const T=tot();
 return{iss,checked:Object.keys(bal).length,when:now(),b}}
function ovTags(s){return s.map(x=>`<span class="tag ${/Out|Negative|Expired/.test(x)?'expired':'awaiting'}">${x}</span>`).join(' ')}
function ovCsv(){const D=ovData(),cv=can('v:cost'),safe=v=>{if(typeof v==='number')return String(v);v=String(v??'');return /^[=+\-@\t\r]/.test(v)?"'"+v:v};
 const rows=ovV==='prod'?[['SKU','Product','Category','Unit','On hand','Reserved','Available','Incoming','Quarantine','Damaged','Expired','Expiring in 30 days',...(cv?['Value at cost']:[]),'Status','Locations']].concat(D.prow.map(r=>[r.p.sku,r.p.name,r.p.category||'',r.p.uom||'',r3(r.o.q),r3(r.o.res),r3(r.o.q-r.o.res),r3(r.o.inc),r3(r.o.qua),r3(r.o.dmg),r3(r.o.exp),r3(r.o.near),...(cv?[r.val]:[]),r.s.join('; '),r.o.locs.join(' | ')]))
 :[['Branch','Location','Type','SKU','Product','Category','Lot / serial','Expiry','On hand',...(cv?['Value at cost']:[]),'Status']].concat(D.lrow.map(r=>[brName(r.br),r.lo.name||'',ovTypeName[r.lo.type]||r.lo.type||'',r.p.sku,r.p.name,r.p.category||'',r.lot,r.ex,r.q,...(cv?[r.val]:[]),r.s.join('; ')]));
 dl('stock-overview-'+(ovV==='prod'?'by-product':'by-location')+'-'+today()+'.csv','\ufeff'+rows.map(r=>r.map(v=>'"'+safe(v).replace(/"/g,'""')+'"').join(',')).join('\r\n'),'text/csv')}
/* Stock card: for a date range, each product's opening stock, what came in and went out by kind, and closing stock, with checks. Read-only. */
let ovFrom=addDays(today(),-30),ovTo=today(),ovOnly=false;
const cardCols=[['pur','Purchases'],['sal','Sold / delivered'],['cret','Customer returns'],['vret','Returned to supplier'],['xfr','Transfers (net)'],['adj','Adjustments, damage, expiry'],['scr','Quality scrap'],['rev','Reversals'],['opn','Opening entries'],['oth','Other']];
const cardOf=m=>m.type==='receipt'?'pur':(m.type==='sale'||m.type==='delivery')?'sal':m.type==='return'?'cret':m.type==='vreturn'?'vret':m.type==='transfer'?'xfr':m.type==='adjust'?'adj':m.type==='qc-scrap'?'scr':m.type==='reversal'?'rev':m.type==='opening'?'opn':'oth';
function ovCardData(){const b=ovBr||scope(),from=ovFrom||'0000-00-00',to=ovTo||'9999-99-99',per={},iss=[];let nodate=0;
 for(const m of S.moves){if(!inSc(m.branchId,b))continue;const d=String(m.date||'');if(!/^\d{4}-\d{2}-\d{2}$/.test(d)){nodate++;continue}if(d>to)continue;
  const o=per[m.p]||(per[m.p]={open:0,all:0,b:{},n:0});o.all+=m.q;if(d<from)o.open+=m.q;else{const k=cardOf(m);o.b[k]=(o.b[k]||0)+m.q;o.n++}}
 const live=to>=today(),idx=live?stockIdx(b):null,lm=live?lotStock(b):null,sums={},lsums={};
 if(live){for(const k in idx){const p=k.split('|')[1];sums[p]=(sums[p]||0)+idx[k]}for(const k in lm){const p=k.split('|')[1];lsums[p]=(lsums[p]||0)+lm[k]}}
 const rows=[];let val=0;
 for(const pid in per){const p=getById('products',pid),o=per[pid];if(!p){iss.push(['Movements for an unknown product',pid]);continue}if(pHidden(p)&&!o.all)continue;
  if(ovCat&&p.category!==ovCat)continue;if(!match(p.sku+p.name+(p.barcode||'')))continue;
  const tr=Object.values(o.b).reduce((a,v)=>a+v,0),close=r3(o.open+tr),why=[];
  if(Math.abs(close-r3(o.all))>0.0005)why.push('closing '+close+' differs from the sum of all movements to that date '+r3(o.all));
  if(live){if(Math.abs(close-r3(sums[pid]||0))>0.0005)why.push('closing '+close+' differs from the stock shown by place '+r3(sums[pid]||0));if(Math.abs(close-r3(lsums[pid]||0))>0.0005)why.push('closing '+close+' differs from the lot balances '+r3(lsums[pid]||0))}
  if(close<-0.0005)why.push('negative closing stock');
  const act=o.n>0||Math.abs(o.open)>0.0005||Math.abs(close)>0.0005;if(!act&&!why.length)continue;if(ovOnly&&!o.n&&!why.length)continue;
  val+=close*(p.cost||0);rows.push({p,open:r3(o.open),b:o.b,close,why})}
 rows.sort((a,c)=>(c.why.length-a.why.length)||a.p.name.localeCompare(c.p.name));
 let j1200=0;for(const j of S.journals)if(inSc(j.branchId,b)&&String(j.date||'')<=to)for(const l of j.lines||[])if(l.acc==='1200')j1200+=(l.dr||0)-(l.cr||0);
 return{rows,nodate,val:r2(val),books:r2(j1200),b,live}}
function ovCardCsv(){const D=ovCardData(),cv=can('v:cost'),safe=v=>{if(typeof v==='number')return String(v);v=String(v??'');return /^[=+\-@\t\r]/.test(v)?"'"+v:v};
 const rows=[['SKU','Product','Category','Opening ('+ovFrom+')',...cardCols.map(c=>c[1]),'Closing ('+ovTo+')',...(cv?['Closing value at cost']:[]),'Check']].concat(D.rows.map(r=>[r.p.sku,r.p.name,r.p.category||'',r.open,...cardCols.map(c=>r3(r.b[c[0]]||0)),r.close,...(cv?[r2(r.close*(r.p.cost||0))]:[]),r.why.length?r.why.join('; '):'OK']));
 dl('stock-card-'+ovFrom+'-to-'+ovTo+'.csv','\ufeff'+rows.map(r=>r.map(v=>'"'+safe(v).replace(/"/g,'""')+'"').join(',')).join('\r\n'),'text/csv')}
function ovCardPage(){const D=ovCardData(),cv=can('v:cost'),b=ovBr||scope(),cats=[...new Set(S.products.filter(p=>!pHidden(p)).map(p=>p.category).filter(Boolean))].sort(),multi=can('scope.all')&&S.branches.length>1,bad=D.rows.filter(r=>r.why.length).length,lim=ovLim,n=D.rows.length;
 const opt=(v,l,c)=>`<option value="${esc(v)}" ${c===v?'selected':''}>${esc(l)}</option>`,f=v=>v?`<td class="ra">${r3(v)}</td>`:'<td class="ra mu">·</td>';
 return `<h2>Stock overview</h2>${ro()}<p class="mu">Stock card for a period: opening stock, what moved in and out by kind, and closing stock, checked against the stock shown by place and by lot. Read-only. ${b==='ALL'?'All branches.':ovBr?esc(brName(ovBr))+'.':'This branch.'}</p>
 <div class="tb"><button class="b2" onclick="ovV='prod';render()">By product</button><button class="b2" onclick="ovV='loc';render()">By location and lot</button><button onclick="ovV='card';render()">Stock card (period)</button>${search('Search product, SKU')}
 <label class="mu">From <input type="date" value="${esc(ovFrom)}" onchange="ovFrom=this.value;render()" style="width:auto"></label><label class="mu">To <input type="date" value="${esc(ovTo)}" onchange="ovTo=this.value;render()" style="width:auto"></label>
 ${multi?`<select onchange="ovBr=this.value;render()" style="width:auto"><option value="">Current view</option>${S.branches.map(x=>opt(x.id,x.name,ovBr)).join('')}</select>`:''}
 <select onchange="ovCat=this.value;render()" style="width:auto"><option value="">All categories</option>${cats.map(c=>opt(c,c,ovCat)).join('')}</select>
 <label class="mu"><input type="checkbox" ${ovOnly?'checked':''} onchange="ovOnly=this.checked;render()"> Only products that moved or have a problem</label><button class="b2" onclick="ovCardCsv()">Export CSV</button></div>
 <div class="cards"><div class="card"><small>Products shown</small><b>${n}</b></div><div class="card"><small>With a problem</small><b>${bad}</b></div>${cv?`<div class="card"><small>Closing value at cost</small><b>${money(D.val)}</b></div><div class="card"><small>Inventory in the books (1200) to ${esc(ovTo)}</small><b>${money(D.books)}</b></div><div class="card"><small>Difference</small><b>${money(r2(D.val-D.books))}</b></div>`:''}</div>
 ${D.nodate?`<div class="pn"><span class="tag expired">${D.nodate}</span> movement(s) have no valid date and are left out of this report. Fix or review them first.</div>`:''}
 ${cv?`<p class="mu">The book figure is the inventory account; the stock value uses each product's current cost. A difference is normal when costs changed since purchase; a large one should be reviewed (Inventory dashboard, Ledger check).</p>`:''}
 <div class="tw pn"><table><tr><th>SKU</th><th>Product</th><th class="ra">Opening</th>${cardCols.map(c=>`<th class="ra">${c[1]}</th>`).join('')}<th class="ra">Closing</th><th>Check</th></tr>${D.rows.slice(0,lim).map(r=>`<tr><td>${esc(r.p.sku)}</td><td>${esc(r.p.name)}</td><td class="ra">${r3(r.open)}</td>${cardCols.map(c=>f(r.b[c[0]])).join('')}<td class="ra"><b>${r3(r.close)}</b></td><td>${r.why.length?`<span class="tag expired">Problem</span> <span class="mu">${esc(r.why.join('; '))}</span>`:'<span class="tag received">OK</span>'}</td></tr>`).join('')||`<tr><td colspan="${cardCols.length+5}" class="mu">Nothing moved in this period.</td></tr>`}</table>${n>lim?`<p class="mu" style="padding:8px">Showing ${lim} of ${n}. <a href="#" onclick="ovLim+=500;render();return false">show 500 more</a>. Export CSV includes every row.</p>`:''}</div>`}
function ovPage(){if(ovV==='card')return ovCardPage();const D=ovData(),cv=can('v:cost'),b=ovBr||scope(),cats=[...new Set(S.products.filter(p=>!pHidden(p)).map(p=>p.category).filter(Boolean))].sort(),
 locs=S.locations.filter(l=>!l.del&&inSc(l.branchId,b)).sort((a,c)=>(a.name||'').localeCompare(c.name||'')),multi=can('scope.all')&&S.branches.length>1,sts=['Low','Out of stock','Negative','Over max','Quarantine','Damaged','Expired','Expiring soon'];
 const opt=(v,l,c)=>`<option value="${esc(v)}" ${c===v?'selected':''}>${esc(l)}</option>`;
 const tq=D.prow.reduce((a,r)=>a+r.o.q,0),tv=D.prow.reduce((a,r)=>a+r.val,0),n=ovV==='prod'?D.prow.length:D.lrow.length,lim=ovLim;
 const body=ovV==='prod'?`<table><tr><th>SKU</th><th>Product</th><th>Category</th><th class="ra">On hand</th><th class="ra">Reserved</th><th class="ra">Available</th><th class="ra">Incoming</th><th class="ra">Quarantine</th>${cv?'<th class="ra">Value</th>':''}<th>Status</th><th>Where it is</th></tr>${D.prow.slice(0,lim).map(r=>`<tr><td>${esc(r.p.sku)}</td><td>${esc(r.p.name)}${r.p.track&&r.p.track!=='none'?' <span class="tag">'+(r.p.track==='lot'?'lots':'serials')+'</span>':''}</td><td>${esc(r.p.category||'')}</td><td class="ra"><b>${r3(r.o.q)}</b> ${esc(r.p.uom||'')}</td><td class="ra">${r3(r.o.res)}</td><td class="ra">${r3(r.o.q-r.o.res)}</td><td class="ra">${r3(r.o.inc)}</td><td class="ra">${r3(r.o.qua)}</td>${cv?`<td class="ra">${money(r.val)}</td>`:''}<td>${ovTags(r.s)}</td><td class="mu">${esc(r.o.locs.join(' · '))}</td></tr>`).join('')||`<tr><td colspan="${cv?11:10}" class="mu">Nothing matches.</td></tr>`}</table>`
 :`<table><tr><th>Branch</th><th>Location</th><th>Type</th><th>SKU</th><th>Product</th><th>Lot / serial</th><th>Expiry</th><th class="ra">On hand</th>${cv?'<th class="ra">Value</th>':''}<th>Status</th></tr>${D.lrow.slice(0,lim).map(r=>`<tr><td>${esc(brName(r.br))}</td><td>${esc(r.lo.name||'')}</td><td>${esc(ovTypeName[r.lo.type]||r.lo.type||'')}</td><td>${esc(r.p.sku)}</td><td>${esc(r.p.name)}</td><td>${esc(r.lot)}</td><td>${esc(r.ex)}</td><td class="ra"><b>${r.q}</b> ${esc(r.p.uom||'')}</td>${cv?`<td class="ra">${money(r.val)}</td>`:''}<td>${ovTags(r.s)}</td></tr>`).join('')||`<tr><td colspan="${cv?10:9}" class="mu">Nothing matches.</td></tr>`}</table>`;
 const rc=ovRec?`<div class="pn"><h3>Balance check ${ovRec.iss.length?'<span class="tag expired">'+ovRec.iss.length+' problem(s)</span>':'<span class="tag">clean</span>'}</h3><p class="mu">${ovRec.checked} products checked at ${esc(String(ovRec.when).slice(0,19).replace('T',' '))}. Checks: negative balances, lot-tracked stock with no lot number, movements at unknown locations, movements booked to a different branch than their location, movements for unknown products. For the books-versus-stock check use Dashboard, Ledger check.</p>${ovRec.iss.length?`<div class="tw"><table><tr><th>Problem</th><th>Detail</th></tr>${ovRec.iss.slice(0,200).map(x=>`<tr><td>${esc(x[0])}</td><td>${esc(x[1])}</td></tr>`).join('')}</table></div>`:''}</div>`:'';
 return `<h2>Stock overview</h2>${ro()}<p class="mu">Reference view of all stock. It does not change anything. ${b==='ALL'?'All branches.':ovBr?esc(brName(ovBr))+'.':'This branch.'}</p>
 <div class="tb"><button class="${ovV==='prod'?'':'b2'}" onclick="ovV='prod';render()">By product</button><button class="${ovV==='loc'?'':'b2'}" onclick="ovV='loc';render()">By location and lot</button><button class="b2" onclick="ovV='card';render()">Stock card (period)</button>${search('Search product, SKU, lot, location')}
 ${multi?`<select onchange="ovBr=this.value;ovLoc='';render()" style="width:auto"><option value="">Current view</option>${S.branches.map(x=>opt(x.id,x.name,ovBr)).join('')}</select>`:''}
 <select onchange="ovLoc=this.value;render()" style="width:auto"><option value="">All locations</option>${locs.map(l=>opt(l.id,(multi?brName(l.branchId)+' / ':'')+l.name+' ('+(ovTypeName[l.type]||l.type)+')',ovLoc)).join('')}</select>
 <select onchange="ovCat=this.value;render()" style="width:auto"><option value="">All categories</option>${cats.map(c=>opt(c,c,ovCat)).join('')}</select>
 <select onchange="ovSt=this.value;render()" style="width:auto"><option value="">Any status</option>${sts.map(s=>opt(s,s,ovSt)).join('')}<option value="ok" ${ovSt==='ok'?'selected':''}>No flags</option></select>
 <button class="b2" onclick="ovCsv()">Export CSV</button><button class="b2" onclick="ovRec=ovRecon();render()">Check balances</button></div>
 ${rc}<div class="cards"><div class="card"><small>${ovV==='prod'?'Products shown':'Rows shown'}</small><b>${n}</b></div>${ovV==='prod'?`<div class="card"><small>Units on hand (shown)</small><b>${r3(tq)}</b></div>`:''}${cv&&ovV==='prod'?`<div class="card"><small>Value at cost (shown)</small><b>${money(r2(tv))}</b></div>`:''}</div>
 <div class="tw pn">${body}${n>lim?`<p class="mu" style="padding:8px">Showing ${lim} of ${n}. Narrow the filters, or <a href="#" onclick="ovLim+=500;render();return false">show 500 more</a>. Export CSV always includes every row.</p>`:''}</div>`}
function invDash(){const sc=scope(),T=tot(),idx=stockIdx(),since=addDays(today(),-90),soon=addDays(today(),30),td=today();
 const P=S.products.filter(p=>!pHidden(p)),per={};const ld=id=>per[id]||(per[id]={q:0,v:0,out:0,inc:0,res:0,qua:0,dmg:0,exp:0,near:0,cons:0});
 for(const p of P){const o=ld(p.id);o.q=T[p.id]||0;o.v=r2(o.q*(p.cost||0))}
 for(const k in idx){if(!idx[k])continue;const [l,pid]=k.split('|'),lo=getById('locations',l);if(!lo||!per[pid])continue;if(lo.owner)per[pid].cons+=idx[k];if(lo.type==='quarantine')per[pid].qua+=idx[k];else if(lo.type==='scrap'||lo.type==='damaged')per[pid].dmg+=idx[k]}
 for(const p of P)per[p.id].v=r2((per[p.id].q-per[p.id].cons)*(p.cost||0));
 for(const m of S.moves){if(m.date<since||m.q>=0||!per[m.p]||!inSc(m.branchId,sc))continue;if(['sale','delivery','pick','pos'].includes(m.type)||m.type==='sale')per[m.p].out+=-m.q}
 for(const o of S.po)if(inS(o)&&!['draft','awaiting','received','closed','cancelled'].includes(o.status))for(const l of o.lines||[])if(per[l.p])per[l.p].inc+=Math.max(0,(l.q||0)-(l.rec||0));
 for(const d of S.dos)if(inS(d)&&!['delivered','cancelled'].includes(d.status))for(const l of d.lines||[])if(per[l.p])per[l.p].res+=l.q||0;
 const lots=lotStock();for(const k in lots){if(lots[k]<=0)continue;const [l,pid,lot]=k.split('|');if(!lot||!per[pid])continue;const L=S.lots.find(x=>x.p===pid&&x.no===lot);if(L&&L.exp){if(L.exp<td)per[pid].exp+=lots[k];else if(L.exp<=soon)per[pid].near+=lots[k]}}
 const list=f=>P.filter(p=>f(p,per[p.id])),cov=(p,o)=>o.out>0?o.q/(o.out/90):Infinity;
 const G={
  products:['Products',list(()=>true)],stocked:['Products with stock',list((p,o)=>o.q>0)],
  out:['Out of stock',list((p,o)=>o.q<=0&&(p.reorder>0||o.out>0))],low:['Low stock (at or below reorder level)',list((p,o)=>p.reorder>0&&o.q>0&&o.q<=p.reorder)],
  over:['Overstocked (above max level)',list((p,o)=>p.max>0&&o.q>p.max)],neg:['Negative stock',list((p,o)=>o.q<0)],
  nonm:['Non-moving (nothing out in 90 days)',list((p,o)=>o.q>0&&o.out===0)],slow:['Slow-moving (cover over 180 days)',list((p,o)=>o.q>0&&o.out>0&&cov(p,o)>180)],fast:['Fast-moving (cover under 30 days)',list((p,o)=>o.q>0&&o.out>0&&cov(p,o)<30)],
  res:['Reserved on open delivery orders',list((p,o)=>o.res>0)],inc:['Incoming on open purchase orders',list((p,o)=>o.inc>0)],qua:['In quarantine',list((p,o)=>o.qua>0)],cons:['Consignment stock (owned by suppliers)',list((p,o)=>o.cons!==0)],dmg:['Damaged / scrap locations',list((p,o)=>o.dmg>0)],
  exp:['Expired stock',list((p,o)=>o.exp>0)],near:['Expiring within 30 days',list((p,o)=>o.near>0)]};
 const sum=k=>r2(P.reduce((s,p)=>s+per[p.id][k],0)),val=r2(P.reduce((s,p)=>s+per[p.id].v,0));
 const cogs=r2(S.journals.filter(j=>inS(j)&&!j.closing&&j.date>=addDays(td,-365)).reduce((s,j)=>s+j.lines.filter(l=>l.acc==='5000').reduce((a,l)=>a+l.dr-l.cr,0),0)),turn=val>0?r2(cogs/val):0,dio=turn>0?Math.round(365/turn):0;
 const xs=S.xfers.filter(x=>inS(x)||x.to===cur()).filter(x=>x.status==='sent').length,po=S.po.filter(o=>inS(o)&&['confirmed','partial'].includes(o.status)).length,dp=S.dos.filter(d=>inS(d)&&!['delivered','cancelled'].includes(d.status)).length;
 return{G,per,tot:{products:P.length,qty:r3(sum('q')),val,reserved:r3(sum('res')),avail:r3(sum('q')-sum('res')),inc:r3(sum('inc')),forecast:r3(sum('q')-sum('res')+sum('inc')),qua:r3(sum('qua')),cons:r3(sum('cons')),dmg:r3(sum('dmg')),exp:r3(sum('exp')),near:r3(sum('near')),out90:r3(sum('out')),cogs,turn,dio,xs,po,dp}}}
window._invDrill=k=>{const D=invDash(),g=D.G[k];if(!g)return;const rows=g[1].slice(0,300).map(p=>{const o=D.per[p.id];return`<tr><td>${esc(p.sku)}</td><td>${esc(p.name)}</td><td class="ra">${r3(o.q)}</td><td class="ra">${r3(o.res)}</td><td class="ra">${r3(o.q-o.res)}</td><td class="ra">${r3(o.inc)}</td><td class="ra">${r3(o.q-o.res+o.inc)}</td><td class="ra">${r3(o.qua)}</td><td class="ra">${can('v:cost')?money(o.v):''}</td><td class="ra">${r3(o.out)}</td></tr>`}).join('');
 modal(`<h3>${g[0]}: ${g[1].length}</h3><div class="tw"><table><tr><th>SKU</th><th>Product</th><th class="ra">On hand</th><th class="ra">Reserved</th><th class="ra">Available</th><th class="ra">Incoming</th><th class="ra">Forecast</th><th class="ra">Quarantine</th><th class="ra">Value</th><th class="ra">Out, 90 days</th></tr>${rows||'<tr><td colspan="9" class="mu">None.</td></tr>'}</table></div>${g[1].length>300?'<p class="mu">First 300 shown.</p>':''}<div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`)};
function invDashPage(){const D=invDash(),t=D.tot,G=D.G,cv=can('v:cost'),card=(k,l)=>`<div class="card" style="cursor:pointer" onclick="_invDrill('${k}')"><small>${l}</small><b>${G[k][1].length}</b></div>`;
 return `<h2>Inventory dashboard</h2>${ro()}<div class="tb"><button class="b2" onclick="_ledgerCheck()">Ledger check</button>${can('stock.adjust')?'<button class="b2" onclick="_revForm()">Reverse a posting</button>':''}</div><p class="mu">Click a card to see the products behind it. ${scope()==='ALL'?'All branches.':'This branch.'}</p>
 <div class="cards"><div class="card" style="cursor:pointer" onclick="_invDrill('products')"><small>Products</small><b>${t.products}</b></div><div class="card"><small>Stock on hand (units)</small><b>${t.qty}</b></div>${cv?`<div class="card"><small>Value of our own stock (at cost)</small><b>${money(t.val)}</b></div>`:''}<div class="card"><small>Available (on hand − reserved)</small><b>${t.avail}</b></div><div class="card"><small>Reserved (open deliveries)</small><b>${t.reserved}</b></div><div class="card"><small>Incoming (open purchase orders)</small><b>${t.inc}</b></div><div class="card"><small>Forecast (available + incoming)</small><b>${t.forecast}</b></div><div class="card"><small>Out, last 90 days</small><b>${t.out90}</b></div></div>
 <h4>Needs attention</h4><div class="cards">${card('out','Out of stock')}${card('low','Low stock')}${card('over','Overstocked')}${card('neg','Negative stock')}${card('exp','Expired')}${card('near','Expiring in 30 days')}${card('qua','In quarantine')}${card('cons','Consignment (supplier-owned)')}${card('dmg','Damaged / scrap')}</div>
 <h4>Movement</h4><div class="cards">${card('fast','Fast-moving')}${card('slow','Slow-moving')}${card('nonm','Non-moving')}${card('res','Reserved')}${card('inc','Incoming')}</div>
 <h4>Pending work</h4><div class="cards"><div class="card"><small>Purchase orders to receive</small><b>${t.po}</b></div><div class="card"><small>Deliveries not yet delivered</small><b>${t.dp}</b></div><div class="card"><small>Transfers in transit</small><b>${t.xs}</b></div><div class="card"><small>Count sessions open</small><b>${S.csess.filter(c=>inS(c)&&['counting','review'].includes(c.status)).length}</b></div><div class="card"><small>Count accuracy (365 days)</small><b>${(()=>{const a=countAccuracy();return a.pct===null?'n/a':a.pct+'%'})()}</b></div></div>
 ${cv?`<h4>Turnover</h4><div class="cards"><div class="card"><small>Cost of goods sold, 365 days</small><b>${money(t.cogs)}</b></div><div class="card"><small>Inventory turnover</small><b>${t.turn}</b></div><div class="card"><small>Days inventory outstanding</small><b>${t.dio||'n/a'}</b></div></div>`:''}
 <p class="mu">Definitions: on hand is the sum of the stock ledger. Value leaves out consignment stock (locations owned by a supplier); accounting entries are not changed by consignment. Reserved is the quantity on open delivery orders. Incoming is ordered minus received on confirmed purchase orders. Non-moving means stock with nothing sold or delivered in 90 days; slow means more than 180 days of cover at the 90-day rate; fast means under 30 days. Turnover uses current stock value as the average inventory, so it is an estimate. Count accuracy comes from completed count sessions (Counts tab).</p>`}

/* ============ product master: barcodes, brand, type, image ============ */
/* A product can have its own barcode, extra barcodes (each worth 1 or more units, e.g. a carton code = 12) and a barcode on each pack size.
   Scanning any of them finds the product and the quantity. Numeric codes of 8, 12, 13 or 14 digits are checked as EAN/UPC/GTIN (check digit);
   other codes are treated as the shop's own codes. The same code on two products is refused. */
var bcVer=0;const scanBust=()=>{bcVer++};
function gtinOk(c){if(!/^\d+$/.test(c))return true;const n=c.length;
 const chk=s=>{const d=s.split('').map(Number),k=d.pop();let t=0;d.reverse().forEach((x,i)=>t+=x*(i%2?1:3));return(10-t%10)%10===k};
 if(n===12||n===13||n===14)return chk(c);
 if(n===8){if(chk(c))return true;if(c[0]==='0'||c[0]==='1'){const a=c.slice(1,7),l=a[5],b=c[0];let u;
   if('012'.includes(l))u=b+a[0]+a[1]+l+'0000'+a[2]+a[3]+a[4];else if(l==='3')u=b+a[0]+a[1]+a[2]+'00000'+a[3]+a[4];else if(l==='4')u=b+a[0]+a[1]+a[2]+a[3]+'00000'+a[4];else u=b+a.slice(0,5)+'0000'+l;
   return chk(u+c[7])}return false}
 return true}
const bcKind=c=>!/^\d+$/.test(c)?'own code':({8:'EAN-8/UPC-E',12:'UPC-A',13:'EAN-13',14:'GTIN-14'})[c.length]||'own code';
function parseBc(t){const out=[];for(const part of String(t||'').split(/[,;\n]+/)){const s=part.trim();if(!s)continue;const m=s.split(':'),code=m[0].trim(),n=m.length>1?+m[1]:1;
  if(!code)throw new Error('A barcode is empty in "'+s+'".');if(!(Number.isInteger(n)&&n>=1))throw new Error('Units for barcode '+code+' must be a whole number of 1 or more (write code:units, e.g. 5012345678900:12).');out.push({code,n})}return out}
const bcText=p=>(p.barcodes||[]).map(b=>b.n>1?b.code+':'+b.n:b.code).join(', ');
function bcList(p){const o=[];if(p.barcode)o.push({code:String(p.barcode),n:1,src:'main'});for(const b of p.barcodes||[])o.push({code:b.code,n:b.n||1,src:'extra'});for(const k of p.packs||[])if(k.barcode)o.push({code:String(k.barcode),n:k.n,src:'pack of '+k.n});return o}
let _bcI=null,_bcA=null,_bcL=-1,_bcV=-1;
function bcIdx(){const arr=S.products;if(_bcI&&_bcA===arr&&_bcL===arr.length&&_bcV===bcVer)return _bcI;const m=new Map(),dup=new Map();
 for(const p of arr){if(p.del)continue;for(const b of bcList(p)){const k=lw(b.code);if(!k)continue;if(m.has(k)){if(m.get(k).p!==p){const d=dup.get(k)||[m.get(k).p];if(!d.includes(p))d.push(p);dup.set(k,d)}}else m.set(k,{p,n:b.n})}}
 for(const p of arr){if(p.del)continue;const k=lw(p.sku);if(k&&!m.has(k))m.set(k,{p,n:1})}
 _bcI=m;_bcI.dups=dup;_bcA=arr;_bcL=arr.length;_bcV=bcVer;return m}
const bcFind=v=>bcIdx().get(lw(v))||null;
/* codes of one product checked against the rest of the catalogue; returns {err,warn} */
function bcCheckProduct(id,codes){const warn=[],seen=new Set();
 for(const c of codes){const k=lw(c);if(!k)continue;if(seen.has(k))return{err:'The code '+c+' is entered twice on this product.'};seen.add(k)}
 const others=new Map();for(const p of S.products){if(p.del||p.id===id)continue;for(const b of bcList(p))others.set(lw(b.code),p)}
 for(const c of codes){const o=others.get(lw(c));if(o)return{err:'The code '+c+' already belongs to '+o.name+' ('+o.sku+').'};if(!gtinOk(c))warn.push(c)}
 return{err:'',warn}}
window._bcAudit=()=>{const I=bcIdx(),rows=[];for(const [k,ps] of I.dups)rows.push(['Duplicate',k,ps.map(p=>p.sku+' '+p.name).join(' / ')]);
 for(const p of S.products){if(p.del)continue;for(const b of bcList(p))if(!gtinOk(b.code))rows.push(['Wrong check digit',b.code,p.sku+' '+p.name+' ('+b.src+')'])}
 modal(`<h3>Barcode check</h3><p class="mu">${rows.length?rows.length+' problem(s). Fix them in the product (Edit) or the pack prices.':'No duplicate barcodes and no wrong check digits.'}</p><div class="tw"><table><tr><th>Problem</th><th>Code</th><th>Product</th></tr>${rows.slice(0,200).map(r=>`<tr><td>${r[0]}</td><td>${esc(r[1])}</td><td>${esc(r[2])}</td></tr>`).join('')}</table></div><div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`)};
const PTYPES=[['','—'],['storable','Storable product'],['consumable','Consumable'],['service','Service'],['raw','Raw material'],['finished','Finished product'],['semi','Semi-finished product'],['packaging','Packaging material'],['spare','Spare part'],['pharma','Pharmaceutical product'],['perishable','Perishable product']];

/* ============ warehouse layout: zone > aisle > rack > shelf > bin, capacity, consignment ============ */
/* Containers (zone, aisle, rack, shelf) hold no stock themselves; bins are ordinary storage locations with a parent, so every
   existing screen, move and report keeps working. A container shows the total of everything under it. cap = most units a bin should hold
   (0 = no limit). owner = a supplier: stock at that location belongs to the supplier (consignment). */
const CONT=new Set(['zone','aisle','rack','shelf']),LVL=['zone','aisle','rack','shelf','bin'];
const locLive=l=>!l.del;
const locKids=id=>S.locations.filter(l=>l.parentId===id&&locLive(l)&&l.branchId===cur());
const locQtyMap=()=>{const idx=stockIdx(cur()),m={};for(const k in idx){if(!idx[k])continue;const l=k.split('|')[0];m[l]=(m[l]||0)+idx[k]}return m};
function locTreeQty(id,m){let q=m[id]||0;for(const c of locKids(id))q+=locTreeQty(c.id,m);return q}
function locRoom(id,m){const l=getById('locations',id);if(!l||!(l.cap>0))return Infinity;return r3(l.cap-((m||locQtyMap())[id]||0))}
function locPath(id){const o=[];let l=getById('locations',id),n=0;while(l&&n++<8){o.unshift(l.name);l=l.parentId?getById('locations',l.parentId):null}return o.join(' › ')}
function locDescend(id,out){out=out||[];for(const c of locKids(id)){out.push(c);locDescend(c.id,out)}return out}
window.locMgr=()=>{if(!need('settings.edit'))return;const m=locQtyMap(),roots=S.locations.filter(l=>l.branchId===cur()&&!l.parentId&&locLive(l));
 const bins=S.locations.filter(l=>l.branchId===cur()&&locLive(l)&&l.type==='storage'),capd=bins.filter(l=>l.cap>0),over=capd.filter(l=>(m[l.id]||0)>l.cap).length,full=capd.filter(l=>(m[l.id]||0)>=l.cap*0.9).length,empty=bins.filter(l=>!(m[l.id]>0)).length;
 const row=(l,d)=>{const q=locTreeQty(l.id,m),k=locKids(l.id),u=l.cap>0?Math.round(100*(m[l.id]||0)/l.cap):null;
  return `<tr><td style="padding-left:${8+d*18}px">${CONT.has(l.type)?'<b>'+esc(l.name)+'</b> <small class="mu">'+l.type+'</small>':esc(l.name)}${l.owner?' <span class="tag partial">consignment: '+esc(pn(l.owner))+'</span>':''}</td><td class="ra">${r3(q)}</td><td class="ra">${l.cap>0?l.cap:''}</td><td class="ra ${u>100?'low':''}">${u===null?'':u+'%'}</td><td class="ra"><button class="b2 sm" onclick="_locEdit('${l.id}')">Edit</button> ${CONT.has(l.type)||l.parentId?'':''}<button class="b2 sm" onclick="_locDel('${l.id}')">×</button></td></tr>`+k.sort((a,b)=>natCmp(a.name,b.name)).slice(0,400).map(c=>row(c,d+1)).join('')};
 modal(`<h3>Warehouse layout (this branch)</h3><div class="cards"><div class="card"><small>Bins</small><b>${bins.length}</b></div><div class="card"><small>Empty bins</small><b>${empty}</b></div><div class="card"><small>Bins with a limit</small><b>${capd.length}</b></div><div class="card"><small>Over 90% full</small><b>${full}</b></div><div class="card"><small>Over the limit</small><b class="${over?'low':''}">${over}</b></div></div>
 <div class="tb"><button onclick="_locGen()">+ Generate zone, aisles, racks, shelves and bins</button></div><div class="tw" style="max-height:50vh;overflow:auto"><table><tr><th>Location</th><th class="ra">Units</th><th class="ra">Limit</th><th class="ra">Used</th><th></th></tr>${roots.sort((a,b)=>natCmp(a.name,b.name)).slice(0,300).map(l=>row(l,0)).join('')||'<tr><td colspan="5" class="mu">No locations.</td></tr>'}</table></div><div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`,true)};
window._locEdit=id=>{const l=getById('locations',id);if(!l)return;openForm('Edit '+l.name,[{k:'name',label:'Name',val:l.name},{k:'cap',label:'Most units it should hold (0 = no limit)',type:'number',val:l.cap||0},
  {k:'owner',label:'Consignment: supplier who owns the stock here',type:'select',opts:[['','Our own stock']].concat(S.partners.filter(x=>x.type!=='customer').map(x=>[x.id,x.name])),val:l.owner||''}],o=>{
  const n=o.name.trim();if(!n)throw new Error('Name required');if(o.cap<0)throw new Error('The limit cannot be negative');if(S.locations.some(x=>x.id!==id&&x.branchId===l.branchId&&!x.del&&x.name.toLowerCase()===n.toLowerCase()))throw new Error('Another location already has that name.');
  if(CONT.has(l.type)&&o.owner)throw new Error('Set the owner on a bin, not on a zone, aisle, rack or shelf.');
  l.name=n;l.cap=o.cap;l.owner=o.owner;l.u=now();log('location edited',n);setTimeout(locMgr,0)})};
window._locDel=id=>{const l=getById('locations',id);if(!l)return;const m=locQtyMap(),all=[l].concat(locDescend(id));if(all.some(x=>Math.abs(m[x.id]||0)>0.0005))return alert('There is stock under '+l.name+'. Move it out first.');
 if(S.moves.some(x=>x.loc===id)&&!confirm('This location has history. It will be hidden, and its history is kept. Continue?'))return;
 if(['receiving','issuing','dispatch','shop','quarantine'].includes(l.type))return alert('This is a system location and cannot be removed.');
 all.forEach(x=>{x.del=true;x.u=now()});log('location removed',l.name+' ('+all.length+')');save();locMgr()};
window._locGen=()=>{const roots=S.locations.filter(l=>l.branchId===cur()&&!l.parentId&&locLive(l)&&CONT.has(l.type));
 openForm('Generate zone layout',[{k:'zone',label:'Zone name (e.g. A)',val:'A'},{k:'aisles',label:'Aisles',type:'number',val:2},{k:'racks',label:'Racks per aisle',type:'number',val:4},{k:'shelves',label:'Shelves per rack',type:'number',val:3},{k:'bins',label:'Bins per shelf',type:'number',val:2},{k:'cap',label:'Most units per bin (0 = no limit)',type:'number',val:0}],o=>{
  const z=o.zone.trim();if(!z)throw new Error('Zone name required');for(const k of['aisles','racks','shelves','bins'])if(!(Number.isInteger(o[k])&&o[k]>=1))throw new Error(k+' must be a whole number of 1 or more.');if(o.cap<0)throw new Error('The limit cannot be negative');
  const total=o.aisles*o.racks*o.shelves*o.bins;if(total>3000)throw new Error('That would create '+total+' bins. Create at most 3000 at a time.');
  const b=cur(),pad=n=>String(n).padStart(2,'0'),L=S.locations,names=new Set(L.filter(x=>x.branchId===b&&!x.del).map(x=>x.name.toLowerCase()));
  const mk=(name,type,parent)=>{if(names.has(name.toLowerCase()))throw new Error('"'+name+'" already exists. Use another zone name.');names.add(name.toLowerCase());const id='L_'+b+'_'+name.replace(/\W/g,'');if(L.some(x=>x.id===id))throw new Error('"'+name+'" clashes with an existing location id.');const rec={id,branchId:b,name,type,lvl:type==='storage'?'bin':type,parentId:parent||'',cap:type==='storage'?o.cap:0,u:now()};L.push(rec);return rec};
  const made=[];try{const zn=mk(z,'zone','');made.push(zn);
   for(let a=1;a<=o.aisles;a++){const an=mk(z+'-'+pad(a),'aisle',zn.id);made.push(an);
    for(let r=1;r<=o.racks;r++){const rn=mk(an.name+'-'+pad(r),'rack',an.id);made.push(rn);
     for(let s=1;s<=o.shelves;s++){const sn=mk(rn.name+'-'+pad(s),'shelf',rn.id);made.push(sn);
      for(let x=1;x<=o.bins;x++)made.push(mk(sn.name+'-'+pad(x),'storage',sn.id))}}}}
  catch(e){made.forEach(x=>{const i=L.indexOf(x);if(i>=0)L.splice(i,1)});throw e}
  log('layout generated',z+': '+total+' bins');setTimeout(locMgr,0)})};

/* ============ stock engine safeguards: double-post guard, ledger check, reversal ============ */
/* 1. A second identical click on a posting action within 2 seconds is ignored, but only when the first one actually posted something (a refused or failed attempt can be retried at once). */
const _once=new Map();
function onceGuard(names){for(const name of names){const f=window[name];if(typeof f!=='function'||f._once)continue;
  const w=function(...a){let k;try{k=name+'|'+JSON.stringify(a)}catch(e){k=name}const t=Date.now(),l=_once.get(k);if(l&&t-l<2000)return;_once.set(k,t);const n0=S.moves.length,j0=S.journals.length,chk=()=>{if(S.moves.length===n0&&S.journals.length===j0)_once.delete(k)};
   try{const r=f.apply(this,a);if(r&&typeof r.then==='function')return r.then(v=>{chk();return v},e=>{_once.delete(k);throw e});chk();return r}catch(e){_once.delete(k);throw e}};w._once=true;window[name]=w}}
onceGuard(['mfgDone','ncrScrap']);   // only where no status check stops a repeat; deliveries, transfers, cancels and QC decisions already refuse a second run with a clear message
/* 2. Ledger check: finds problems in the stock ledger and compares the fast balances with a fresh recount of every movement. */
const STOCKACC=new Set(['1200','5000','5100']);
function ledgerCheck(){const out=[],add=(kind,detail,n)=>out.push({kind,detail,n:n||1});
 const prodIds=new Set(S.products.map(p=>p.id)),locIds=new Map(S.locations.map(l=>[l.id,l])),bal=new Map(),lotBal=new Map(),seen=new Map();
 let bad=0,orph=0,cont=0;const revd=new Set(S.moves.filter(m=>m.revOf).map(m=>m.revOf));
 for(const m of S.moves){if(!isFinite(m.q)||m.q===0){bad++;continue}
  if(!prodIds.has(m.p))orph++;const L=locIds.get(m.loc);if(!L)orph++;else if(CONT.has(L.type))cont++;
  const k=m.branchId+'|'+m.loc+'|'+m.p;bal.set(k,r3((bal.get(k)||0)+m.q));const lk=k+'|'+(m.lot||'');lotBal.set(lk,r3((lotBal.get(lk)||0)+m.q));
  if(m.type!=='opening'&&m.type!=='archive'&&m.type!=='reversal'&&m.ref&&!revd.has(m.id)){const dk=[m.type,m.ref,m.p,m.loc,m.lot||'',m.q,m.cost||0].join('|'),o=seen.get(dk);if(o&&Math.abs(m.t-o.t)<10000)o.dup=(o.dup||1)+1;else if(!o)seen.set(dk,{t:m.t,m})}}
 if(bad)add('Movements with zero or invalid quantity',bad+' movement(s)',bad);if(orph)add('Movements pointing at a missing product or location',orph+' movement(s)',orph);if(cont)add('Stock sitting in a zone, aisle, rack or shelf instead of a bin',cont+' movement(s)',cont);
 for(const [k,o] of seen)if(o.dup)add('Possible double posting',o.m.type+' '+o.m.ref+' · '+(getById('products',o.m.p)||{}).name+' · qty '+o.m.q+' appears '+o.dup+' times within 10 seconds',o.dup);
 let neg=0;for(const [k,v] of bal)if(v<-0.0005){neg++;if(neg<=15){const [b,l,p]=k.split('|');add('Negative stock',(getById('products',p)||{name:p}).name+' at '+((locIds.get(l)||{}).name||l)+': '+v)}}
 if(neg>15)add('More negative balances',(neg-15)+' more not listed',neg-15);
 let lneg=0;for(const [k,v] of lotBal)if(v<-0.0005&&k.split('|')[3])lneg++;if(lneg)add('Negative stock inside a lot or serial',lneg+' lot balance(s)',lneg);
 // cached balances against a fresh recount (this branch scope)
 const sc=scope(),idx=stockIdx(sc),fresh={};for(const [k,v] of bal){const [b,l,p]=k.split('|');if(sc==='ALL'||b===sc){fresh[l+'|'+p]=r3((fresh[l+'|'+p]||0)+v)}}
 let drift=0;const keys=new Set(Object.keys(fresh).concat(Object.keys(idx)));for(const k of keys)if(Math.abs((idx[k]||0)-(fresh[k]||0))>0.0005){drift++;if(drift<=10)add('Balance differs from the ledger',k.replace('|',' / ')+': shown '+(idx[k]||0)+', ledger '+(fresh[k]||0))}
 if(drift>10)add('More balance differences',(drift-10)+' more',drift-10);
 let ub=0;for(const j of S.journals){const d=r2(j.lines.reduce((a,l)=>a+(l.dr||0),0)),c=r2(j.lines.reduce((a,l)=>a+(l.cr||0),0));if(d!==c)ub++}if(ub)add('Unbalanced journal entries',ub+' entry(ies)',ub);
 return{issues:out,moves:S.moves.length,journals:S.journals.length,scope:sc}}
window._ledgerCheck=()=>{const R=ledgerCheck();modal(`<h3>Ledger check</h3><p class="mu">${R.moves} stock movements and ${R.journals} journal entries read. ${R.issues.length?'<b>'+R.issues.length+' kind(s) of problem found.</b>':'<b>No problems found.</b> Every balance shown matches a fresh recount of the ledger.'}</p>${R.issues.length?`<div class="tw"><table><tr><th>Problem</th><th>Detail</th></tr>${R.issues.map(i=>`<tr><td>${esc(i.kind)}</td><td>${esc(i.detail)}</td></tr>`).join('')}</table></div>`:''}<div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`)};
/* 3. Reversal: never deletes anything. Posts opposite movements (and opposite journal entries that only touch stock accounts) and links them to the originals. */
function reverseRef(ref,reason){if(!need('stock.adjust'))return;ref=String(ref||'').trim();reason=String(reason||'').trim();if(!ref)throw new Error('Enter the reference to reverse.');if(reason.length<5)throw new Error('Give a reason (at least 5 characters).');
 const sc=scope(),orig=S.moves.filter(m=>m.ref===ref&&m.type!=='reversal'&&!m.arc&&(sc==='ALL'||m.branchId===sc));if(!orig.length)throw new Error('No stock movements found with reference '+ref+' in this branch.');
 const done=new Set(S.moves.filter(m=>m.revOf).map(m=>m.revOf));if(orig.some(m=>done.has(m.id)))throw new Error(ref+' has already been reversed.');
 const after=new Map();for(const m of S.moves){const k=m.branchId+'|'+m.loc+'|'+m.p+'|'+(m.lot||'');after.set(k,(after.get(k)||0)+m.q)}
 for(const m of orig){const k=m.branchId+'|'+m.loc+'|'+m.p+'|'+(m.lot||'');after.set(k,r3((after.get(k)||0)-m.q))}
 for(const [k,v] of after)if(v<-0.0005&&orig.some(m=>m.branchId+'|'+m.loc+'|'+m.p+'|'+(m.lot||'')===k)){const p=getById('products',k.split('|')[2]);throw new Error('Cannot reverse '+ref+': '+(p?p.name:'a product')+' has been sold or moved since, so stock would go below zero. Return or adjust it instead.')}
 const rref='REV-'+ref,savedBranch=cur();let nj=0,skipped=0;
 for(const m of orig){const before=S.moves.length;mv(m.p,m.loc,-m.q,'reversal',rref,m.cost||0,m.lot||'');const n=S.moves[S.moves.length-1];n.revOf=m.id;n.reason=reason;n.branchId=m.branchId}
 const doneJ=new Set(S.journals.filter(j=>j.revOf).map(j=>j.revOf));
 for(const j of S.journals.filter(j=>j.ref===ref&&!j.revOf&&!j.arc&&!j.closing&&(sc==='ALL'||j.branchId===sc))){if(doneJ.has(j.id))continue;
  if(j.lines.every(l=>STOCKACC.has(l.acc))){const n=je(rref,'Reversal of '+ref+': '+reason,j.lines.map(l=>({acc:l.acc,dr:l.cr,cr:l.dr})));if(n){n.revOf=j.id;nj++}}else skipped++}
 log('stock reversal',ref+' · '+orig.length+' movement(s) · '+reason);save();return{moves:orig.length,journals:nj,skipped}}
window._revForm=()=>{if(!need('stock.adjust'))return;openForm('Reverse a stock posting',[{k:'ref',label:'Reference (e.g. a receipt, delivery or transfer number)'},{k:'reason',label:'Reason'}],o=>{
  const r=reverseRef(o.ref,o.reason);setTimeout(()=>alert('Reversed '+r.moves+' stock movement(s) and '+r.journals+' stock journal entry(ies).'+(r.skipped?'\n\n'+r.skipped+' journal entry(ies) also touch payables, sales or other accounts and were NOT reversed. Handle those through the document itself (credit note, return or payment).':'')),0)},'Reverse')};

/* ============ receiving: goods received notes, over/under-delivery rules, discrepancy report ============ */
/* Every receipt now writes a GRN (goods received note) with the supplier's delivery note number, what was ordered, accepted and rejected.
   Rejected goods never enter stock. Receiving more than ordered is allowed only up to the over-delivery tolerance in Settings (0% by default).
   "Close short" finishes an order the supplier will not complete. */
if(!COLL.includes('grns'))COLL.push('grns');
const overTol=()=>Math.max(0,+S.settings.overRecvPct||0);
const maxRecv=l=>r3(l.q*(1+overTol()/100)-l.rec);
const REJ_WHY=[['damaged','Damaged'],['wrong','Wrong item'],['quality','Quality failed'],['expired','Expired / short dated'],['other','Other']];
function makeGrn(o,rows,hdr){const g=Object.assign({id:nid('GRN'),no:nextNo('GRN'),poId:o.id,po:o.no,vendorId:o.vendorId,branchId:cur(),date:today(),t:now(),by:U?U.id:'',lines:rows,u:now()},hdr);S.grns.push(g);return g}
window._grnSet=()=>{const v=+$('#ot_v').value;if(!(v>=0&&v<=50))return alert('Enter a percent from 0 to 50.');S.settings.overRecvPct=v;S.settings.dnRequired=$('#dn_v').value==='1';save();render()};
const grnPanel=()=>`<div class="pn"><h3>Receiving rules</h3><p class="mu">Receiving more than was ordered is refused unless you allow a tolerance. Every receipt makes a goods received note (GRN).</p><div class="tb"><label>Over-delivery allowed (% of ordered)<input id="ot_v" type="number" min="0" max="50" step="any" value="${overTol()}" style="max-width:110px"></label><label>Supplier delivery note number<select id="dn_v" style="max-width:150px"><option value="0">Optional</option><option value="1" ${S.settings.dnRequired?'selected':''}>Required</option></select></label><button onclick="_grnSet()">Save</button></div></div>`;
window._closeShort=id=>{if(!need('po.receive'))return;const o=getById('po',id);if(!o||!['confirmed','partial'].includes(o.status))return alert('Only open orders can be closed short.');
 const open=o.lines.filter(l=>l.rec<l.q);if(!open.length)return alert('Nothing is outstanding.');if(!o.lines.some(l=>l.rec>0))return alert('Nothing has been received yet. Cancel the order instead.');
 if(!confirm('Close '+o.no+' short? The supplier will not deliver the remaining '+open.map(l=>r3(l.q-l.rec)+' x '+prod(l.p).name).join(', ')+'. This cannot be undone.'))return;
 open.forEach(l=>{l.short=r3(l.q-l.rec)});o.status='received';o.shortClosed=true;log('order closed short',o.no);touch(o);save();closeM();render()};
function grnReport(){const sup={};for(const g of S.grns){const v=sup[g.vendorId]||(sup[g.vendorId]={n:0,acc:0,rej:0,rejV:0,bad:0,ord:0});v.n++;let bad=false;for(const l of g.lines){v.acc+=l.acc;v.rej+=l.rej;v.rejV+=l.rej*(l.cost||0);if(l.rej>0||l.acc+l.prev>l.ord||l.dnq&&l.dnq!==l.acc+l.rej)bad=true}if(bad)v.bad++}
 for(const o of S.po){if(!['partial','received','closed'].includes(o.status)&&!S.grns.some(g=>g.poId===o.id))continue;const v=sup[o.vendorId]||(sup[o.vendorId]={n:0,acc:0,rej:0,rejV:0,bad:0,ord:0});if(!S.grns.some(g=>g.poId===o.id))continue;v.ord=(v.ord||0)+o.lines.reduce((s,l)=>s+l.q,0);v.short=(v.short||0)+o.lines.reduce((s,l)=>s+(l.short||0),0);v.recT=(v.recT||0)+o.lines.reduce((s,l)=>s+l.rec,0)}
 const rows=Object.entries(sup).map(([id,v])=>`<tr><td>${esc(pn(id))}</td><td class="ra">${v.n}</td><td class="ra">${r3(v.ord||0)}</td><td class="ra">${r3(v.recT||0)}</td><td class="ra">${r3(v.short||0)}</td><td class="ra ${v.rej?'low':''}">${r3(v.rej)}</td><td class="ra">${v.ord?Math.round(100*(v.recT||0)/v.ord)+'%':''}</td><td class="ra">${(v.recT||0)+v.rej>0?Math.round(100*v.rej/((v.recT||0)+v.rej))+'%':''}</td><td class="ra">${v.bad}</td></tr>`).join('');
 const list=S.grns.slice().sort((a,b)=>b.t-a.t).slice(0,100).map(g=>`<tr><td>${esc(g.no)}</td><td>${g.date}</td><td>${esc(g.po)}</td><td>${esc(pn(g.vendorId))}</td><td>${esc(g.dn||'')}</td><td class="ra">${r3(g.lines.reduce((s,l)=>s+l.acc,0))}</td><td class="ra ${g.lines.some(l=>l.rej>0)?'low':''}">${r3(g.lines.reduce((s,l)=>s+l.rej,0))}</td><td class="ra"><button class="b2 sm" onclick="grnView('${g.id}')">View</button></td></tr>`).join('');
 modal(`<h3>Receiving report</h3><h4>By supplier</h4><div class="tw"><table><tr><th>Supplier</th><th class="ra">GRNs</th><th class="ra">Ordered</th><th class="ra">Received</th><th class="ra">Closed short</th><th class="ra">Rejected</th><th class="ra">Fill rate</th><th class="ra">Reject rate</th><th class="ra">GRNs with problems</th></tr>${rows||'<tr><td colspan="9" class="mu">No goods received notes yet.</td></tr>'}</table></div><h4>Goods received notes</h4><div class="tw" style="max-height:35vh;overflow:auto"><table><tr><th>GRN</th><th>Date</th><th>Order</th><th>Supplier</th><th>Delivery note</th><th class="ra">Accepted</th><th class="ra">Rejected</th><th></th></tr>${list||'<tr><td colspan="8" class="mu">None.</td></tr>'}</table></div><p class="mu">Fill rate = received ÷ ordered on orders that have a GRN. Reject rate = rejected ÷ (received + rejected).</p><div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`,true)}
window.grnReport=grnReport;
window.grnView=id=>{const g=getById('grns',id);if(!g)return;const body=`<h3>Goods received note ${esc(g.no)}</h3><p>Order ${esc(g.po)} · ${esc(pn(g.vendorId))} · ${g.date}<br>Supplier delivery note: <b>${esc(g.dn||'not given')}</b>${g.driver?' · Driver '+esc(g.driver):''}${g.vehicle?' · Vehicle '+esc(g.vehicle):''}${g.note?'<br>Note: '+esc(g.note):''}</p><table style="width:100%;border-collapse:collapse" border="1" cellpadding="4"><tr><th>Product</th><th>Ordered</th><th>Before</th><th>Accepted</th><th>Rejected</th><th>Reason</th><th>Lot</th></tr>${g.lines.map(l=>`<tr><td>${esc((getById('products',l.p)||{name:l.p}).name)}</td><td>${l.ord}</td><td>${l.prev}</td><td>${l.acc}</td><td>${l.rej}</td><td>${esc(l.why||'')}</td><td>${esc(l.lot||'')}</td></tr>`).join('')}</table><p>Received by: ${esc((S.users.find(u=>u.id===g.by)||{name:''}).name)}</p>`;
 modal(body+`<div class="ac"><button class="b2" onclick="closeM()">Close</button><button onclick="printDoc(\`${body.replace(/`/g,'')}\`)">Print</button></div>`)};

