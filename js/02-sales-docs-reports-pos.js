/* ============ batch 3: quotations, receipt paper, cloud restore, password reset ============ */
function printReceipt(){const w=S.settings.rcpW||'a4';if(w==='a4')return printDoc($('#rc').innerHTML);
 $('#print').innerHTML=`<style>@page{size:${w}mm auto;margin:2mm}#print{padding:0!important}</style><div style="width:${w==='58'?'50mm':'70mm'};font:11px/1.3 monospace">${$('#rc').innerHTML}</div>`;window.print()}
function restoreCloud(){if(!need('users.manage'))return;
 if(!confirm('Restore from a backup file into the COMPANY database?\n\nEvery record in the file will overwrite the live copy for all devices. Records created after the backup was taken are kept. A copy of the current data is downloaded first.'))return;
 if(prompt('Type RESTORE to continue')!=='RESTORE')return;dl('before-restore-'+today()+'.json',JSON.stringify(S));
 pick(d=>{if(!d.settings||!Array.isArray(d.products))return alert('Not a backup file.');let n=0;
  SYNCC().forEach(c=>{if(!Array.isArray(d[c]))return;const ids=new Set(d[c].map(r=>r.id));d[c].forEach(r=>{r.u=now();n++});S[c]=d[c].concat((S[c]||[]).filter(r=>!ids.has(r.id)))});
  migrate();log('restore from backup',n+' records');save();render();if(CLOUD)pushNow();alert(n+' records restored and sent to the company database.')})}
function resetPwForm(id){if(!need('users.manage'))return;const u=S.users.find(x=>x.id===id);if(!u)return;
 openForm('Reset password: '+u.name,[{k:'p1',label:'New password (min 6)',type:'password'},{k:'p2',label:'Repeat password',type:'password'}],o=>{
  if(o.p1.length<6)throw new Error('Password must be at least 6 characters');if(o.p1!==o.p2)throw new Error('Passwords do not match');
  (async()=>{try{fail(await SB.rpc('admin_set_password',{uid:id,pw:o.p1}));log('password reset',u.username);closeM();alert('Password changed for '+u.username+'. Tell them the new one; they must sign in again.')}
   catch(e){alert(/admin_set_password|schema cache|does not exist/i.test(e.message)?'The database is missing the password-reset function. Run supabase_batch3.sql in the Supabase SQL Editor first.':e.message)}})();return false},'Change password')}

/* quotations */
let qtDraft=[],qtHead={};
const qtTot=q=>{let net=0,tax=0;q.lines.forEach(l=>{const g=r2(l.q*l.price),n=r2(g*(1-(l.d||0)/100));net+=n;tax+=r2(n*(l.tr??tx(prod(l.p)))/100)});return{net:r2(net),tax:r2(tax),total:r2(net+tax)}};
const qtStatus=q=>['draft','sent'].includes(q.status)&&q.valid&&q.valid<today()?'expired':q.status;
function quotesPage(){const L=S.quotes.filter(inS).sort((a,b)=>b.t-a.t);
 const rows=L.map(q=>{const st=qtStatus(q),m=q.branchId===cur();return `<tr><td>${q.no}</td><td>${q.date}</td><td>${esc(pn(q.custId))}</td><td>${q.valid||''}</td><td class="ra">${money(qtTot(q).total)}</td><td><span class="tag ${st}">${st}</span>${q.doNo?' → '+q.doNo:''}</td><td class="ra"><button class="b2 sm" onclick="qtPrint('${q.id}')">Print</button> ${m&&['draft','expired'].includes(st)?`<button class="b2 sm" onclick="qtSet('${q.id}','sent')">Mark sent</button>`:''} ${m&&['draft','sent','expired'].includes(st)?`<button class="b2 sm" onclick="qtSet('${q.id}','accepted')">Accepted</button><button class="b2 sm" onclick="qtSet('${q.id}','declined')">Declined</button>`:''} ${m&&st==='accepted'?B('do.create',`<button class="sm" onclick="qtConvert('${q.id}')">Make delivery order</button>`):''}</td></tr>`}).join('');
 return `<h2>Quotations</h2>${ro()}<div class="tb">${B('do.create','<button onclick="qtNew()">+ Quotation</button>')}${dxRange()}<button class="b2" onclick="exportDocs('quotes')">Export CSV</button>${B('do.create','<button class="b2" onclick="impOpen(\'quotes\')">Import quotations</button>')}</div><div class="tw pn"><table><tr><th>No.</th><th>Date</th><th>Customer</th><th>Valid until</th><th class="ra">Total</th><th>Status</th><th></th></tr>${rows||'<tr><td colspan="7" class="mu">No quotations yet.</td></tr>'}</table></div><p class="mu">Flow: Quotation → customer accepts → Make delivery order → pick, load, deliver and invoice under Deliveries.</p>`}
function qtNew(){if(!need('do.create'))return;if(!S.products.length)return alert('Add products first.');qtDraft=[];qtHead={cust:'',valid:addDays(today(),14),note:''};qtModal()}
function qtModal(){const cs=S.partners.filter(x=>x.type!=='vendor'&&x.id!=='P_walkin'),h=qtHead;
 modal(`<h3>New quotation</h3><div class="fg"><label>Customer<select id="qt_c" onchange="$('#qt_pr').value=plPrice(prod($('#qt_p').value),+$('#qt_q').value||1,this.value).price">${cs.map(c=>`<option value="${c.id}" ${c.id===h.cust?'selected':''}>${esc(c.name)}</option>`).join('')}</select></label><label>Valid until<input id="qt_v" type="date" value="${h.valid}"></label><label>Notes / terms<input id="qt_n" value="${esc(h.note)}"></label></div>
 <h4>Add a line</h4><div class="fg"><label>Product<select id="qt_p" onchange="$('#qt_pr').value=plPrice(prod(this.value),+$('#qt_q').value||1,$('#qt_c').value).price">${S.products.filter(p=>!pHidden(p)).map(p=>`<option value="${p.id}">${esc(p.sku)} · ${esc(p.name)}</option>`).join('')}</select></label><label>Quantity<input id="qt_q" type="number" step="any" value="1" oninput="$('#qt_pr').value=plPrice(prod($('#qt_p').value),+this.value||1,$('#qt_c').value).price"></label><label>Unit price<input id="qt_pr" type="number" step="any" value="${S.products[0].price}"></label><label>Discount %<input id="qt_d" type="number" step="any" value="0"></label></div>
 <div class="ac"><button class="b2" onclick="qtAdd()">Add line</button></div>
 <div class="tw"><table><tr><th>Product</th><th>Qty</th><th>Price</th><th>Disc %</th><th class="ra">Amount</th><th></th></tr>${qtDraft.map((l,i)=>`<tr><td>${esc(prod(l.p).name)}</td><td>${l.q}</td><td>${money(l.price)}</td><td>${l.d||0}</td><td class="ra">${money(r2(l.q*l.price*(1-(l.d||0)/100)))}</td><td><button class="b2 sm" onclick="qtDraft.splice(${i},1);qtKeep();qtModal()">✕</button></td></tr>`).join('')||'<tr><td colspan="6" class="mu">No lines yet.</td></tr>'}</table></div>
 <p>Total incl. tax: <b>${money(qtTot({lines:qtDraft}).total)}</b></p><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="qtSave()">Save quotation</button></div>`,'w')}
function qtKeep(){qtHead={cust:$('#qt_c').value,valid:$('#qt_v').value,note:$('#qt_n').value}}
function qtAdd(){const p=$('#qt_p').value,q=+$('#qt_q').value,pr=+$('#qt_pr').value,d=+$('#qt_d').value||0;if(!(q>0))return alert('Quantity must be more than zero');if(!(pr>=0))return alert('Check the price');if(d<0||d>100)return alert('Discount must be 0-100');
 qtDraft.push({p,q,price:pr,d,tr:tx(prod(p))});qtKeep();qtModal()}
function qtSave(){qtKeep();if(!qtDraft.length)return alert('Add at least one line');if(!qtHead.cust)return alert('Choose a customer');if(!qtHead.valid)return alert('Choose a validity date');
 S.quotes.push({id:nid('Q'),no:nextNo('QUO'),branchId:cur(),date:today(),t:now(),custId:qtHead.cust,valid:qtHead.valid,note:qtHead.note,lines:qtDraft,status:'draft',by:U.id,byName:U.name,u:now()});log('quotation created',S.quotes.at(-1).no);qtDraft=[];closeM();save();render()}
function qtSet(id,st){const q=getById('quotes',id);if(!q||q.status==='converted')return;q.status=st;touch(q);log('quotation '+st,q.no);save();render()}
function qtConvert(id){if(!need('do.create'))return;const q=getById('quotes',id);if(!q||q.status!=='accepted')return;if(q.branchId!==cur())return alert('Convert it at the branch that made the quotation.');
 const d={id:nid('DO'),no:nextNo('DO'),branchId:cur(),date:today(),t:now(),custId:q.custId,x:{},lines:q.lines.map(l=>({p:l.p,q:l.q,price:l.price,d:l.d||0})),picks:[],status:'draft',u:now(),by:U.id};
 S.dos.push(d);q.status='converted';q.doId=d.id;q.doNo=d.no;touch(q);log('quotation converted',q.no+' to '+d.no);save();alert('Delivery order '+d.no+' created. Continue under Deliveries.');page='dos';render()}
function qtPrint(id){const q=getById('quotes',id),t=qtTot(q);
 printDoc(docHTML('Quotation '+q.no,`Customer: ${esc(pn(q.custId))} · Date: ${q.date} · Valid until: ${q.valid}`,['Item','Qty','Unit price','Disc %','Amount'],q.lines.map(l=>[esc(prod(l.p).name),l.q,money(l.price),l.d||0,money(r2(l.q*l.price*(1-(l.d||0)/100)))]),`<p>Subtotal ${money(t.net)} · Tax ${money(t.tax)} · <b>Total ${money(t.total)}</b></p>${q.note?`<p>${esc(q.note)}</p>`:''}<p class="mu">Prices are valid until ${q.valid}.</p>`))}
IC.quotes=IC.po||IC.dos||'';


/* ============ sales report: every product sold, POS and backend, any date range ============ */
let slF=today().slice(0,8)+'01',slT=today(),slSrc='',slCust='',slQ='',slView='prod',slRet=true;
const slCost=()=>can('v:acct');
function salesRows(f,t,o){o=o||{};const out=[],P=id=>getById('products',id)||{sku:'?',name:'(deleted product)',category:'',barcode:''},
 who=id=>!id||id==='P_walkin'?'Walk-in':pn(id),q=(o.q||'').trim().toLowerCase();
 const add=r=>{if(r.date<f||r.date>t)return;if(o.src&&r.srcKey!==o.src)return;if(o.cust&&r.custId!==o.cust&&!(o.cust==='P_walkin'&&!r.custId))return;
  const p=P(r.p);if(q&&!((p.name||'')+' '+(p.sku||'')+' '+(p.barcode||'')+' '+(p.category||'')).toLowerCase().includes(q))return;
  r.sku=p.sku;r.name=p.name;r.cat=p.category||'';r.cust=who(r.custId);r.disc=r2(r.gross-r.net);r.total=r2(r.net+r.tax);r.profit=r2(r.net-r.cost);out.push(r)};
 S.sales.filter(inS).forEach(x=>x.lines.forEach(l=>add({srcKey:'pos',src:'POS',doc:x.no,date:x.date,branch:x.branchId,custId:x.custId,p:l.p,q:l.q,price:l.price,gross:l.g??r2(l.q*l.price),net:l.net,tax:l.tax||0,cost:r2((l.cost||0)*l.q),by:x.byName||''})));
 S.invoices.filter(i=>inS(i)&&i.doId&&i.lines&&i.lines.length).forEach(i=>{const d=getById('dos',i.doId);i.lines.forEach((l,k)=>{const g=r2(l.q*l.price),n=r2(g*(1-(l.d||0)/100)),dl_=d&&d.lines[k]&&d.lines[k].p===l.p?d.lines[k]:null;
  add({srcKey:'do',src:'Backend (delivery)',doc:i.no+(d?' / '+d.no:''),date:i.date,branch:i.branchId,custId:i.custId,p:l.p,q:l.q,price:l.price,gross:g,net:n,tax:r2(n*(l.tr||0)/100),cost:r2(((dl_&&dl_.cost)||0)*l.q),by:d&&d.byName||''})})});
 if(o.ret!==false)S.returns.filter(r=>r.kind==='cust'&&inS(r)).forEach(r=>(r.lines||[]).forEach(l=>add({srcKey:r.srcType==='sale'?'pos':'do',src:'Return ('+(r.srcType==='sale'?'POS':'backend')+')',doc:r.no+' of '+(r.srcNo||''),date:r.date,branch:r.branchId,custId:r.partnerId==='P_walkin'?'':r.partnerId,p:l.p,q:-l.q,price:l.q?r2((l.g||l.net)/l.q):0,gross:-(l.g||l.net),net:-l.net,tax:-(l.tax||0),cost:-(l.cost||0),by:r.byName||''})));
 return out.sort((a,b)=>a.date<b.date?-1:a.date>b.date?1:a.doc<b.doc?-1:1)}
const slSum=a=>({q:r3(a.reduce((x,r)=>x+r.q,0)),gross:r2(a.reduce((x,r)=>x+r.gross,0)),disc:r2(a.reduce((x,r)=>x+r.disc,0)),net:r2(a.reduce((x,r)=>x+r.net,0)),tax:r2(a.reduce((x,r)=>x+r.tax,0)),total:r2(a.reduce((x,r)=>x+r.total,0)),cost:r2(a.reduce((x,r)=>x+r.cost,0)),profit:r2(a.reduce((x,r)=>x+r.profit,0)),docs:new Set(a.map(r=>r.doc)).size});
function slGroup(rows,keyFn,labelFn){const m=new Map();rows.forEach(r=>{const k=keyFn(r);(m.get(k)||m.set(k,[]).get(k)).push(r)});return[...m.entries()].map(([k,a])=>({k,...labelFn(a[0]),...slSum(a)}))}
function slTables(){const rows=salesRows(slF,slT,{src:slSrc,cust:slCust,q:slQ,ret:slRet}),cost=slCost(),T=slSum(rows);
 const prod_=slGroup(rows,r=>r.p,r=>({sku:r.sku,name:r.name,cat:r.cat})).sort((a,b)=>b.net-a.net),day=slGroup(rows,r=>r.date,r=>({date:r.date})).sort((a,b)=>a.date<b.date?-1:1);
 const H={prod:['SKU','Product','Category','Qty sold','Documents','Gross sales','Discounts','Net sales','Tax','Total'].concat(cost?['Cost','Profit','Margin %']:[]),
  day:['Date','Documents','Qty sold','Gross sales','Discounts','Net sales','Tax','Total'].concat(cost?['Cost','Profit']:[]),
  line:['Date','Source','Document','Branch','Customer','SKU','Product','Category','Qty','Unit price','Gross','Discount','Net','Tax','Total'].concat(cost?['Cost','Profit']:[]).concat(['Sold by'])};
 const B_=r=>(getById('branches',r.branch)||{name:r.branch}).name;
 const R={prod:prod_.map(g=>[g.sku,g.name,g.cat,g.q,g.docs,g.gross,g.disc,g.net,g.tax,g.total].concat(cost?[g.cost,g.profit,g.net?r2(g.profit/g.net*100):0]:[])),
  day:day.map(g=>[g.date,g.docs,g.q,g.gross,g.disc,g.net,g.tax,g.total].concat(cost?[g.cost,g.profit]:[])),
  line:rows.map(r=>[r.date,r.src,r.doc,B_(r),r.cust,r.sku,r.name,r.cat,r.q,r.price,r.gross,r.disc,r.net,r.tax,r.total].concat(cost?[r.cost,r.profit]:[]).concat([r.by]))};
 const MON={prod:[5,6,7,8,9,10,11],day:[3,4,5,6,7,8,9],line:[9,10,11,12,13,14,15,16]};
 return{rows,T,H,R,MON,cost}}
function salesPage(){const d=slTables(),T=d.T,cost=d.cost,cs=S.partners.filter(x=>x.type!=='vendor'&&x.id!=='P_walkin');
 const pre=(l,f,t)=>`<button class="b2 sm" onclick="slF='${f}';slT='${t}';render()">${l}</button>`,td=today(),ym=td.slice(0,7),y=td.slice(0,4),lm=new Date(+y,+td.slice(5,7)-2,1),lme=new Date(+y,+td.slice(5,7)-1,0);
 const view=slView,head=d.H[view],body=d.R[view],MON=d.MON[view],cap=500;
 const cell=(v,i)=>typeof v==='number'?`<td class="ra">${MON.includes(i)?money(v):(view==='prod'&&i===13?v+'%':fmtN(v).replace(/\.00$/,''))}</td>`:`<td>${esc(v)}</td>`;
 return `<h2>Sales</h2>${ro()}
 <div class="tb">${pre('Today',td,td)}${pre('Last 7 days',addDays(td,-6),td)}${pre('This month',ym+'-01',td)}${pre('Last month',ymd(lm),ymd(lme))}${pre('This year',y+'-01-01',td)}${pre('All time','2000-01-01',td)}</div>
 <div class="tb"><label style="width:auto">From <input type="date" value="${slF}" onchange="slF=this.value||slF;render()"></label><label style="width:auto">To <input type="date" value="${slT}" onchange="slT=this.value||slT;render()"></label>
 <select onchange="slSrc=this.value;render()"><option value="">POS and backend</option><option value="pos" ${slSrc==='pos'?'selected':''}>POS sales only</option><option value="do" ${slSrc==='do'?'selected':''}>Backend (delivery) only</option></select>
 <select onchange="slCust=this.value;render()"><option value="">All customers</option><option value="P_walkin" ${slCust==='P_walkin'?'selected':''}>Walk-in</option>${cs.map(c=>`<option value="${c.id}" ${c.id===slCust?'selected':''}>${esc(c.name)}</option>`).join('')}</select>
 <input placeholder="Product, SKU, barcode or category" value="${esc(slQ)}" onchange="slQ=this.value;render()" style="max-width:240px"><label style="width:auto;display:flex;gap:6px;align-items:center"><input type="checkbox" style="width:auto" ${slRet?'checked':''} onchange="slRet=this.checked;render()">Subtract returns</label></div>
 <div class="cards"><div class="card"><small>Units sold</small><b>${fmtN(T.q).replace(/\.00$/,'')}</b></div><div class="card"><small>Net sales</small><b>${money(T.net)}</b></div><div class="card"><small>Tax</small><b>${money(T.tax)}</b></div><div class="card"><small>Total incl. tax</small><b>${money(T.total)}</b></div>${cost?`<div class="card"><small>Gross profit</small><b>${money(T.profit)}</b></div>`:''}<div class="card"><small>Documents</small><b>${T.docs}</b></div></div>
 <div class="tb"><div class="tabs"><button class="${view==='prod'?'on':''}" onclick="slView='prod';render()">By product</button><button class="${view==='day'?'on':''}" onclick="slView='day';render()">By day</button><button class="${view==='line'?'on':''}" onclick="slView='line';render()">Every sale line</button></div><span class="sp"></span><button class="b2" onclick="slCsv()">Download CSV</button><button onclick="slXlsx()">Download Excel</button></div>
 <div class="tw pn"><table><tr>${head.map(h=>`<th class="${h==='Product'||h==='Customer'||h==='SKU'||h==='Date'||h==='Source'||h==='Document'||h==='Branch'||h==='Category'||h==='Sold by'?'':'ra'}">${h}</th>`).join('')}</tr>${body.slice(0,cap).map(r=>`<tr>${r.map(cell).join('')}</tr>`).join('')||`<tr><td colspan="${head.length}" class="mu">No sales in this range.</td></tr>`}</table></div>${body.length>cap?`<p class="mu">Showing the first ${cap} of ${body.length} rows. The download has all of them.</p>`:''}
 <p class="mu">${cost?'Profit = net sales minus the cost of the goods at the time of sale. ':''}Backend sales are delivery invoices. Credit sales made at the POS are counted once, as POS sales. Returns appear as negative lines and are subtracted when "Subtract returns" is ticked.</p>`}
function slFile(ext){return 'sales-'+slF+'-to-'+slT+(slView==='prod'?'-by-product':slView==='day'?'-by-day':'-lines')+'.'+ext}
function slCsv(){const d=slTables();dl(slFile('csv'),'﻿'+[d.H[slView]].concat(d.R[slView]).map(r=>r.map(v=>'"'+String(v??'').replace(/"/g,'""')+'"').join(',')).join('\r\n'),'text/csv')}
function slXlsx(){const d=slTables(),sh=[['By product','prod'],['By day','day'],['Every sale line','line']].map(([n,k])=>({name:n,rows:[d.H[k]].concat(d.R[k]),money:d.MON[k]}));
 const b=xlsxBlob(sh),a=document.createElement('a');a.href=URL.createObjectURL(b);a.download=slFile('xlsx');a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000)}
/* minimal .xlsx writer (no library): each sheet is rows of text/numbers; columns listed in money get a 2-decimal format */
function crc32(u8){if(!crc32.t){crc32.t=[];for(let n=0,c;n<256;n++){c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;crc32.t[n]=c>>>0}}let c=-1;for(let i=0;i<u8.length;i++)c=crc32.t[(c^u8[i])&255]^(c>>>8);return(c^-1)>>>0}
function zipStore(files){const en=new TextEncoder(),parts=[],cen=[];let off=0;
 files.forEach(f=>{const nm=en.encode(f.name),d=en.encode(f.text),crc=crc32(d),h=new DataView(new ArrayBuffer(30));
  h.setUint32(0,0x04034b50,true);h.setUint16(4,20,true);h.setUint16(6,0x0800,true);h.setUint16(12,0x21,true);h.setUint32(14,crc,true);h.setUint32(18,d.length,true);h.setUint32(22,d.length,true);h.setUint16(26,nm.length,true);
  parts.push(new Uint8Array(h.buffer),nm,d);
  const c=new DataView(new ArrayBuffer(46));c.setUint32(0,0x02014b50,true);c.setUint16(4,20,true);c.setUint16(6,20,true);c.setUint16(8,0x0800,true);c.setUint16(14,0x21,true);c.setUint32(16,crc,true);c.setUint32(20,d.length,true);c.setUint32(24,d.length,true);c.setUint16(28,nm.length,true);c.setUint32(42,off,true);
  cen.push(new Uint8Array(c.buffer),nm);off+=30+nm.length+d.length});
 const cs=cen.reduce((a,x)=>a+x.length,0),e=new DataView(new ArrayBuffer(22));e.setUint32(0,0x06054b50,true);e.setUint16(8,files.length,true);e.setUint16(10,files.length,true);e.setUint32(12,cs,true);e.setUint32(16,off,true);
 return new Blob([...parts,...cen,new Uint8Array(e.buffer)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})}
function xlsxBlob(sheets){const X=t=>String(t??'').replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g,'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;'),
 col=n=>{let s='';for(n++;n>0;n=Math.floor((n-1)/26))s=String.fromCharCode(65+(n-1)%26)+s;return s};
 const sheetXml=sh=>`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols><col min="1" max="${Math.max(1,sh.rows[0].length)}" width="16" customWidth="1"/></cols><sheetData>${sh.rows.map((r,ri)=>`<row r="${ri+1}">${r.map((v,ci)=>{const ref=col(ci)+(ri+1);return typeof v==='number'&&isFinite(v)?`<c r="${ref}"${ri&&sh.money.includes(ci)?' s="2"':''}><v>${v}</v></c>`:`<c r="${ref}" t="inlineStr"${ri?'':' s="1"'}><is><t xml:space="preserve">${X(v)}</t></is></c>`}).join('')}</row>`).join('')}</sheetData></worksheet>`;
 const files=[{name:'[Content_Types].xml',text:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets.map((_,i)=>`<Override PartName="/xl/worksheets/sheet${i+1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`).join('')}</Types>`},
 {name:'_rels/.rels',text:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`},
 {name:'xl/workbook.xml',text:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets.map((s,i)=>`<sheet name="${X(s.name)}" sheetId="${i+1}" r:id="rId${i+1}"/>`).join('')}</sheets></workbook>`},
 {name:'xl/_rels/workbook.xml.rels',text:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets.map((_,i)=>`<Relationship Id="rId${i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i+1}.xml"/>`).join('')}<Relationship Id="rId${sheets.length+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`},
 {name:'xl/styles.xml',text:`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="4" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs></styleSheet>`}]
 .concat(sheets.map((s,i)=>({name:`xl/worksheets/sheet${i+1}.xml`,text:sheetXml(s)})));
 return zipStore(files)}
IC.sales=IC.pos||'';

/* ============ import wizard & opening balances ============ */
const IMP={
 products:{label:'Products',perm:'prod.edit',cols:['sku','name','barcode','category','uom','cost','price','tax','reorder'],sample:[['SKU001','Sample item','123456','General','pcs','100','150','7.5','5']],
  check(r,seen){const e=[];if(!r.sku)e.push('sku missing');if(!r.name)e.push('name missing');if(seen.has(r.sku))e.push('sku repeated in file');seen.add(r.sku);
   ['cost','price','tax','reorder'].forEach(k=>{if(r[k]!==''&&!(+r[k]>=0))e.push(k+' must be a number ≥ 0')});return e},
  apply(rows){let a=0,u=0;rows.forEach(r=>{const o={sku:r.sku,name:r.name,barcode:r.barcode||'',category:r.category||'',uom:r.uom||'pcs',cost:+r.cost||0,price:+r.price||0,tax:r.tax===''?S.settings.taxRate:+r.tax,reorder:+r.reorder||0},e=S.products.find(p=>p.sku===o.sku);
   if(e){Object.assign(e,o,{u:now()});u++}else{S.products.push({id:nid('PR'),...o,u:now()});a++}});return a+' added, '+u+' updated'}},
 contacts:{label:'Customers & suppliers',perm:'partner.edit',cols:['name','type','phone','email','discount','terms_days'],sample:[['Sample Customer','customer','0800000000','a@b.com','0','30']],
  check(r,seen){const e=[];if(!r.name)e.push('name missing');if(!['customer','vendor','both'].includes((r.type||'').toLowerCase()))e.push('type must be customer, vendor or both');const k=(r.name||'').toLowerCase()+'|'+(r.type||'').toLowerCase();if(seen.has(k))e.push('repeated in file');seen.add(k);
   if(r.discount!==''&&!(+r.discount>=0&&+r.discount<=100))e.push('discount must be 0-100');return e},
  apply(rows){let a=0,sk=0;rows.forEach(r=>{const t=r.type.toLowerCase();if(S.partners.some(p=>p.name.toLowerCase()===r.name.toLowerCase()&&p.type===t)){sk++;return}
   S.partners.push({id:nid('C'),name:r.name,type:t,phone:r.phone||'',email:r.email||'',disc:+r.discount||0,terms:+r.terms_days||0,u:now()});a++});return a+' added, '+sk+' already existed (skipped)'}},
 stock:{label:'Opening stock',perm:'stock.adjust',cols:['sku','quantity','unit_cost','location','lot','date'],sample:[['SKU001','50','100','SHOP FLOOR','','']],
  check(r){const e=[],p=S.products.find(x=>x.sku===r.sku);if(!p)e.push('sku not found (import products first)');if(!(+r.quantity>0))e.push('quantity must be more than 0');if(r.unit_cost!==''&&!(+r.unit_cost>=0))e.push('unit_cost invalid');
   if(r.location&&!S.locations.some(l=>l.branchId===cur()&&l.name.toLowerCase()===r.location.toLowerCase()))e.push('location not found in this branch');
   const d=r.date||today();if(!/^\d{4}-\d{2}-\d{2}$/.test(d))e.push('date must be YYYY-MM-DD');else try{chkPeriod(d)}catch(x){e.push('period closed')}return e},
  apply(rows){const ref=nextNo('OPN');let val=0;const T=tot();
   rows.forEach(r=>{const p=S.products.find(x=>x.sku===r.sku),q=+r.quantity,c=r.unit_cost===''?p.cost:+r.unit_cost,
    loc=(S.locations.find(l=>l.branchId===cur()&&l.name.toLowerCase()===(r.location||'').toLowerCase())||locOf('shop')||recLoc()||S.locations.find(l=>l.branchId===cur())).id;
    const old=Math.max(0,totalQty(p.id));p.cost=r2((old*p.cost+q*c)/(old+q));p.u=now();mv(p.id,loc,q,'opening',ref,c,cleanLot(r.lot));val+=q*c});
   val=r2(val);je(ref,'Opening stock',[{acc:'1200',dr:val},{acc:'3000',cr:val}],{date:rows[0].date||today()});return rows.length+' lines, value '+money(val)}},
 balances:{label:'Opening account balances',perm:'je.manual',cols:['account','debit','credit','date'],sample:[['1000','500000','0',''],['3000','0','500000','']],
  check(r){const e=[];if(!S.accounts.some(a=>a.id===r.account))e.push('account code not found');if(['1100','2100','1200','1250','2110'].includes(r.account))e.push('use the customer, supplier or stock import for this account');
   if(!(+r.debit>=0)||!(+r.credit>=0))e.push('debit/credit invalid');if(+r.debit&&+r.credit)e.push('use only one of debit or credit');
   const d=r.date||today();if(!/^\d{4}-\d{2}-\d{2}$/.test(d))e.push('date must be YYYY-MM-DD');else try{chkPeriod(d)}catch(x){e.push('period closed')}return e},
  total(rows){const d=r2(rows.reduce((a,r)=>a+(+r.debit||0),0)),c=r2(rows.reduce((a,r)=>a+(+r.credit||0),0));return d===c?'':'Debits '+money(d)+' and credits '+money(c)+' do not balance (difference '+money(Math.abs(d-c))+')'},
  apply(rows){const ref=nextNo('OPB');je(ref,'Opening balances',rows.map(r=>({acc:r.account,dr:+r.debit||0,cr:+r.credit||0})),{date:rows[0].date||today()});return rows.length+' lines posted'}},
 ar:{label:'Customers owing us (open invoices)',perm:'je.manual',cols:['customer','invoice_no','date','amount'],sample:[['Sample Customer','OLD-001','2026-11-20','25000']],
  check(r,seen){const e=[];if(!S.partners.some(p=>p.name.toLowerCase()===(r.customer||'').toLowerCase()&&p.type!=='vendor'))e.push('customer not found (import contacts first)');if(!r.invoice_no)e.push('invoice_no missing');
   if(seen.has(r.invoice_no)||S.invoices.some(i=>i.no===r.invoice_no))e.push('invoice_no already used');seen.add(r.invoice_no);if(!(+r.amount>0))e.push('amount must be more than 0');
   if(!/^\d{4}-\d{2}-\d{2}$/.test(r.date||''))e.push('date must be YYYY-MM-DD');else try{chkPeriod(r.date)}catch(x){e.push('period closed')}return e},
  apply(rows){let tot_=0;rows.forEach(r=>{const c=S.partners.find(p=>p.name.toLowerCase()===r.customer.toLowerCase()&&p.type!=='vendor'),a=r2(+r.amount);
   S.invoices.push({id:nid('IN'),no:r.invoice_no,branchId:cur(),doId:'',custId:c.id,date:r.date,t:now(),net:a,tax:0,total:a,opening:true,u:now()});je(r.invoice_no,'Opening receivable: '+c.name,[{acc:'1100',dr:a},{acc:'3000',cr:a}],{date:r.date});tot_+=a});return rows.length+' invoices, '+money(tot_)}},
 ap:{label:'We owe suppliers (open bills)',perm:'je.manual',cols:['supplier','bill_no','date','amount'],sample:[['Sample Supplier','B-001','2026-11-20','80000']],
  check(r,seen){const e=[];if(!S.partners.some(p=>p.name.toLowerCase()===(r.supplier||'').toLowerCase()&&p.type!=='customer'))e.push('supplier not found (import contacts first)');if(!r.bill_no)e.push('bill_no missing');
   if(seen.has(r.bill_no)||S.bills.some(i=>i.no===r.bill_no))e.push('bill_no already used');seen.add(r.bill_no);if(!(+r.amount>0))e.push('amount must be more than 0');
   if(!/^\d{4}-\d{2}-\d{2}$/.test(r.date||''))e.push('date must be YYYY-MM-DD');else try{chkPeriod(r.date)}catch(x){e.push('period closed')}return e},
  apply(rows){let tot_=0;rows.forEach(r=>{const c=S.partners.find(p=>p.name.toLowerCase()===r.supplier.toLowerCase()&&p.type!=='customer'),a=r2(+r.amount);
   S.bills.push({id:nid('BL'),no:r.bill_no,branchId:cur(),poId:'',vendorId:c.id,date:r.date,t:now(),net:a,tax:0,total:a,opening:true,memo:'Opening payable',u:now()});je(r.bill_no,'Opening payable: '+c.name,[{acc:'3000',dr:a},{acc:'2100',cr:a}],{date:r.date});tot_+=a});return rows.length+' bills, '+money(tot_)}}
 ,rfq:{label:'Purchase RFQs / orders (one row per line)',perm:'po.create',cols:['reference','vendor','sku','quantity','unit_cost','discount','date'],opt:['unit_cost','discount','date'],sample:[['RFQ-1','Sample Supplier','SKU001','100','80','0','']],
  check(r,seen){const e=[],D=seen.d=seen.d||{};if(!r.reference)e.push('reference missing');const v=S.partners.find(p=>p.name.toLowerCase()===(r.vendor||'').toLowerCase()&&p.type!=='customer');if(!v)e.push('vendor not found (import contacts first)');
   if(!S.products.some(p=>p.sku===r.sku))e.push('sku not found (import products first)');if(!(+r.quantity>0))e.push('quantity must be more than 0');if(r.unit_cost!==''&&!(+r.unit_cost>=0))e.push('unit_cost invalid');
   if(r.discount!==''&&!(+r.discount>=0&&+r.discount<=100))e.push('discount must be 0-100');if(r.date&&!/^\d{4}-\d{2}-\d{2}$/.test(r.date))e.push('date must be YYYY-MM-DD');
   if(r.reference){if(S.po.some(o=>o.extRef===r.reference&&o.branchId===cur()))e.push('reference already imported');const g=D[r.reference]=D[r.reference]||{v:(r.vendor||'').toLowerCase(),s:new Set()};if(g.v!==(r.vendor||'').toLowerCase())e.push('one reference must have one vendor');if(g.s.has(r.sku))e.push('sku repeated in this reference');g.s.add(r.sku)}return e},
  apply(rows){const g={};rows.forEach(r=>(g[r.reference]=g[r.reference]||[]).push(r));let n=0,ln=0;
   for(const ref in g){const L=g[ref],v=S.partners.find(p=>p.name.toLowerCase()===L[0].vendor.toLowerCase()&&p.type!=='customer');
    const lines=L.map(r=>{const p=S.products.find(x=>x.sku===r.sku),q=+r.quantity;return{p:p.id,q,c:r.unit_cost===''?(vprice(v.id,p.id,q)??p.cost):+r.unit_cost,d:+r.discount||0,rec:0,billed:0}});
    const rec={id:nid('PO'),no:nextNo('PO'),branchId:cur(),date:L[0].date||today(),t:now(),vendorId:v.id,x:{},lines,status:'draft',u:now(),by:U.id,extRef:ref};S.po.push(rec);fire('po.created',rec);n++;ln+=lines.length}
   return n+' RFQ(s) created as drafts, '+ln+' line(s). Confirm them under Purchases.'}}
 ,quotes:{label:'Quotations (one row per line)',perm:'do.create',cols:['reference','customer','sku','quantity','unit_price','discount','valid_until','date'],opt:['unit_price','discount','valid_until','date'],sample:[['Q-1','Sample Customer','SKU001','10','150','0','','']],
  check:(r,seen)=>impSalesCheck(r,seen,'quotes'),
  apply(rows){const g={};rows.forEach(r=>(g[r.reference]=g[r.reference]||[]).push(r));let n=0,ln=0;
   for(const ref in g){const L=g[ref],c=S.partners.find(p=>p.name.toLowerCase()===L[0].customer.toLowerCase()&&p.type!=='vendor'),dt=L[0].date||today();
    const lines=L.map(r=>{const p=S.products.find(x=>x.sku===r.sku);return{p:p.id,q:+r.quantity,price:r.unit_price===''?p.price:+r.unit_price,d:+r.discount||0,tr:tx(p)}});
    S.quotes.push({id:nid('Q'),no:nextNo('QUO'),branchId:cur(),date:dt,t:now(),custId:c.id,valid:L[0].valid_until||addDays(dt,14),note:'',lines,status:'draft',by:U.id,byName:U.name,u:now(),extRef:ref});n++;ln+=lines.length}
   return n+' quotation(s) created as drafts, '+ln+' line(s).'}}
 ,sorders:{label:'Sales orders: draft delivery orders (one row per line)',perm:'do.create',cols:['reference','customer','sku','quantity','unit_price','discount','date'],opt:['unit_price','discount','date'],sample:[['SO-1','Sample Customer','SKU001','10','150','0','']],
  check:(r,seen)=>impSalesCheck(r,seen,'dos'),
  apply(rows){const g={};rows.forEach(r=>(g[r.reference]=g[r.reference]||[]).push(r));let n=0,ln=0;
   for(const ref in g){const L=g[ref],c=S.partners.find(p=>p.name.toLowerCase()===L[0].customer.toLowerCase()&&p.type!=='vendor');
    const lines=L.map(r=>{const p=S.products.find(x=>x.sku===r.sku);return{p:p.id,q:+r.quantity,price:r.unit_price===''?p.price:+r.unit_price,d:+r.discount||0}});
    const rec={id:nid('DO'),no:nextNo('DO'),branchId:cur(),date:L[0].date||today(),t:now(),custId:c.id,x:{},lines,picks:[],status:'draft',u:now(),by:U.id,extRef:ref};S.dos.push(rec);fire('do.created',rec);n++;ln+=lines.length}
   return n+' draft delivery order(s) created, '+ln+' line(s). Pick, load and deliver them under Deliveries.'}}
};
function impSalesCheck(r,seen,coll){const e=[],D=seen.d=seen.d||{};if(!r.reference)e.push('reference missing');const c=S.partners.find(p=>p.name.toLowerCase()===(r.customer||'').toLowerCase()&&p.type!=='vendor');if(!c)e.push('customer not found (import contacts first)');
 if(!S.products.some(p=>p.sku===r.sku))e.push('sku not found (import products first)');if(!(+r.quantity>0))e.push('quantity must be more than 0');if(r.unit_price!==''&&!(+r.unit_price>=0))e.push('unit_price invalid');
 if(r.discount!==''&&!(+r.discount>=0&&+r.discount<=100))e.push('discount must be 0-100');if(r.date&&!/^\d{4}-\d{2}-\d{2}$/.test(r.date))e.push('date must be YYYY-MM-DD');if(r.valid_until&&!/^\d{4}-\d{2}-\d{2}$/.test(r.valid_until))e.push('valid_until must be YYYY-MM-DD');
 if(r.reference){if(S[coll].some(o=>o.extRef===r.reference&&o.branchId===cur()))e.push('reference already imported');const g=D[r.reference]=D[r.reference]||{c:(r.customer||'').toLowerCase(),s:new Set()};if(g.c!==(r.customer||'').toLowerCase())e.push('one reference must have one customer');if(g.s.has(r.sku))e.push('sku repeated in this reference');g.s.add(r.sku)}return e}
let impK='products',impRows=null;
const impKinds=()=>Object.keys(IMP).filter(k=>can(IMP[k].perm));
function importPanel(){if(!impKinds().length)return '';return `<div class="pn"><h3>Import data &amp; opening balances</h3><p class="mu">Bring in products, customers, suppliers, opening stock, opening account balances and unpaid invoices or bills from CSV files. Every file is checked first, and nothing is saved unless every row is valid.</p><div class="tb"><button onclick="impOpen()">Open import wizard</button></div></div>`}
function impOpen(k){const ks=impKinds();if(!ks.length)return;impK=k&&ks.includes(k)?k:(ks.includes(impK)?impK:ks[0]);impRows=null;impDraw('')}
function impDraw(report){const m=IMP[impK];
 modal(`<h3>Import data</h3><div class="fg"><label>What are you importing?<select onchange="impK=this.value;impRows=null;impDraw('')">${impKinds().map(k=>`<option value="${k}" ${k===impK?'selected':''}>${esc(IMP[k].label)}</option>`).join('')}</select></label></div>
 <p class="mu">Columns, in any order: <b>${m.cols.join(', ')}</b>. Records are posted to branch <b>${esc(brName(cur()))}</b>.${impK==='stock'?' Cost is averaged with any stock already on hand. Offsets Owner Equity.':''}${impK==='balances'?' Debits must equal credits.':''}${impK==='ar'||impK==='ap'?' Offsets Owner Equity.':''}</p>
 <div class="tb"><button class="b2" onclick="impTemplate()">Download template</button><input type="file" accept=".csv,text/csv" onchange="impLoad(this.files[0])"></div>${report}
 <div class="ac"><button class="b2" onclick="closeM()">Close</button>${impRows&&impRows.ok?`<button onclick="impRun()">Import ${impRows.rows.length} row(s)</button>`:''}</div>`,'w')}
function impTemplate(){const m=IMP[impK];dl('template-'+impK+'.csv',[m.cols].concat(m.sample).map(r=>r.map(v=>'"'+String(v).replace(/"/g,'""')+'"').join(',')).join('\n'),'text/csv')}
async function impLoad(f){if(!f)return;const m=IMP[impK];let t=await f.text();if(t.charCodeAt(0)===0xFEFF)t=t.slice(1);const all=parseCsv(t);
 if(all.length<2)return impDraw('<p class="low">The file has no data rows.</p>');
 const hd=all[0].map(h=>h.trim().toLowerCase().replace(/\s+/g,'_')),miss=m.cols.filter(c=>!hd.includes(c)&&!(['barcode','category','uom','tax','reorder','phone','email','discount','terms_days','location','lot','date','unit_cost'].includes(c))&&!((m.opt||[]).includes(c)));
 if(miss.length)return impDraw('<p class="low">Missing column(s): '+miss.join(', ')+'. Download the template to see the layout.</p>');
 const rows=all.slice(1).map(r=>{const o={};m.cols.forEach(c=>{const i=hd.indexOf(c);o[c]=i<0?'':String(r[i]??'').trim()});if('sku' in o)o.sku=untext(o.sku);return o});
 const seen=new Set(),errs=rows.map(r=>m.check(r,seen));let bad=errs.filter(e=>e.length).length,extra=!bad&&m.total?m.total(rows):'';
 impRows={rows,errs,ok:!bad&&!extra&&rows.length>0};
 const prev=rows.slice(0,200).map((r,i)=>`<tr class="${errs[i].length?'low':''}"><td>${i+2}</td>${m.cols.map(c=>`<td>${esc(r[c])}</td>`).join('')}<td>${errs[i].length?esc(errs[i].join('; ')):'OK'}</td></tr>`).join('');
 impDraw(`<p>${rows.length} row(s) read. ${bad?`<b class="low">${bad} row(s) have problems. Fix the file and upload it again.</b>`:extra?`<b class="low">${esc(extra)}</b>`:'<b>All rows are valid.</b>'}</p><div class="tw" style="max-height:280px;overflow:auto"><table><tr><th>Line</th>${m.cols.map(c=>`<th>${c}</th>`).join('')}<th>Check</th></tr>${prev}</table></div>${rows.length>200?'<p class="mu">Showing the first 200 rows.</p>':''}`)}
function impRun(){const m=IMP[impK];if(!impRows||!impRows.ok||!can(m.perm))return;
 const snap={m:S.moves.length,j:S.journals.length,i:S.invoices.length,b:S.bills.length,pr:S.products.length,pa:S.partners.length,po:S.po.length,qu:S.quotes.length,dd:S.dos.length,costs:S.products.map(p=>[p,p.cost])};
 try{const msg=m.apply(impRows.rows);log('import '+impK,msg);closeM();save();render();if(CLOUD)pushNow();alert('Import finished: '+msg)}
 catch(e){S.moves.length=snap.m;S.journals.length=snap.j;S.invoices.length=snap.i;S.bills.length=snap.b;S.products.length=snap.pr;S.partners.length=snap.pa;S.po.length=snap.po;S.quotes.length=snap.qu;S.dos.length=snap.dd;snap.costs.forEach(([p,c])=>p.cost=c);alert('Import stopped and undone: '+e.message)}}
function csvImport(){if(!need('prod.edit'))return;const i=document.createElement('input');i.type='file';i.accept='.csv';i.onchange=async()=>{const t=await i.files[0].text();const rows=t.split(/\r?\n/).filter(Boolean).slice(1).map(l=>(l.match(/("([^"]|"")*"|[^,]*)(,|$)/g)||[]).map(c=>c.replace(/,$/,'').replace(/^"|"$/g,'').replace(/""/g,'"')));
 let n=0;rows.forEach(r=>{if(!r[0]||!r[1])return;const o={sku:r[0],name:r[1],barcode:r[2]||'',category:r[3]||'',uom:r[4]||'pcs',cost:+r[5]||0,price:+r[6]||0,tax:r[7]===''||r[7]===undefined?S.settings.taxRate:+r[7],reorder:+r[8]||0};const e=S.products.find(p=>p.sku===o.sku);if(e)Object.assign(e,o,{u:now()});else S.products.push({id:nid('PR'),...o,u:now()});n++});save();render();alert(n+' products imported (columns: sku,name,barcode,category,uom,cost,price,tax,reorder).')};i.click()}

/* ============ contacts & loyalty ============ */
function partnerForm(id){if(!need('partner.edit'))return;const p=getById('partners',id)||{name:'',type:'vendor',phone:'',email:'',disc:0};
 openForm(id?'Edit contact':'New contact',[{k:'name',label:'Name',val:p.name},{k:'type',label:'Type',type:'select',opts:[['vendor','Vendor'],['customer','Customer'],['both','Both']],val:p.type},{k:'phone',label:'Phone',val:p.phone},{k:'email',label:'Email',val:p.email},{k:'disc',label:'Default discount % (customers)',type:'number',val:p.disc||0},{k:'terms',label:'Payment terms in days (0 = company default)',type:'number',val:p.terms||0},{k:'limit',label:'Credit limit for sales on account (0 = no limit)',type:'number',val:p.limit||0}].concat(xf('partner',p)),o=>{
 if(!o.name)throw new Error('Name is required');if(o.disc<0||o.disc>100)throw new Error('Discount must be 0-100');const x=xsave('partner',p,o);let rec=p;if(id)Object.assign(p,o,{x,u:now()});else{rec={id:nid('C'),...o,x,u:now()};S.partners.push(rec)}fire('partner.saved',rec)})}
function ptsForm(id){if(!need('loyalty.adjust'))return;openForm('Adjust loyalty points: '+esc(pn(id)),[{k:'pts',label:'Points to add (negative to remove)',type:'number',val:0},{k:'why',label:'Reason'}],o=>{
 if(!o.pts||!o.why)throw new Error('Enter points and a reason');S.points.push({id:nid('LP'),t:now(),branchId:cur(),cust:id,pts:Math.round(o.pts),type:'adjust',ref:o.why});log('points adjust',pn(id)+' '+o.pts+' ('+o.why+')')})}
function partnersPage(){const rows=S.partners.filter(p=>match(p.name+p.phone+p.email)).map(p=>`<tr><td>${esc(p.name)}</td><td>${p.type}</td><td>${esc(p.phone)}</td><td>${esc(p.email)}</td><td>${p.type!=='vendor'&&p.id!=='P_walkin'?(p.disc||0)+'%':''}</td><td>${p.type!=='vendor'&&p.id!=='P_walkin'?ptBal(p.id):''}</td>${xc('partner',p)}<td class="ra">${B('partner.edit',`<button class="b2 sm" onclick="partnerForm('${p.id}')">Edit</button>${p.id!=='P_walkin'?`<button class="b2 sm" onclick="portalShow('${p.id}')">Portal</button>`:''}`)} ${p.type!=='vendor'&&p.id!=='P_walkin'?B('loyalty.adjust',`<button class="b2 sm" onclick="ptsForm('${p.id}')">Points</button>`):''}</td></tr>`).join('');
 return `<h2>Contacts</h2><div class="tb">${search()}${B('partner.edit','<button onclick="partnerForm()">+ Contact</button>')}</div><div class="tw pn"><table><tr><th>Name</th><th>Type</th><th>Phone</th><th>Email</th><th>Disc.</th><th>Points</th>${xh('partner')}<th></th></tr>${rows}</table></div>`}

/* ============ order forms (PO / delivery) ============ */
function docHTML(title,meta,head,rows,foot){return `${brandHead()}<h3>${title}</h3><p>${meta}</p><table><tr>${head.map(h=>`<th>${h}</th>`).join('')}</tr>${rows.map(r=>`<tr>${r.map(c=>`<td>${c}</td>`).join('')}</tr>`).join('')}</table>${foot||''}`}

/* ============ purchases ============ */
function payForm(kind,id){if(!need('pay'))return;const d=(kind==='bill'?S.bills:S.invoices).find(x=>x.id===id),due=kind==='bill'?billDue(d):invDue(d),neg=due<0,out=Math.abs(due);
 const title=kind==='bill'?(neg?'Refund received from vendor ':'Pay bill '):(neg?'Refund to customer ':'Receive payment ');
 openForm(title+d.no,[{k:'amt',label:'Amount',type:'number',val:out},{k:'method',label:'Method',type:'select',opts:payOpts(),val:'1010'}],o=>{
  if(o.amt<=0||o.amt>out+0.001)throw new Error('Amount must be between 0 and '+out);
  S.payments.push({id:nid('PY'),kind,doc:id,amt:neg?-o.amt:o.amt,acc:o.method,date:today(),t:now(),branchId:cur(),by:U.id});
  const L=kind==='bill'?(neg?[{acc:o.method,dr:o.amt},{acc:'2100',cr:o.amt}]:[{acc:'2100',dr:o.amt},{acc:o.method,cr:o.amt}]):(neg?[{acc:'1100',dr:o.amt},{acc:o.method,cr:o.amt}]:[{acc:o.method,dr:o.amt},{acc:'1100',cr:o.amt}]);
  je(title+d.no,'Payment',L);log('payment',title+d.no+' '+o.amt)})}

/* ============ inventory ============ */

/* ============ deliveries (pick → load → deliver) ============ */
const doVal=d=>d.lines.reduce((a,l)=>a+l.q*l.price*(1-(l.d||0)/100),0);
let docLim=200;const docMore=(n,t)=>n>docLim?`<p class="mu" style="padding:8px">Showing the latest ${docLim} of ${n} ${t}. Use search or the date range to find older ones, or <a href="#" onclick="docLim+=500;render();return false">show 500 more</a>.</p>`:'';
function dosPage(){const allD=S.dos.filter(inS).sort((a,b)=>b.t-a.t),rows=allD.slice(0,docLim).map(d=>{const mine=d.branchId===cur(),s=d.status;
 const canc=mine&&['draft','picked','loaded'].includes(s)?B(s==='draft'?'do.create':'do.load',`<button class="b2 sm" onclick="cancelDO('${d.id}')">Cancel</button>`):'';
  const act=!mine?'':s==='draft'?`${B('do.pick',`<button class="b2 sm" onclick="pickList('${d.id}')">Pick list</button> <button class="sm" onclick="confirmPick('${d.id}')">Confirm picked</button>`)}`:s==='picked'?B('do.load',`<button class="sm" onclick="loadCheck('${d.id}')">Load check</button>`):s==='loaded'?B('do.deliver',`<button class="sm" onclick="deliver('${d.id}')">Deliver &amp; invoice</button>`):'';
 return `<tr><td>${d.no}</td><td>${d.date}</td><td>${esc(pn(d.custId))}</td><td>${money(doVal(d))}</td><td><span class="tag ${s}">${s}</span></td>${xc('do',d)}<td class="ra">${act} ${canc} ${['picked','loaded','delivered'].includes(s)?`<button class="b2 sm" onclick="printDN('${d.id}')">Delivery note</button>`:''} ${d.invoiceId?`<button class="b2 sm" onclick="printInv('${d.invoiceId}')">Invoice</button>`:''}</td></tr>`}).join('');
 return `<h2>Deliveries</h2>${ro()}<div class="tb">${B('do.create',`<button onclick="docForm('do')">+ Delivery order</button>`)}${B('do.pick',`<button class="b2" onclick="waveForm()">+ Pick wave</button>`)}${dxRange()}<button class="b2" onclick="exportDocs('dos')">Export CSV</button>${B('do.create',`<button class="b2" onclick="impOpen('sorders')">Import sales orders</button>`)}</div>${wavePanel()}<div class="tw pn"><table><tr><th>No.</th><th>Date</th><th>Customer</th><th>Value</th><th>Status</th>${xh('do')}<th></th></tr>${rows||'<tr><td colspan="6" class="mu">No delivery orders.</td></tr>'}</table>${docMore(allD.length,'deliveries')}</div>
 <p class="mu">Flow: Pick list → Confirm picked (storage → ISSUING BAY) → Load check (→ DISPATCH, every item ticked) → Deliver &amp; invoice. Returned goods: Returns → Customer returns.</p>`}
function cancelDO(id){const d=getById('dos',id);if(!d||!['draft','picked','loaded'].includes(d.status))return;
 if(!need(d.status==='draft'?'do.create':'do.load')||d.branchId!==cur())return;
 if(!confirm('Cancel delivery order '+d.no+'?'+(d.status==='draft'?'':' Picked stock will go back to its original location.')))return;
 if(d.status!=='draft'){const from=locOf(d.status==='picked'?'issuing':'dispatch'),have=lotStock(cur()),want={};
  d.picks.forEach(x=>{const k=from.id+'|'+x.p+'|'+(x.lot||'');want[k]=r3((want[k]||0)+x.q)});
  for(const k in want)if(r3(have[k]||0)<want[k])return alert('Cannot cancel: the picked stock is no longer in '+from.name+'.');
  d.picks.forEach(x=>{mv(x.p,from.id,-x.q,'cancel',d.no,0,x.lot);mv(x.p,x.loc,x.q,'cancel',d.no,0,x.lot)})}
 d.picks=[];d.status='cancelled';touch(d);log('delivery cancelled',d.no);save();render()}
function printInv(id){const i=getById('invoices',id),d=getById('dos',i.doId),L=i.lines||(d&&d.lines)||[],c=getById('partners',i.custId)||{};
 printDoc(docHTML('Invoice '+i.no,`${esc(br(i.branchId).name)}<br>Customer: ${esc(pn(i.custId))}${c.phone?' · '+esc(c.phone):''}<br>Date: ${i.date}${d?' · Delivery '+d.no:''}`,['Item','Qty','Unit price','Disc %','Tax %','Amount (excl. tax)'],
  L.map(l=>[esc(prod(l.p).name),l.q,money(l.price),l.d||0,l.tr??'',money(l.q*l.price*(1-(l.d||0)/100))]),`<p>Net: ${money(i.net)}<br>Tax: ${money(i.tax)}${i.fee?'<br>Delivery fee: '+money(i.fee):''}</p><h3>Total ${money(i.total)}</h3>`))}
function pickList(id){if(!need('do.pick'))return;const d=getById('dos',id);try{const pk=allocate(d);printDoc(docHTML('Pick List '+d.no,`Customer: ${esc(pn(d.custId))} · ${d.date}`,['Location','Item','Lot / expiry','Qty','Picked'],pk.sort((a,b)=>locName(a.loc).localeCompare(locName(b.loc),undefined,{numeric:true})).map(x=>[esc(locName(x.loc)),esc(prod(x.p).name),lotLabel(x.p,x.lot),x.q,'☐'])))}catch(e){alert(e.message)}}
function loadCheck(id){if(!need('do.load'))return;const d=getById('dos',id);
 window._okLoad=()=>{if($$('#lc input:not(:checked)').length)return alert('Tick every item to confirm it is on the vehicle.');const iss=locOf('issuing'),dis=locOf('dispatch');if(!dis)return alert('No DISPATCH location.');
  d.picks.forEach(x=>{mv(x.p,iss.id,-x.q,'load',d.no,0,x.lot);mv(x.p,dis.id,x.q,'load',d.no,0,x.lot)});d.status='loaded';touch(d);closeM();save();render()};
 modal(`<h3>Load check ${d.no}</h3><table id="lc">${d.picks.map(x=>`<tr><td><input type="checkbox" style="width:auto"></td><td>${esc(prod(x.p).name)}</td><td>${x.q}</td><td class="mu">from ${esc(locName(x.loc))}${x.lot?' · lot '+esc(x.lot):''}</td></tr>`).join('')}</table><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_okLoad()">Confirm loaded</button></div>`)}
function deliver(id){if(!need('do.deliver'))return;const d=getById('dos',id),dis=locOf('dispatch');let net=0,tax=0,cogs=0;
 d.lines.forEach(l=>{const p=prod(l.p);l.cost=p.cost;l.tr=tx(p);const n=l.q*l.price*(1-(l.d||0)/100);net+=n;tax+=n*tx(p)/100;cogs+=l.q*p.cost});net=r2(net);tax=r2(tax);const fee=r2(+d.webFee||0),total=r2(net+tax+fee);
 d.picks.forEach(x=>mv(x.p,dis.id,-x.q,'delivery',d.no,prod(x.p).cost,x.lot));
 const inv={id:nid('IN'),no:nextNo('INV'),branchId:cur(),doId:d.id,custId:d.custId,date:today(),t:now(),net,tax,total,fee,lines:d.lines.map(l=>({p:l.p,q:l.q,price:l.price,d:l.d||0,tr:l.tr})),u:now()};S.invoices.push(inv);
 je(inv.no,'Delivery '+d.no,[{acc:'1100',dr:total},{acc:'4000',cr:net},{acc:'4030',cr:fee},{acc:'2200',cr:tax},{acc:'5000',dr:cogs},{acc:'1200',cr:cogs}]);
 if(d.webPaid){const pa=Math.min(total,d.webAmt>0?r2(d.webAmt):total);if(pa>0){S.payments.push({id:nid('PY'),kind:'inv',doc:inv.id,amt:pa,acc:'1010',date:today(),t:now(),branchId:cur(),by:U.id,ref:d.webPaid,web:true});je(inv.no,'Card payment (online) '+d.webNo,[{acc:'1010',dr:pa},{acc:'1100',cr:pa}])}}
 d.status='delivered';d.invoiceId=inv.id;touch(d);fire('do.delivered',d);save();render();alert('Delivered. Invoice '+inv.no+' for '+money(total)+' created (see Accounting → Receivables).')}
function printDN(id){const d=getById('dos',id);printDoc(docHTML('Delivery Note '+d.no,`Customer: ${esc(pn(d.custId))} · ${d.date}`,['Item','Qty'],d.lines.map(l=>[esc(prod(l.p).name),l.q]),'<br><br><p>Received by: ______________________ &nbsp; Date: __________ &nbsp; Signature: __________</p>'))}

/* ============ POS: discounts + loyalty ============ */
function calc(){
 const L=cart.map(l=>{const p=prod(l.p),k=l.n?packsOf(p).find(x=>x.n===l.n):null,units=cartUnits(l),pl=l.n?null:plPrice(p,units,cust),unit=l.n?(k?k.price:r2(p.price*l.n)):pl.price,g=r2(l.q*unit),a0=r2(g-g*(l.d||0)/100),a=r2(a0-a0*disc/100);return{p:l.p,q:units,price:l.n?unit/l.n:pl.price,pr:pl&&pl.rule?pl.rule.id:'',pk:l.n||0,d:l.d||0,g,tr:tx(p),cost:p.cost,a}});
 const sub=r2(L.reduce((s,l)=>s+l.a,0)),isC=cust&&cust!=='P_walkin'&&S.settings.loyOn;
 let rv=0;
 if(isC&&redeem>0){let pts=Math.min(Math.floor(redeem),Math.max(0,ptBal(cust)));const cap=r2(sub*S.settings.loyMax/100);let v=r2(pts*S.settings.loyVal);if(v>cap){pts=Math.floor(cap/S.settings.loyVal);v=r2(pts*S.settings.loyVal)}rv=pts>=S.settings.loyMin?v:0}
 let left=rv;const cpv=coupon?couponValue(coupon,r2(sub-rv)):0;let cl=cpv;L.forEach((l,i)=>{const share=i===L.length-1?left:r2(rv*(sub?l.a/sub:0));l.rv=Math.min(share,l.a);left=r2(left-l.rv);l.cp=Math.min(i===L.length-1?cl:r2(cpv*(sub?l.a/sub:0)),r2(l.a-l.rv));cl=r2(cl-l.cp);l.net=r2(l.a-l.rv-l.cp);l.tax=r2(l.net*l.tr/100)});
 const gross=r2(L.reduce((s,l)=>s+l.g,0)),net=r2(L.reduce((s,l)=>s+l.net,0)),tax=r2(L.reduce((s,l)=>s+l.tax,0)),rvT=r2(L.reduce((s,l)=>s+l.rv,0)),cpT=r2(L.reduce((s,l)=>s+l.cp,0));
 return{lines:L,gross,disc:r2(gross-net),net,tax,total:r2(net+tax),rv:rvT,cp:cpT,pts:S.settings.loyVal?Math.round(rvT/S.settings.loyVal):0,earn:isC?Math.floor(net/S.settings.loyAmt*S.settings.loyPer):0,maxD:Math.max(0,...(cart.length?cart.map(l=>r2(100-(100-(l.d||0))*(100-disc)/100)):[disc]))}}
function clearCart(){coupon='';cart=[];disc=0;redeem=0;cust='';apprU=null;render()}
function setCust(v){cust=v;redeem=0;const p=getById('partners',v);if(p&&p.disc>0&&can('pos.disc'))disc=p.disc;render()}
function addCart(id,n){const l=cart.find(x=>x.p===id&&(x.n||0)===(n||0));if(l)l.q++;else cart.push(n?{p:id,q:1,d:0,n}:{p:id,q:1,d:0});render()}
function setQty(i,v){const n=r3(+v||0);if(n<=0)cart.splice(i,1);else if(cart[i].n&&n%1)alert('Packs must be whole numbers.');else if(prod(cart[i].p).track==='serial'&&n%1)alert('Serial-tracked items must be whole numbers.');else cart[i].q=n;render()}
function qty(i,d){cart[i].q+=d;if(cart[i].q<=0)cart.splice(i,1);render()}
const scanFind=(()=>{let m=null,a=null,l=-1;return v=>{const arr=S.products,hit=x=>(x.barcode||'').toLowerCase()===v||x.sku.toLowerCase()===v;
 if(a!==arr||l!==arr.length){m=new Map();for(let i=0;i<arr.length;i++){const x=arr[i],b=(x.barcode||'').toLowerCase(),k=(x.sku||'').toLowerCase();if(b&&!m.has(b))m.set(b,i);if(k&&!m.has(k))m.set(k,i)}a=arr;l=arr.length}
 const i=m.get(v);if(i!==undefined&&arr[i]&&hit(arr[i]))return arr[i];const f=arr.find(hit);if(f)a=null;return f}})();
function scanQ(v){v=v.trim().toLowerCase();const h=bcFind(v),p=h&&h.p;if(p&&pHidden(p)){q='';return alert(p.name+' is archived and cannot be sold. Restore it in Products first.')}if(p){q='';if(h.n>1)addCart(p.id,h.n);else chooseCart(p.id);setTimeout(()=>$('#q')?.focus(),0)}}
function receipt(id){const s=getById('sales',id);const cn=s.custId&&s.custId!=='P_walkin'?pn(s.custId):'';
 modal(`<div id="rc">${brandHead(true)}<p class="mu" style="text-align:center">${esc(br(s.branchId).name)} · ${s.no}<br>${new Date(s.t).toLocaleString()}${s.byName?'<br>Served by '+esc(s.byName):''}${cn?'<br>Customer: '+esc(cn):''}</p><table>${s.lines.map(l=>`<tr><td>${lineName(l)} × ${l.pk?r3(l.q/l.pk):l.q}${l.d?` (−${l.d}%)`:''}</td><td class="ra">${money(l.g??l.q*l.price)}</td></tr>`).join('')}</table><table class="tot">${s.disc?`<tr><td>Discounts</td><td class="ra">−${money(s.disc)}</td></tr>`:''}<tr><td>Tax</td><td class="ra">${money(s.tax)}</td></tr><tr><td>Total</td><td class="ra">${money(s.total)}</td></tr>${(s.pays||[{m:s.method,amt:s.total}]).map(x=>`<tr><td class="mu">Paid by ${(MLAB[x.m]||x.m).toLowerCase()}</td><td class="ra">${money(x.amt)}</td></tr>`).join('')}${s.change?`<tr><td>Change</td><td class="ra">${money(s.change)}</td></tr>`:''}</table>${S.settings.footer?`<p class="mu" style="text-align:center">${esc(S.settings.footer)}</p>`:''}${cn&&S.settings.loyOn?`<p>Points earned: ${s.earned||0}${s.redeemPts?' · redeemed: '+s.redeemPts:''} · balance: ${ptBal(s.custId)}</p>`:''}</div><div class="ac"><button class="b2" onclick="closeM()">Close</button><button class="b2" onclick="waReceipt('${s.id}')">WhatsApp</button><button onclick="printReceipt()">Print</button></div>`)}

/* ============ returns: customer returns/refunds, vendor returns ============ */
const retQty=(srcId,i)=>S.returns.filter(r=>r.kind==='cust'&&r.srcId===srcId).reduce((a,r)=>a+r.lines.filter(l=>l.i===i).reduce((s,l)=>s+l.q,0),0);
function retPage(){const tabs=`<div class="tabs"><button class="${rtab==='cust'?'on':''}" onclick="rtab='cust';render()">Customer returns &amp; refunds</button><button class="${rtab==='vend'?'on':''}" onclick="rtab='vend';render()">Return to vendor</button><button class="${rtab==='rma'?'on':''}" onclick="rtab='rma';render()">Authorisations (RMA)</button><button class="${rtab==='dmg'?'on':''}" onclick="rtab='dmg';render()">Damage reports</button><button class="${rtab==='claim'?'on':''}" onclick="rtab='claim';render()">Supplier claims</button></div>`;let body='';
 const hist=k=>S.returns.filter(r=>r.kind===k&&inS(r)).sort((a,b)=>b.t-a.t).slice(0,40).map(r=>`<tr><td>${r.no}</td><td>${r.date}</td><td>${esc(r.srcNo)}</td><td>${esc(pn(r.partnerId))}</td><td>${money(r.total)}</td><td>${esc(r.reason||'')}</td><td>${esc(r.byName||'')}${r.apprBy?' (ok: '+esc(r.apprBy)+')':''}</td><td class="ra"><button class="b2 sm" onclick="retSlip('${r.id}')">Print</button></td></tr>`).join('');
 const head='<tr><th>No.</th><th>Date</th><th>Source</th><th>Party</th><th>Value</th><th>Reason</th><th>By</th><th></th></tr>';
 if(rtab==='cust'){
  const sales=S.sales.filter(s=>inS(s)&&match(s.no+pn(s.custId||'')+s.date)).sort((a,b)=>b.t-a.t).slice(0,20);
  const invs=S.invoices.filter(i=>inS(i)&&match(i.no+pn(i.custId))).sort((a,b)=>b.t-a.t).slice(0,20);
  body=`<div class="tb">${search('Search receipt / invoice no. or customer')}</div>
  <div class="pn"><h3>POS sales</h3><div class="tw"><table><tr><th>Receipt</th><th>Date</th><th>Customer</th><th>Total</th><th></th></tr>${sales.map(s=>`<tr><td>${s.no}</td><td>${s.date}</td><td>${esc(s.custId&&s.custId!=='P_walkin'?pn(s.custId):'Walk-in')}</td><td>${money(s.total)}</td><td class="ra">${s.branchId===cur()?B('return.make',`<button class="sm" onclick="retForm('sale','${s.id}')">Return / refund</button>`):''}</td></tr>`).join('')||'<tr><td class="mu">None</td></tr>'}</table></div></div>
  <div class="pn"><h3>Delivery invoices</h3><div class="tw"><table><tr><th>Invoice</th><th>Date</th><th>Customer</th><th>Total</th><th>Due</th><th></th></tr>${invs.map(i=>`<tr><td>${i.no}</td><td>${i.date}</td><td>${esc(pn(i.custId))}</td><td>${money(i.total)}</td><td>${money(invDue(i))}</td><td class="ra">${i.branchId===cur()?B('return.make',`<button class="sm" onclick="retForm('inv','${i.id}')">Credit note / return</button>`):''}</td></tr>`).join('')||'<tr><td class="mu">None</td></tr>'}</table></div></div>
  <div class="pn"><h3>Return history</h3><div class="tw"><table>${head}${hist('cust')||'<tr><td colspan="8" class="mu">No returns yet.</td></tr>'}</table></div></div>`}
 else if(rtab==='rma')body=rmaTab();
 else if(rtab==='dmg')body=dmgTab();
 else if(rtab==='claim')body=claimsTab();
 else{
  const pos=S.po.filter(o=>inS(o)&&o.lines.some(l=>l.rec>0)&&match(o.no+pn(o.vendorId))).sort((a,b)=>b.t-a.t).slice(0,25);
  body=`<div class="tb">${search('Search PO number or vendor')}</div><div class="pn"><h3>Received purchase orders</h3><div class="tw"><table><tr><th>PO</th><th>Date</th><th>Vendor</th><th>Value received</th><th></th></tr>${pos.map(o=>`<tr><td>${o.no}</td><td>${o.date}</td><td>${esc(pn(o.vendorId))}</td><td>${money(o.lines.reduce((a,l)=>a+l.rec*lc(l),0))}</td><td class="ra">${o.branchId===cur()?B('return.vendor',`<button class="sm" onclick="vendRetForm('${o.id}')">Return to vendor</button>`):''}</td></tr>`).join('')||'<tr><td class="mu">None</td></tr>'}</table></div></div>
  <div class="pn"><h3>Vendor return history</h3><div class="tw"><table>${head}${hist('vend')||'<tr><td colspan="8" class="mu">No vendor returns yet.</td></tr>'}</table></div></div>`}
 return `<h2>Returns</h2>${ro()}${tabs}${body}`}
function retSlip(id){const r=S.returns.find(x=>x.id===id);
 printDoc(docHTML((r.kind==='cust'?'Credit / Refund Note ':'Return to Vendor ')+r.no,`${esc(pn(r.partnerId))} · ${r.date} · Ref ${esc(r.srcNo)} · ${esc(r.reason||'')}`,['Item','Qty','Amount'],r.lines.map(x=>[esc(prod(x.p).name),x.q,money(r.kind==='cust'?x.net+x.tax:x.q*x.c)]),`<h3>Total ${money(r.total)}</h3>`))}
function retDone(r){modal(`<h3>Recorded: ${r.no}</h3><p>${r.kind==='cust'?'Refund / credit':'Vendor return'} value: <b>${money(r.total)}</b></p>${r.giftCode?`<p>Store credit gift card: <b style="font-size:20px">${esc(r.giftCode)}</b><br><span class="mu">Give this code to the customer. It can be spent on any sale.</span></p>`:''}<div class="ac"><button class="b2" onclick="closeM();render()">Close</button><button onclick="retSlip('${r.id}')">Print slip</button></div>`)}
function retForm(srcType,id){if(!need('return.make'))return;let src,lines,cid;
 if(srcType==='sale'){src=getById('sales',id);lines=src.lines;cid=src.custId}
 else{src=getById('invoices',id);const d=getById('dos',src.doId);cid=src.custId;
  lines=d.lines.map(l=>{const p=prod(l.p),g=r2(l.q*l.price),net=r2(g*(1-(l.d||0)/100));return{p:l.p,q:l.q,price:l.price,g,net,tax:r2(net*(l.tr??tx(p))/100),cost:l.cost??p.cost,rv:0}})}
 if(src.branchId!==cur())return alert('Process this return at the branch where it was sold.');
 if(S.settings.rmaRequired&&!rmaFor(src))return alert('This return needs an approved authorisation (RMA) first. Request one under Returns → Authorisations.');
 const rows=lines.map((l,i)=>({l,i,left:l.q-retQty(src.id,i)})).filter(x=>x.left>0);if(!rows.length)return alert('Everything on this document has already been returned.');
 window._retTot=()=>{let t=0;$$('#rl input').forEach(inp=>{const l=lines[+inp.dataset.i],k=Math.min(+inp.value||0,l.q-retQty(src.id,+inp.dataset.i));if(k>0)t+=(l.net+l.tax)*k/l.q});$('#rtot').textContent=money(r2(t))};
 window._okRet=()=>{const items=[];$$('#rl input').forEach(inp=>{const i=+inp.dataset.i,l=lines[i],k=Math.min(+inp.value||0,l.q-retQty(src.id,i));if(k<=0)return;const f=k/l.q;
   items.push({i,p:l.p,q:k,net:r2(l.net*f),tax:r2(l.tax*f),g:r2(l.g*f),cost:r2(l.cost*k),rv:r2((l.rv||0)*f)})});
  if(!items.length)return alert('Enter a quantity to return');
  const o={reason:$('#rr').value,restock:$('#rs').value,method:$('#rm').value},total=r2(items.reduce((a,x)=>a+x.net+x.tax,0));
  const loc=srcType==='sale'?locOf('shop'):recLoc();if(o.restock!=='damaged'&&!loc)return alert('No location to put the goods back (SHOP FLOOR / RECEIVING BAY).');
  const run=u=>{try{retDone(postCustReturn(src,srcType,cid,items,o,u))}catch(e){alert(e.message)}};
  if(total>S.settings.refundAbove&&!can('return.approve'))approve('return.approve',run);else run(null)};
 const mopts=srcType==='sale'?[['1000','Refund in cash'],['1010','Refund to bank / card'],['2300','Store credit (new gift card)']]:[['credit','Credit note only (settle later)'],['1000','Refund in cash'],['1010','Refund to bank']];
 modal(`<h3>${srcType==='sale'?'Return / refund · '+src.no:'Credit note · '+src.no}</h3><div class="tw"><table id="rl"><tr><th>Item</th><th>Sold</th><th>Returnable</th><th>Return qty</th></tr>${rows.map(x=>`<tr><td>${esc(prod(x.l.p).name)}</td><td>${x.l.q}</td><td>${x.left}</td><td><input type="number" step="any" min="0" max="${x.left}" data-i="${x.i}" value="0" oninput="_retTot()"></td></tr>`).join('')}</table></div>
 <div class="fg" style="margin-top:8px"><label>Reason<select id="rr"><option>Defective</option><option>Wrong item</option><option>Customer changed mind</option><option>Damaged in transit</option><option>Other</option></select></label><label>Goods condition<select id="rs"><option value="resale">Resellable: back to stock</option><option value="inspect">Inspect first: hold in quarantine</option><option value="damaged">Damaged: write off</option></select></label><label>Settlement<select id="rm">${mopts.map(o=>`<option value="${o[0]}">${o[1]}</option>`).join('')}</select></label></div>
 <p>Refund value (incl. tax): <b id="rtot">${money(0)}</b>${S.settings.refundAbove?`<br><span class="mu">Above ${money(S.settings.refundAbove)} needs supervisor approval.</span>`:''}</p><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_okRet()">Process return</button></div>`,true)}
function postCustReturn(src,srcType,cid,items,o,appr){
 const net=r2(items.reduce((a,x)=>a+x.net,0)),tax=r2(items.reduce((a,x)=>a+x.tax,0)),total=r2(net+tax),cost=r2(items.reduce((a,x)=>a+x.cost,0));
 const r={id:nid('R'),no:nextNo('RTN'),kind:'cust',branchId:cur(),date:today(),t:now(),srcType,srcId:src.id,srcNo:src.no,partnerId:cid||'P_walkin',lines:items,net,tax,total,reason:o.reason,restock:o.restock,method:o.method,by:U.id,byName:U.name,apprBy:appr&&appr.id!==U.id?appr.name:'',docKind:srcType==='inv'?'inv':'',docId:srcType==='inv'?src.id:'',credit:srcType==='inv'?total:0,u:now()};
 S.returns.push(r);bustSums();
 items.forEach(x=>{x.lots=retLots(src,srcType,x)});
 if(o.restock!=='damaged'){const loc=srcType==='sale'?locOf('shop'):recLoc();items.forEach(x=>x.lots.forEach(y=>{mv(x.p,loc.id,y.q,'return',r.no,x.cost/x.q,y.lot);if(o.restock==='inspect')qcHold(x.p,y.q,y.lot,r.no,'',loc.id,x.cost/x.q)}))}
 const rm=rmaFor(src);if(rm){rm.status='used';rm.ret=r.no;r.rma=rm.no;touch(rm)}
 let cp=0;if(srcType==='sale'&&src.invId){const iv=getById('invoices',src.invId);if(iv){cp=r2(Math.min(total,Math.max(0,invDue(iv))));if(cp>0){r.docKind='inv';r.docId=iv.id;r.credit=cp;bustSums()}}}
 const L=[{acc:'4020',dr:net},{acc:'2200',dr:tax},srcType==='sale'?{acc:o.method,cr:r2(total-cp)}:{acc:'1100',cr:total}];if(cp>0)L.push({acc:'1100',cr:cp});
 if(o.restock!=='damaged')L.push({acc:'1200',dr:cost},{acc:'5000',cr:cost});
 je(r.no,(srcType==='sale'?'Sales return ':'Credit note ')+src.no,L);
 if(srcType==='sale'&&o.method==='2300'){const amt=r2(total-cp);if(amt>0){const code=gCode();S.vouchers.push({id:nid('VC'),kind:'gift',code,amt,to:'',note:'Store credit for '+r.no,on:true,branchId:cur(),by:U.id,byName:U.name,date:today(),t:now(),u:now(),credit:true});r.giftCode=code;log('store credit issued',code+' '+amt)}}
 if(srcType==='sale'&&src.coupon&&!src.couponVoid&&src.lines.every((l,i)=>retQty(src.id,i)>=l.q-0.0001)){src.couponVoid=true;touch(src);log('coupon use given back',src.coupon+' '+src.no)}
 if(srcType==='inv'&&o.method!=='credit'){const due=invDue(src);if(due<0){const amt=-due;S.payments.push({id:nid('PY'),kind:'inv',doc:src.id,amt:-amt,acc:o.method,date:today(),t:now(),branchId:cur(),by:U.id});je('Refund '+src.no,'Customer refund',[{acc:'1100',dr:amt},{acc:o.method,cr:amt}])}}
 if(srcType==='sale'&&src.custId&&src.custId!=='P_walkin'&&S.settings.loyOn){
  const back=-Math.round((src.earned||0)*(src.net?net/src.net:0));if(back)S.points.push({id:nid('LP'),t:now(),branchId:cur(),cust:src.custId,pts:back,type:'reverse',ref:r.no});
  const rest=Math.round(items.reduce((a,x)=>a+x.rv,0)/S.settings.loyVal);if(rest)S.points.push({id:nid('LP'),t:now(),branchId:cur(),cust:src.custId,pts:rest,type:'restore',ref:r.no})}
 log('customer return',r.no+' '+src.no+' '+total+(appr&&appr.id!==U.id?' approved by '+appr.name:''));save();return r}
function vendRetForm(poId){if(!need('return.vendor'))return;const o=getById('po',poId);if(o.branchId!==cur())return alert('Return it at the branch that received it.');
 const rows=o.lines.map((l,i)=>({l,i})).filter(x=>x.l.rec>0);
 window._okVR=()=>{const items=[];$$('#vr input').forEach(inp=>{const i=+inp.dataset.i,l=o.lines[i],k=Math.min(+inp.value||0,l.rec);if(k>0)items.push({i,k})});
  if(!items.length)return alert('Enter a quantity to return');
  try{retDone(postVendRet(o,items,$('#vl').value,$('#vm').value,$('#vw').value))}catch(e){alert(e.message)}};
 modal(`<h3>Return to vendor · ${o.no}</h3><p class="mu">${esc(pn(o.vendorId))}</p><div class="tw"><table id="vr"><tr><th>Item</th><th>Received</th><th>Unit cost</th><th>Return qty</th></tr>${rows.map(x=>`<tr><td>${esc(prod(x.l.p).name)}</td><td>${x.l.rec}</td><td>${money(lc(x.l))}</td><td><input type="number" step="any" min="0" max="${x.l.rec}" data-i="${x.i}" value="0"></td></tr>`).join('')}</table></div>
 <div class="fg" style="margin-top:8px"><label>Take stock from<select id="vl">${locOpts().map(l=>`<option value="${l[0]}">${esc(l[1])}</option>`).join('')}</select></label><label>Reason<select id="vw"><option>Defective</option><option>Wrong item</option><option>Damaged in transit</option><option>Over-supplied</option><option>Other</option></select></label><label>Settlement<select id="vm"><option value="credit">Debit note: reduce what we owe</option><option value="1000">Vendor refunded in cash</option><option value="1010">Vendor refunded to bank</option></select></label></div>
 <div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_okVR()">Post return</button></div>`,true)}
function postVendRet(o,items,loc,method,reason){
 const idx=stockIdx(cur()),agg={};items.forEach(x=>{const l=o.lines[x.i];if(x.k>l.rec)throw new Error('Cannot return more than was received');agg[l.p]=(agg[l.p]||0)+x.k});
 for(const p in agg)if((idx[loc+'|'+p]||0)<agg[p])throw new Error('Not enough '+prod(p).name+' at '+locName(loc)+'. Move it there first or pick another location.');
 const bill=S.bills.filter(b=>b.poId===o.id).sort((a,b)=>b.t-a.t)[0];
 /* reverse VAT at the rate each line was billed; older bills have no line rate, so use what that bill actually charged */
 const rateFor=i=>{for(const b of S.bills.filter(b=>b.poId===o.id).sort((a,b)=>b.t-a.t)){const row=(b.rows||[]).find(r=>r.i===i);if(row)return row.tr/100}return bill&&bill.net?bill.tax/bill.net:tx(prod(o.lines[i].p))/100};
 let unb=0,bv=0,vat=0;const lines=items.map(x=>{const l=o.lines[x.i],c=lc(l),bq=Math.max(0,x.k-(l.rec-l.billed));unb+=(x.k-bq)*c;bv+=bq*c;vat+=bq*c*rateFor(x.i);return{i:x.i,p:l.p,q:x.k,c,bq}});
 unb=r2(unb);bv=r2(bv);const tax=r2(vat),V=r2(unb+bv),total=r2(V+tax);
 const r={id:nid('R'),no:nextNo('RTV'),kind:'vend',branchId:cur(),date:today(),t:now(),srcType:'po',srcId:o.id,srcNo:o.no,partnerId:o.vendorId,lines,net:V,tax,total,reason,method,by:U.id,byName:U.name,apprBy:'',docKind:bv>0&&bill?'bill':'',docId:bv>0&&bill?bill.id:'',credit:bv>0&&bill?r2(bv+tax):0,u:now()};
 S.returns.push(r);bustSums();
 /* restate average cost so stock value stays equal to the Inventory account. Needs all-branch stock, so skipped for branch-limited users. */
 let resid=0;
 if(U.branchId==='ALL'){const by={};lines.forEach(x=>{const g=by[x.p]=by[x.p]||{q:0,v:0};g.q+=x.q;g.v+=x.q*x.c});
  for(const id in by){const pr=prod(id),T=totalQty(id),rem=r3(T-by[id].q),target=r2(T*pr.cost-by[id].v);
   /* write off only a real leftover (no stock left to carry it); kobo rounding of the 2-decimal average is left as on receipts */
   if(rem>0&&target>=0)pr.cost=r2(target/rem);else resid=r2(resid+target-Math.max(rem,0)*pr.cost);pr.u=now()}}
 lines.forEach(x=>{const l=o.lines[x.i];vrParts(o,l,x.q,loc).forEach(y=>mv(x.p,loc,-y.q,'vreturn',r.no,x.c,y.lot));vrTake(l,x.q);l.rec-=x.q;l.billed-=x.bq;l.ret=(l.ret||0)+x.q});
 o.status=o.lines.every(l=>l.rec>=l.q)?'received':o.lines.some(l=>l.rec>0)?'partial':'confirmed';touch(o);
 je(r.no,'Return to vendor '+o.no,[{acc:'1200',cr:V},{acc:'2110',dr:unb},{acc:'2100',dr:r2(bv+tax)},{acc:'1300',cr:tax},sg('1200',-resid),sg('5200',resid)]);
 if(method!=='credit'&&bill){const due=billDue(bill);if(due<0){const amt=-due;S.payments.push({id:nid('PY'),kind:'bill',doc:bill.id,amt:-amt,acc:method,date:today(),t:now(),branchId:cur(),by:U.id});je('Vendor refund '+bill.no,'Refund received',[{acc:method,dr:amt},{acc:'2100',cr:amt}])}}
 log('vendor return',r.no+' '+o.no+' '+total);save();return r}

