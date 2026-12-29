/* ============ POS: sessions, cash control, split payments, held orders ============ */
const MLAB={cash:'Cash',card:'Card',transfer:'Bank transfer',credit:'On account',gift:'Gift card'};
const curSess=()=>S.sessions.find(s=>s.branchId===cur()&&s.status==='open');
function sessStats(s){const end=s.closeT||Infinity,sales=S.sales.filter(x=>x.sessId===s.id),by={cash:0,card:0,transfer:0};
 sales.forEach(x=>(x.pays||[{m:x.method,amt:x.total}]).forEach(p=>{by[p.m]=r2((by[p.m]||0)+p.amt)}));
 const rets=S.returns.filter(r=>r.kind==='cust'&&r.srcType==='sale'&&r.branchId===s.branchId&&r.t>=s.openT&&r.t<=end),
  cashRef=r2(rets.filter(r=>r.method==='1000').reduce((a,r)=>a+r.total,0)),otherRef=r2(rets.filter(r=>r.method!=='1000').reduce((a,r)=>a+r.total,0)),
  mvs=S.cashmoves.filter(m=>m.sessId===s.id),cin=r2(mvs.filter(m=>m.amt>0).reduce((a,m)=>a+m.amt,0)),cout=r2(-mvs.filter(m=>m.amt<0).reduce((a,m)=>a+m.amt,0));
 return{sales,by,cashRef,otherRef,cin,cout,expected:r2(s.openFloat+by.cash-cashRef+cin-cout),gross:r2(sales.reduce((a,x)=>a+x.gross,0)),disc:r2(sales.reduce((a,x)=>a+x.disc,0)),tax:r2(sales.reduce((a,x)=>a+x.tax,0)),total:r2(sales.reduce((a,x)=>a+x.total,0))}}
function openSess(){if(!need('pos.session'))return;if(curSess())return alert('A session is already open.');
 const raw=$('#ses_f').value,fl=+raw;if(raw===''||!(fl>=0))return alert('Enter the cash in the drawer now (0 if empty).');
 const s={id:nid('SS'),no:nextNo('SES'),branchId:cur(),openT:now(),date:today(),openFloat:r2(fl),status:'open',openBy:U.id,openByName:U.name,note:$('#ses_n').value.trim(),u:now()};
 S.sessions.push(s);log('pos session opened',s.no+' float '+s.openFloat);save();render()}
function cashMoveForm(){if(!need('pos.session'))return;const s=curSess();if(!s)return alert('Open a session first.');
 const accs=S.accounts.filter(a=>a.id!=='1000').sort((a,b)=>a.id.localeCompare(b.id)).map(a=>[a.id,a.id+' · '+a.name]);
 openForm('Cash in / out',[{k:'dir',label:'Direction',type:'select',opts:[['out','Cash out (take money from the drawer)'],['in','Cash in (put money in the drawer)']],val:'out'},{k:'amt',label:'Amount',type:'number',val:0},{k:'reason',label:'Reason'},{k:'acc',label:'Other side of the entry (e.g. Bank for a deposit)',type:'select',opts:accs,val:'6000'}],o=>{
  if(!(o.amt>0))throw new Error('Enter an amount');if(!o.reason.trim())throw new Error('Enter a reason');
  const st=sessStats(s);if(o.dir==='out'&&o.amt>st.expected+0.001&&!confirm('This is more than the cash expected in the drawer ('+money(st.expected)+'). Continue?'))return false;
  const a=o.dir==='in'?o.amt:-o.amt;S.cashmoves.push({id:nid('CM'),sessId:s.id,branchId:cur(),t:now(),date:today(),amt:r2(a),reason:o.reason.trim(),acc:o.acc,by:U.id,byName:U.name,u:now()});
  je(s.no,'Cash '+(o.dir==='in'?'in: ':'out: ')+o.reason.trim(),o.dir==='in'?[{acc:'1000',dr:o.amt},{acc:o.acc,cr:o.amt}]:[{acc:o.acc,dr:o.amt},{acc:'1000',cr:o.amt}]);log('pos cash '+o.dir,s.no+' '+o.amt+' '+o.reason)},'Record')}
function closeSessForm(){if(!need('pos.session'))return;const s=curSess();if(!s)return;const st=sessStats(s);
 window._cd=()=>{const raw=$('#cs_c').value;if(raw===''){$('#cs_v').textContent='';return}const v=r2(+raw-st.expected);$('#cs_v').textContent=(v>0?'+':'')+money(v)+(v>0?' over':v<0?' short':' · exact')};
 window._okClose=()=>{const raw=$('#cs_c').value;if(raw==='')return alert('Enter the cash you counted.');const c=r2(+raw);if(!(c>=0))return alert('Invalid amount.');
  const v=r2(c-st.expected),note=$('#cs_n').value.trim();if(v!==0&&!note)return alert('Explain the difference in the note.');
  if(v>0)je(s.no,'Cash over (session close)',[{acc:'1000',dr:v},{acc:'5300',cr:v}]);if(v<0)je(s.no,'Cash short (session close)',[{acc:'5300',dr:-v},{acc:'1000',cr:-v}]);
  Object.assign(s,{status:'closed',closeT:now(),closeDate:today(),counted:c,expected:st.expected,variance:v,closeNote:note,closeBy:U.id,closeByName:U.name});touch(s);
  log('pos session closed',s.no+' counted '+c+' difference '+v);save();closeM();render();sessReport(s.id)};
 const held=S.holds.filter(h=>h.branchId===cur()&&h.status==='held').length;
 modal(`<h3>Close session ${s.no}</h3><table><tr><td>Opening float</td><td class="ra">${money(s.openFloat)}</td></tr><tr><td>Cash sales (${st.sales.length} receipts, all methods ${money(st.total)})</td><td class="ra">+${money(st.by.cash)}</td></tr><tr><td>Cash refunds</td><td class="ra">−${money(st.cashRef)}</td></tr><tr><td>Cash in</td><td class="ra">+${money(st.cin)}</td></tr><tr><td>Cash out</td><td class="ra">−${money(st.cout)}</td></tr><tr><td><b>Expected in drawer</b></td><td class="ra"><b>${money(st.expected)}</b></td></tr></table>
 <div class="fg" style="margin-top:8px"><label>Cash counted<input id="cs_c" type="number" step="any" oninput="_cd()"></label><label>Note (required if there is a difference)<input id="cs_n"></label></div><p>Difference: <b id="cs_v"></b></p>${held?`<p class="mu">${held} held order(s) will stay held for the next session.</p>`:''}<div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_okClose()">Close session</button></div>`)}
function sessReport(id){const s=S.sessions.find(x=>x.id===id),st=sessStats(s);
 const R=(a,b,bold)=>`<tr><td>${bold?'<b>'+a+'</b>':a}</td><td class="ra">${bold?'<b>'+b+'</b>':b}</td></tr>`;
 modal(`<div id="zr"><h3>${esc(S.settings.company)} · Session ${s.no}</h3><p class="mu">${esc(br(s.branchId).name)} · opened ${new Date(s.openT).toLocaleString()} by ${esc(s.openByName||'')}${s.closeT?' · closed '+new Date(s.closeT).toLocaleString()+' by '+esc(s.closeByName||''):' · still open'}</p>
 <table>${R('Receipts',st.sales.length)}${R('Gross sales',money(st.gross))}${R('Discounts','−'+money(st.disc))}${R('Tax',money(st.tax))}${R('Total takings',money(st.total),1)}</table>
 <h4>By payment method</h4><table>${R('Cash',money(st.by.cash))}${R('Card',money(st.by.card))}${R('Bank transfer',money(st.by.transfer))}</table>
 <h4>Cash drawer</h4><table>${R('Opening float',money(s.openFloat))}${R('Cash sales','+'+money(st.by.cash))}${R('Cash refunds','−'+money(st.cashRef))}${R('Cash in','+'+money(st.cin))}${R('Cash out','−'+money(st.cout))}${R('Expected',money(s.closeT?s.expected:st.expected),1)}${s.closeT?R('Counted',money(s.counted))+R('Difference',(s.variance>0?'+':'')+money(s.variance)+(s.variance>0?' over':s.variance<0?' short':''),1):''}</table>
 ${st.otherRef?`<p class="mu">Refunds paid to bank/card: ${money(st.otherRef)}</p>`:''}${s.closeNote?`<p>Note: ${esc(s.closeNote)}</p>`:''}</div><div class="ac"><button class="b2" onclick="closeM()">Close</button><button onclick="printDoc($('#zr').innerHTML)">Print</button></div>`,true)}
function sessPanel(){if(!can('pos.session'))return'';const ss=S.sessions.filter(inS).sort((a,b)=>b.openT-a.openT).slice(0,8);if(!ss.length)return'';
 return `<div class="pn"><h3>POS sessions</h3><div class="tw"><table><tr><th>Session</th><th>Opened</th><th>Closed</th><th>Cashier</th><th>Takings</th><th>Difference</th><th></th></tr>${ss.map(s=>`<tr><td>${s.no}</td><td>${new Date(s.openT).toLocaleString()}</td><td>${s.closeT?new Date(s.closeT).toLocaleString():'<span class="tag partial">open</span>'}</td><td>${esc(s.openByName||'')}</td><td>${money(sessStats(s).total)}</td><td class="${s.variance<0?'low':''}">${s.closeT?(s.variance>0?'+':'')+money(s.variance):''}</td><td class="ra"><button class="b2 sm" onclick="sessReport('${s.id}')">Report</button></td></tr>`).join('')}</table></div></div>`}

/* held orders */
function holdCart(){if(!need('pos.sell')||!cart.length)return;
 openForm('Hold this order',[{k:'note',label:'Name or note (optional, e.g. "man in red shirt")'}],o=>{
  S.holds.push({id:nid('H'),no:nextNo('HOLD'),branchId:cur(),t:now(),cust,disc,lines:cart.map(l=>({p:l.p,q:l.q,d:l.d||0,n:l.n||0})),note:o.note.trim(),by:U.id,byName:U.name,status:'held',u:now()});
  log('pos order held',o.note||'');cart=[];disc=0;redeem=0;cust='';apprU=null},'Hold')}
function resumeHold(id){if(!need('pos.sell'))return;const h=S.holds.find(x=>x.id===id);if(!h||h.status!=='held')return;
 if(cart.length&&!confirm('Replace the items currently in the cart?'))return;
 cart=h.lines.map(l=>({p:l.p,q:l.q,d:l.d||0,n:l.n||0})).filter(l=>S.products.some(p=>p.id===l.p));disc=can('pos.disc')?(h.disc||0):0;cust=h.cust||'';redeem=0;apprU=null;h.status='resumed';touch(h);save();render()}
function dropHold(id){if(!need('pos.sell'))return;const h=S.holds.find(x=>x.id===id);if(!h||!confirm('Discard this held order?'))return;h.status='void';touch(h);log('pos hold discarded',h.no);save();render()}
function heldPanel(){const hs=S.holds.filter(h=>h.branchId===cur()&&h.status==='held').sort((a,b)=>a.t-b.t);if(!hs.length)return'';
 return `<div class="pn" style="margin-top:14px"><h3>Held orders (${hs.length})</h3><div class="tw"><table>${hs.map(h=>`<tr><td>${new Date(h.t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</td><td>${esc(h.note||h.no)}</td><td>${h.lines.reduce((a,l)=>a+l.q,0)} items${h.cust&&h.cust!=='P_walkin'?' · '+esc(pn(h.cust)):''}</td><td class="mu">${esc(h.byName||'')}</td><td class="ra"><button class="sm" onclick="resumeHold('${h.id}')">Resume</button> <button class="b2 sm" onclick="dropHold('${h.id}')">Discard</button></td></tr>`).join('')}</table></div></div>`}

/* POS page */
function posPage(){const ss=curSess();
 if(S.settings.posSess&&!ss){const last=S.sessions.filter(x=>x.branchId===cur()&&x.status==='closed').sort((a,b)=>b.closeT-a.closeT)[0];
  return `<h2>Point of Sale</h2><div class="pn"><h3>No open session</h3><p class="mu">Count the cash in the drawer, then open a session to start selling.</p>${can('pos.session')?`<div class="fg"><label>Cash in drawer now<input id="ses_f" type="number" step="any" value="${last?last.counted:0}"></label><label>Note (optional)<input id="ses_n"></label></div>${last?`<p class="mu">Last session ${last.no} closed with ${money(last.counted)} counted.</p>`:''}<div class="ac"><button onclick="openSess()">Open session</button></div>`:'<p>Ask a cashier or manager with session rights to open one.</p>'}</div>${heldPanel()}${sessPanel()}`}
 const shop=locOf('shop'),idx=stockIdx(cur()),c=calc(),custs=S.partners.filter(p=>p.type!=='vendor'),isC=cust&&cust!=='P_walkin'&&S.settings.loyOn,bal=isC?ptBal(cust):0,canD=can('pos.disc');
 const bar=ss?`<div class="pn" style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;justify-content:space-between"><span><b>${ss.no}</b> · opened ${new Date(ss.openT).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})} by ${esc(ss.openByName||'')}</span><span>${B('pos.session',`<button class="b2 sm" onclick="cashMoveForm()">Cash in / out</button> <button class="b2 sm" onclick="sessReport('${ss.id}')">Report</button> <button class="sm" onclick="closeSessForm()">Close session</button>`)}</span></div>`:'';
 const items=firstN(S.products,p=>!pHidden(p)&&match(p.sku+p.name+(p.barcode||'')),60).map(p=>`<div class="tile" onclick="chooseCart('${p.id}')">${avatar(p.name)}<b>${esc(p.name)}</b><span class="pr">${money(p.price)}</span><small>${shop?+(idx[shop.id+'|'+p.id]||0).toFixed(2):0} on shelf</small></div>`).join('');
 const recent=S.sales.filter(s=>s.branchId===cur()).sort((a,b)=>b.t-a.t).slice(0,8).map(s=>`<tr><td>${s.no}</td><td>${new Date(s.t).toLocaleTimeString([],{hour:'2-digit',minute:'2-digit'})}</td><td>${money(s.total)}</td><td class="ra"><button class="b2 sm" onclick="receipt('${s.id}')">Reprint</button> ${B('return.make',`<button class="b2 sm" onclick="retForm('sale','${s.id}')">Return</button>`)}</td></tr>`).join('');
 return `<h2>Point of Sale</h2>${bar}<div class="pos"><div><div class="tb"><input id="q" placeholder="Search or scan barcode, press Enter" value="${esc(q)}" oninput="setQ(this.value)" onkeydown="if(event.key==='Enter')scanQ(this.value)"></div><div class="grid">${items||'<span class="mu">No products found.</span>'}</div>
 ${heldPanel()}<div class="pn" style="margin-top:14px"><h3>Recent sales</h3><div class="tw"><table>${recent||'<tr><td class="mu">None yet</td></tr>'}</table></div></div></div>
 <div class="pn"><h3>Cart (${r3(cart.reduce((s,l)=>s+l.q,0))} items)</h3><label>Customer<select onchange="setCust(this.value)"><option value="">Walk-in</option>${custs.filter(p=>p.id!=='P_walkin').map(p=>`<option value="${p.id}" ${cust===p.id?'selected':''}>${esc(p.name)}${p.phone?' · '+esc(p.phone):''}</option>`).join('')}</select></label>
 ${isC?`<div class="pts">Points: <b>${bal}</b> · this sale earns <b>${c.earn}</b>${bal>=S.settings.loyMin?`<br><label>Redeem points (min ${S.settings.loyMin}, 1 pt = ${money(S.settings.loyVal)})<input type="number" min="0" max="${bal}" value="${redeem||''}" onchange="redeem=Math.max(0,Math.floor(+this.value||0));render()"></label>`:`<br><span class="mu">Needs ${S.settings.loyMin} points to redeem</span>`}</div>`:''}
 <table>${cart.map((l,i)=>`<tr><td>${lineName(l)}</td><td class="ra"><button class="b2 sm" onclick="qty(${i},-1)">−</button> <input class="dn" type="number" step="any" min="0" aria-label="Quantity" value="${l.q}" onchange="setQty(${i},this.value)"> <button class="b2 sm" onclick="qty(${i},1)">+</button></td><td class="ra"><input class="dn" type="number" min="0" max="100" placeholder="%" value="${l.d||''}" ${canD?'':'disabled'} onchange="cart[${i}].d=Math.min(100,Math.max(0,+this.value||0));render()"></td><td class="ra">${money(calc().lines[i].a)}</td></tr>`).join('')||'<tr><td class="mu">Empty</td></tr>'}</table>
 <label style="margin-top:8px">Order discount %<input type="number" min="0" max="100" value="${disc||''}" ${canD?'':'disabled'} onchange="disc=Math.min(100,Math.max(0,+this.value||0));render()"></label>
 <table class="tot"><tr><td>Gross</td><td class="ra">${money(c.gross)}</td></tr>${c.disc?`<tr><td>Discounts${c.rv?' (incl. points)':''}</td><td class="ra">−${money(c.disc)}</td></tr>`:''}<tr><td>Tax</td><td class="ra">${money(c.tax)}</td></tr><tr><td>Total</td><td class="ra">${money(c.total)}</td></tr></table>
 <div class="ac" style="justify-content:space-between"><span><button class="b2" onclick="clearCart()">Clear</button> <button class="b2" onclick="holdCart()" ${cart.length?'':'disabled'}>Hold</button></span><button onclick="payPOS()">Pay ${money(c.total)}</button></div></div></div>${sessPanel()}`}

/* split payments */
function payPOS(){if(!need('pos.sell')||!cart.length)return;const c=calc();
 if(S.settings.posSess&&!curSess())return alert('Open a POS session first.');
 const go0=()=>{pays=[];payModal()};ovInfo=null;
 const go=()=>{const ov=oversellIssues(),hard=ov.filter(x=>x.off||(S.settings.oversell||'warn')==='block');if(!hard.length)return go0();
  const msg=hard.map(x=>prod(x.p).name+': selling '+x.need+', '+(x.off?'this device may still sell':'available')+' '+x.have+(x.off?' (offline share)':'')).join('\n');
  const ok=u=>{ovInfo={by:u.name,items:hard.map(x=>({p:x.p,need:x.need,have:x.have,why:x.off?'offline share':'out of stock'}))};log('oversell approved',msg.replace(/\n/g,'; ')+' by '+u.name);go0()};
  if(can('pos.oversell')){if(confirm(msg+'\n\nSell anyway?'))ok(U)}else{alert(msg+'\n\nA supervisor must approve selling more than is available.');approve('pos.oversell',ok)}};
 apprU=null;if(c.maxD>S.settings.maxDisc&&!can('pos.disc.high'))approve('pos.disc.high',u=>{apprU=u;go()});else go()}
function payModal(){const c=calc(),paid=r2(pays.reduce((a,x)=>a+x.amt,0)),rem=r2(c.total-paid);
 window._addPay=()=>{const m=$('#pm').value,a=+$('#pt').value;if(!(a>0))return alert('Enter an amount.');if(rem<=0.001)return alert('The sale is already fully paid.');
  if(m!=='cash'&&a>rem+0.001)return alert('A card, transfer or gift card payment cannot be more than the amount due ('+money(rem)+').');
  if(m==='gift'){const code=String($('#pg').value||'').trim().toUpperCase(),w=giftWhy(code);if(w)return alert(w);const v=vFind(code,'gift'),used=pays.filter(x=>x.m==='gift'&&x.code===code).reduce((t,x)=>t+x.amt,0);if(r2(a+used)>gBal(v)+0.001)return alert('This card has only '+money(r2(gBal(v)-used))+' left.');pays.push({m,amt:r2(a),code});return payModal()}
  pays.push({m,amt:r2(a)});payModal()};
 modal(`<h3>Payment · ${money(c.total)}</h3>${coupon&&c.cp>0?`<p class="ok">Coupon <b>${esc(coupon)}</b>: −${money(c.cp)} <button class="b2 sm" onclick="couponOff()">Remove</button></p>`:`<div class="tb"><input id="cp_c" placeholder="Coupon code" style="max-width:160px"><button class="b2 sm" onclick="couponApply()">Apply coupon</button></div>`}${pays.length?`<table>${pays.map((x,i)=>`<tr><td>${MLAB[x.m]}${x.code?' '+esc(x.code):''}</td><td class="ra">${money(x.amt)}</td><td class="ra"><button class="b2 sm" onclick="pays.splice(${i},1);payModal()">✕</button></td></tr>`).join('')}</table>`:''}
 <div class="fg"><label>Method<select id="pm" onchange="$('#pgw').style.display=this.value==='gift'?'':'none'"><option value="cash">Cash</option><option value="card">Card</option><option value="transfer">Bank transfer</option><option value="gift">Gift card</option>${cust&&cust!=='P_walkin'?'<option value="credit">On account (pay later)</option>':''}</select></label><label>Amount<input id="pt" type="number" step="any" value="${rem>0?rem:''}" oninput="$('#chg').textContent=money(Math.max(0,${paid}+(+this.value||0)-${c.total}))"></label></div>
 <div id="pgw" class="tb" style="display:none"><input id="pg" placeholder="Gift card code"></div><p class="mu">Paying with more than one method? Enter the first amount, press Add payment, then the next. For a single payment just press Complete sale.</p>
 <p>${rem>0.001?'Still to pay: <b>'+money(rem)+'</b> · ':''}Change: <b id="chg">${money(Math.max(0,-rem))}</b></p>
 <div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button class="b2" onclick="_addPay()" ${rem>0.001?'':'disabled'}>Add payment</button><button onclick="finishPOS()">Complete sale</button></div>`)}
function finishPOS(){if(!need('pos.sell'))return;const c=calc(),shop=locOf('shop');
 if(S.settings.posSess&&!curSess())return alert('Open a POS session first.');
 if(!shop)return alert('Add a SHOP FLOOR location in Settings.');
 const sum=()=>r2(pays.reduce((a,x)=>a+x.amt,0)),pm=$('#pm'),pend=pm?+$('#pt').value:0;
 if(r2(c.total-sum())>0.001&&pend>0){if(pm.value==='gift')return alert('Press Add payment to use a gift card.');if(pm.value!=='cash'&&pend>r2(c.total-sum())+0.001)return alert('A card or transfer payment cannot be more than the amount due.');pays.push({m:pm.value,amt:r2(pend)})}
 const rem=r2(c.total-sum());if(rem>0.001)return alert('Still '+money(rem)+' to pay. Add a payment first.');
 const given=sum(),change=r2(Math.max(0,given-c.total)),cashGiven=r2(pays.filter(x=>x.m==='cash').reduce((a,x)=>a+x.amt,0));
 if(change>cashGiven+0.001)return alert('Change can only be given back from cash.');
 let ch=change;const by={};
 for(let i=pays.length-1;i>=0;i--){let a=pays[i].amt;if(pays[i].m==='cash'&&ch>0){const t=Math.min(a,ch);a=r2(a-t);ch=r2(ch-t)}if(a>0)by[pays[i].m]=r2((by[pays[i].m]||0)+a)}
 const pl=Object.keys(by).map(m=>({m,amt:by[m]})),method=pl.length>1?'split':(pl[0]?pl[0].m:'cash'),cashAmt=by.cash||0,bankAmt=r2((by.card||0)+(by.transfer||0)),creditAmt=by.credit||0,giftAmt=by.gift||0;
 if(creditAmt>0){if(!cust||cust==='P_walkin')return alert('Choose a customer before selling on account.');const cp=getById('partners',cust);if(cp&&cp.limit>0){const owed=S.invoices.filter(i=>i.custId===cust).reduce((a,i)=>a+Math.max(0,invDue(i)),0);if(r2(owed+creditAmt)>cp.limit+0.001)return alert(cp.name+' would owe '+money(owed+creditAmt)+', above the credit limit of '+money(cp.limit)+'.')}}
 const giftUse=[];for(const x of pays.filter(x=>x.m==='gift')){const e=giftUse.find(g=>g.code===x.code);if(e)e.amt=r2(e.amt+x.amt);else giftUse.push({code:x.code,amt:x.amt})}
 for(const g of giftUse){const w=giftWhy(g.code);if(w)return alert(g.code+': '+w);const v=vFind(g.code,'gift');if(g.amt>gBal(v)+0.001)return alert(g.code+' has only '+money(gBal(v))+' left.')}
 if(c.cp>0&&couponWhy(coupon,r2(c.net+c.cp)))return alert(couponWhy(coupon,r2(c.net+c.cp)));
 const idx=stockIdx(cur()),need_={};cart.forEach(l=>need_[l.p]=(need_[l.p]||0)+cartUnits(l));
 const short=Object.keys(need_).filter(id=>(idx[shop.id+'|'+id]||0)<need_[id]).map(p=>({p}));
 if(short.length&&!confirm('Not enough shop-floor stock for: '+short.map(l=>prod(l.p).name).join(', ')+'. Continue anyway?'))return;
 const isC=cust&&cust!=='P_walkin'&&S.settings.loyOn;
 const av=availList(cur(),'shop'),lotsBy=c.lines.map(l=>posAlloc(av,l.p,l.q)),nolot=c.lines.filter((l,i)=>tracked(l.p)&&lotsBy[i].some(x=>!x.lot));
 if(nolot.length&&!confirm('No valid (unexpired) lot on the shop floor for: '+nolot.map(l=>prod(l.p).name).join(', ')+'. Sell anyway?'))return;
 const ss=curSess();
 const s={id:nid('S'),no:nextNo('POS'),branchId:cur(),sessId:ss?ss.id:'',date:today(),t:now(),custId:isC||cust?cust:'',lines:c.lines.map((l,i)=>({p:l.p,q:l.q,pk:l.pk,price:l.price,d:l.d,g:l.g,net:l.net,tax:l.tax,tr:l.tr,rv:l.rv,cp:l.cp||0,cost:l.cost,lots:lotsBy[i]})),orderDisc:disc,gross:c.gross,disc:c.disc,net:c.net,tax:c.tax,total:c.total,method,pays:pl,tendered:given,change,redeemPts:c.pts,earned:c.earn,coupon:c.cp>0?coupon:'',couponAmt:c.cp||0,gifts:giftUse,by:U.id,byName:U.name,apprBy:apprU?apprU.name:'',...(ovInfo?{ov:ovInfo}:{})};
 let cogs=0;c.lines.forEach((l,i)=>{cogs+=l.q*l.cost;lotsBy[i].forEach(x=>mv(l.p,shop.id,-x.q,'sale',s.no,l.cost,x.lot))});S.sales.push(s);
 je(s.no,'POS sale',[{acc:'1000',dr:cashAmt},{acc:'1010',dr:bankAmt},{acc:'1100',dr:creditAmt},{acc:'2300',dr:giftAmt},{acc:'4010',dr:c.disc},{acc:'4000',cr:c.gross},{acc:'2200',cr:c.tax},{acc:'5000',dr:r2(cogs)},{acc:'1200',cr:r2(cogs)}]);
 if(creditAmt>0){const iv={id:nid('IN'),no:nextNo('INV'),branchId:cur(),doId:'',custId:cust,date:today(),t:now(),net:creditAmt,tax:0,total:creditAmt,saleId:s.id,saleNo:s.no,pos:true,u:now()};S.invoices.push(iv);s.invId=iv.id}
 if(isC){if(c.pts)S.points.push({id:nid('LP'),t:now(),branchId:cur(),cust:cust,pts:-c.pts,type:'redeem',ref:s.no});if(c.earn)S.points.push({id:nid('LP'),t:now(),branchId:cur(),cust:cust,pts:c.earn,type:'earn',ref:s.no})}
 if(apprU)log('discount approved',s.no+' max '+c.maxD+'% by '+apprU.name);
 if(window.restDone)restDone(s);fire('sale.completed',s);pays=[];cart=[];coupon='';disc=0;redeem=0;cust='';apprU=null;ovInfo=null;save();closeM();render();receipt(s.id)}

/* ============ pricing: cost + markup for pieces and any number of pack sizes ============ */
let invTab='stock',prF='',prT='';
const packsOf=p=>(p.packs||[]).slice().sort((a,b)=>a.n-b.n);
const mkPrice=(cost,n,mk)=>r2(cost*n*(1+mk/100));
const mkOf=(cost,n,price)=>cost>0?r2((price/(cost*n)-1)*100):'';
/* latest purchase unit cost (after discount, excl. VAT), unless a newer cost was entered on the pricing screen. Never changes stock valuation. */
function lastReceipt(id){let m=null;for(const x of S.moves)if(x.p===id&&x.type==='receipt'&&(!m||x.t>m.t))m=x;return m}
function priceCost(p){const m=lastReceipt(p.id);if(p.pcost>0&&(!m||(p.pcostT||0)>=m.t))return p.pcost;return m?m.cost:(p.cost||0)}
function suggest(p){const c=priceCost(p),has=p.mk!==undefined&&p.mk!=='';
 const piece=has&&c>0?mkPrice(c,1,p.mk):p.price,packs=packsOf(p).map(k=>({n:k.n,mk:k.mk,old:k.price,price:c>0&&k.mk!==''&&k.mk!==undefined?mkPrice(c,k.n,k.mk):k.price}));
 return{c,piece,packs,changed:piece!==p.price||packs.some(k=>k.price!==k.old)}}
function purchasedIds(){const s=new Set();for(const x of S.moves)if(x.type==='receipt'&&inS(x)&&inR(x.date,prF,prT))s.add(x.p);return s}
function pricingRows(){const ids=(prF||prT)?purchasedIds():null;return S.products.filter(p=>!p.del&&(!ids||ids.has(p.id))&&match(p.sku+p.name+(p.barcode||'')))}
function pricingPage(){const L=pricingRows();
 const rows=L.map(p=>{const s=suggest(p),mk=p.mk??mkOf(s.c,1,p.price);
  const packs=s.packs.map(k=>`Pack of ${k.n}: ${k.mk}% → <b>${money(k.old)}</b>${k.price!==k.old?` <span class="low">new ${money(k.price)}</span>`:''}`).join('<br>')||'<span class="mu">none</span>';
  return `<tr><td><input type="checkbox" class="prk" style="width:auto" data-id="${p.id}" ${s.changed?'checked':'disabled'}></td><td>${esc(p.sku)}</td><td>${esc(p.barcode||'')}</td><td>${esc(p.name)}</td><td>${money(s.c)}</td><td>${mk===''?'':mk+'%'}</td><td><b>${money(p.price)}</b>${s.piece!==p.price?`<br><span class="low">new ${money(s.piece)}</span>`:''}</td><td style="white-space:nowrap">${packs}</td><td class="ra"><button class="b2 sm" onclick="priceForm('${p.id}')">Set prices</button></td></tr>`}).join('');
 return `<div class="tb">${search('Search reference, barcode, name')}<label style="width:auto">Purchased from<input type="date" value="${prF}" onchange="prF=this.value;render()"></label><label style="width:auto">to<input type="date" value="${prT}" onchange="prT=this.value;render()"></label><button class="b2" onclick="prF=prT='';render()">All products</button></div>
 <div class="tb"><button class="b2" onclick="priceExport()">Download CSV</button><button class="b2" onclick="priceImportPick()">Import CSV</button><button onclick="priceApply()">Apply new prices to ticked</button></div>
 <p class="mu">Selling price = latest purchase cost × units × (1 + markup %). Prices exclude VAT. After a purchase changes the cost, the new price shows in red until you apply it.</p>
 <div class="tw pn"><table><tr><th></th><th>Internal ref.</th><th>Barcode</th><th>Product</th><th>Cost</th><th>Piece markup</th><th>Piece price</th><th>Packs</th><th></th></tr>${rows||'<tr><td colspan="9" class="mu">No products for this filter.</td></tr>'}</table></div>`}
function priceApply(){if(!need('prod.edit'))return;const ids=$$('.prk:checked').map(i=>i.dataset.id);if(!ids.length)return alert('Tick at least one product with a new price.');
 if(!confirm('Apply new prices to '+ids.length+' product(s)?'))return;
 ids.forEach(id=>{const p=getById('products',id),s=suggest(p);log('price change',p.sku+' piece '+p.price+' → '+s.piece+s.packs.map(k=>', pack '+k.n+' '+k.old+' → '+k.price).join(''));p.price=s.piece;{const oldK=p.packs||[];p.packs=s.packs.map(k=>{const o=oldK.find(x=>x.n===k.n)||{};return Object.assign({},o,{n:k.n,mk:k.mk,price:k.price})})}touch(p)});save();render()}
function priceForm(id){if(!need('prod.edit'))return;const p=getById('products',id),c=priceCost(p);
 const row=k=>`<tr><td><input class="pnm_" placeholder="e.g. Carton" value="${k?esc(k.name||''):''}" style="width:90px"></td><td><input class="pn_" type="number" min="2" step="1" value="${k?k.n:''}" oninput="prCalc(this,'mk')"></td><td><input class="pm_" type="number" step="any" value="${k?k.mk:''}" oninput="prCalc(this,'mk')"></td><td><input class="pp_" type="number" step="any" value="${k?k.price:''}" oninput="prCalc(this,'price')"></td><td><input class="pbc_" placeholder="pack barcode" value="${k?esc(k.barcode||''):''}" style="width:130px"></td><td><button class="b2 sm" onclick="this.closest('tr').remove()">✕</button></td></tr>`;
 window.prCalc=(el,from)=>{const t=el.closest('tr'),c=+$('#pc_').value,n=t.dataset.piece?1:+t.querySelector('.pn_').value,m=t.querySelector('.pm_'),v=t.querySelector('.pp_');if(!(c>0&&n>0))return;
  if(from==='mk'){if(m.value!=='')v.value=mkPrice(c,n,+m.value)}else if(v.value!=='')m.value=mkOf(c,n,+v.value)};
 window.prCost=()=>$$('#pf tr').forEach(t=>{const m=t.querySelector('.pm_');if(m)prCalc(m,'mk')});
 window._addPk=()=>$('#pf').insertAdjacentHTML('beforeend',row());
 window._okPr=()=>{const cost=+$('#pc_').value,first=$('#pf tr[data-piece]'),price=r2(+first.querySelector('.pp_').value),mk=first.querySelector('.pm_').value;
  const packs=$$('#pf tr').filter(t=>!t.dataset.piece&&t.querySelector('.pn_')&&t.querySelector('.pn_').value!=='').map(t=>({n:+t.querySelector('.pn_').value,mk:t.querySelector('.pm_').value===''?'':+t.querySelector('.pm_').value,price:r2(+t.querySelector('.pp_').value),name:t.querySelector('.pnm_').value.trim(),barcode:t.querySelector('.pbc_').value.trim()}));
  const err=checkPrices(cost,price,packs);if(err)return alert(err);
  const bcs=[p.barcode].concat((p.barcodes||[]).map(b=>b.code),packs.map(k=>k.barcode)).filter(Boolean),bc=bcCheckProduct(p.id,bcs);if(bc.err)return alert(bc.err);
  if(bc.warn.length&&!confirm('The check digit looks wrong for: '+bc.warn.join(', ')+'. Save anyway?'))return;scanBust();
  setPrices(p,cost,mk===''?'':+mk,price,packs);closeM();save();render()};
 modal(`<h3>Prices · ${esc(p.name)}</h3><div class="fg"><label>Cost per piece<input id="pc_" type="number" step="any" value="${c}" oninput="prCost()"></label></div><div class="tw"><table id="pf"><tr><th>Pack name</th><th>Units in pack</th><th>Markup %</th><th>Selling price</th><th>Pack barcode</th><th></th></tr><tr data-piece="1"><td></td><td>1 (piece)</td><td><input class="pm_" type="number" step="any" value="${p.mk??mkOf(c,1,p.price)}" oninput="prCalc(this,'mk')"></td><td><input class="pp_" type="number" step="any" value="${p.price}" oninput="prCalc(this,'price')"></td><td></td><td></td></tr>${packsOf(p).map(row).join('')}</table></div><button class="b2 sm" onclick="_addPk()">+ Pack size</button><div class="ac"><button class="b2" onclick="closeM()">Cancel</button><button onclick="_okPr()">Save prices</button></div>`,true)}
function checkPrices(cost,price,packs){if(!(cost>=0))return 'Cost must be 0 or more';if(!(price>0))return 'Piece price must be above 0';
 const seen=new Set();for(const k of packs){if(!(Number.isInteger(k.n)&&k.n>=2))return 'Pack size must be a whole number, 2 or more';if(seen.has(k.n))return 'Pack of '+k.n+' is listed twice';seen.add(k.n);if(!(k.price>0))return 'Pack of '+k.n+' needs a price or markup'}return ''}
function setPrices(p,cost,mk,price,packs){log('price change',p.sku+' piece '+p.price+' → '+price+(packs.length?' · packs '+packs.map(k=>k.n+'='+k.price).join(', '):''));
 if(cost!==priceCost(p)){p.pcost=cost;p.pcostT=now()}p.mk=mk;p.price=price;p.packs=packs;touch(p)}
/* ---------- CSV download / import ---------- */
const xtext=v=>/^\d+$/.test(String(v))?'="'+v+'"':/^[=+\-@]/.test(String(v))?"'"+v:v;
const untext=v=>String(v??'').trim().replace(/^="(.*)"$/,'$1').replace(/^'(?=[=+\-@])/,'');
function priceSheet(){const L=pricingRows(),np=Math.max(0,...L.map(p=>packsOf(p).length))+2;
 const head=['Internal reference','Barcode','Product name','Cost','Piece markup %','Piece price'];
 for(let i=1;i<=np;i++)head.push('Pack '+i+' units','Pack '+i+' markup %','Pack '+i+' price');
 return [head].concat(L.map(p=>{const c=priceCost(p),k=packsOf(p),r=[xtext(p.sku),xtext(p.barcode||''),xtext(p.name),c,p.mk??mkOf(c,1,p.price),p.price];
  for(let i=0;i<np;i++)r.push(k[i]?k[i].n:'',k[i]?k[i].mk:'',k[i]?k[i].price:'');return r}))}
function priceExport(){if(!need('prod.edit'))return;const r=priceSheet();if(r.length<2)return alert('No products were purchased in this date range.');dlCsv('prices'+(prF?'-from-'+prF:'')+(prT?'-to-'+prT:'')+'.csv',r)}
/* Rule per price: a changed markup (or cost) recalculates the price; a changed price recalculates the markup; both changed and disagreeing is an error. */
function planImport(text){const rows=parseCsv(text.replace(/^﻿/,'')),out=[],errs=[],seen=new Set();if(rows.length<2)throw new Error('The file has no rows');
 const h=rows[0].map(x=>x.trim().toLowerCase()),col=n=>h.indexOf(n.toLowerCase());
 for(const n of ['Internal reference','Cost','Piece markup %','Piece price'])if(col(n)<0)throw new Error('Missing column: '+n);
 const groups=h.map(x=>(x.match(/^pack (\d+) units$/)||[])[1]).filter(Boolean);
 for(const i of groups)for(const n of ['pack '+i+' markup %','pack '+i+' price'])if(col(n)<0)throw new Error('Missing column: '+n);
 rows.slice(1).forEach((r,ix)=>{const line=ix+2,ref=untext(r[col('Internal reference')]);if(!ref)return;
  try{const p=S.products.find(x=>x.sku===ref);if(!p)throw new Error('unknown internal reference '+ref);if(seen.has(ref))throw new Error(ref+' appears twice');seen.add(ref);
   const num=n=>{const v=String(r[col(n)]??'').replace(/[,%₦\s]/g,'');if(v==='')return '';if(!isFinite(+v))throw new Error('"'+r[col(n)]+'" is not a number');return +v};
   const oc=priceCost(p),cost=num('Cost')===''?oc:num('Cost'),moved=cost!==oc;
   const solve=(n,mk,price,om,op,label)=>{const mkCh=mk!==''&&(om===''||Math.abs(mk-om)>0.005),prCh=price!==''&&(op===''||Math.abs(price-op)>0.005);
    if(mkCh&&prCh&&cost>0&&Math.abs(mkPrice(cost,n,mk)-price)>0.011)throw new Error(label+': markup and price disagree. Clear one of them.');
    if(prCh)return{mk:cost>0?mkOf(cost,n,price):mk,price:r2(price)};
    if(mk!==''&&cost>0&&(mkCh||moved||price===''))return{mk,price:mkPrice(cost,n,mk)};
    return{mk,price:price===''?op:price}};
   const piece=solve(1,num('Piece markup %'),num('Piece price'),p.mk??mkOf(oc,1,p.price),p.price,'Piece');
   let packs=packsOf(p);
   if(groups.length){packs=[];for(const i of groups){const n=num('pack '+i+' units');if(n===''){if(num('pack '+i+' price')!==''||num('pack '+i+' markup %')!=='')throw new Error('Pack '+i+' has a price but no units');continue}
     const old=packsOf(p).find(k=>k.n===n),s=solve(n,num('pack '+i+' markup %'),num('pack '+i+' price'),old?old.mk:'',old?old.price:'','Pack of '+n);packs.push({n,mk:s.mk,price:s.price===''?0:s.price})}}
   const e=checkPrices(cost,piece.price,packs);if(e)throw new Error(e);
   const norm=a=>JSON.stringify(a.map(k=>[k.n,k.price]).sort((a,b)=>a[0]-b[0]));
   if(moved||piece.price!==p.price||norm(packs)!==norm(packsOf(p))||(piece.mk!==''&&p.mk!==undefined&&Math.abs(piece.mk-p.mk)>0.005))
    out.push({p,cost,mk:piece.mk,price:piece.price,packs,below:piece.price<cost||packs.some(k=>k.price<cost*k.n)})
  }catch(e){errs.push('Row '+line+': '+e.message)}});
 return{out,errs}}
function priceImportPick(){if(!need('prod.edit'))return;const i=document.createElement('input');i.type='file';i.accept='.csv';i.onchange=async()=>{try{priceImportPreview(await i.files[0].text())}catch(e){alert('Import failed: '+e.message)}};i.click()}
function priceImportPreview(text){const {out,errs}=planImport(text);
 window._okImp=()=>{if(!need('prod.edit'))return;out.forEach(x=>setPrices(x.p,x.cost,x.mk,x.price,x.packs));closeM();save();render();alert(out.length+' product(s) updated.')};
 modal(`<h3>Check before importing</h3>${errs.length?`<p class="low">${errs.length} row(s) will be skipped:<br>${errs.slice(0,30).map(esc).join('<br>')}</p>`:''}<div class="tw" style="max-height:50vh;overflow:auto"><table><tr><th>Product</th><th>Cost</th><th>Piece</th><th>Packs</th></tr>${out.map(x=>`<tr><td>${esc(x.p.name)}${x.below?' <span class="tag expired">below cost</span>':''}</td><td>${money(x.cost)}</td><td>${money(x.p.price)} → <b>${money(x.price)}</b></td><td>${x.packs.map(k=>'×'+k.n+': '+money(k.price)).join('<br>')}</td></tr>`).join('')||'<tr><td colspan="4" class="mu">No price changes in this file.</td></tr>'}</table></div><div class="ac"><button class="b2" onclick="closeM()">Cancel</button>${out.length?`<button onclick="_okImp()">Update ${out.length} product(s)</button>`:''}</div>`,true)}
/* ---------- POS: choose piece or pack ---------- */
function chooseCart(id){const p=getById('products',id);if(!packsOf(p).length)return addCart(id);
 const opt=(n,price,label)=>`<button class="b2" style="display:flex;justify-content:space-between;width:100%;margin-bottom:8px" onclick="pickPack('${p.id}',${n})"><span>${label}</span><span><b>${money(price)}</b> <small class="mu">${money(r2(price*(1+tx(p)/100)))} with VAT</small></span></button>`;
 modal(`<h3>${esc(p.name)}</h3>${opt(1,p.price,'Piece')}${packsOf(p).map(k=>opt(k.n,k.price,k.name?esc(k.name)+' ('+k.n+' '+esc(p.uom)+')':'Pack of '+k.n)).join('')}<div class="ac"><button class="b2" onclick="closeM()">Cancel</button></div>`)}
function pickPack(id,n){closeM();addCart(id,n>1?n:0);$('#q')?.focus()}
const lineName=l=>esc(prod(l.p).name)+((l.n||l.pk)?' <small class="mu">pack of '+(l.n||l.pk)+'</small>':'');
const cartUnits=l=>r3(l.q*(l.n||1));

/* ============ settings, users, sync, backup ============ */
function settingsPage(){const s=S.settings,A=can('settings.edit'),Um=can('users.manage');
 const yn=v=>[['y','Yes'],['n','No']].map(o=>`<option value="${o[0]}" ${(v?'y':'n')===o[0]?'selected':''}>${o[1]}</option>`).join('');
 return `<h2>Settings</h2>${CLOUD?accountPanel():''}${brandPanel()}${importPanel()}
 ${A?`<div class="pn"><h3>Business</h3><div class="fg"><label>Company<input id="s_co" value="${esc(s.company)}"></label><label>Currency symbol<input id="s_cur" value="${esc(s.currency)}"></label><label>Default tax %<input id="s_tax" type="number" step="any" value="${s.taxRate}"></label>
 <label>This device is branch<select id="s_br">${S.branches.map(b=>`<option value="${b.id}" ${b.id===cur()?'selected':''}>${esc(b.name)}</option>`).join('')}</select></label><label>Branch type (this branch)<select ${can('*')?'':'disabled'} onchange="branchKind('${cur()}',this.value)"><option value="shop" ${isWH()?'':'selected'}>Shop (shop floor only, no put-away)</option><option value="warehouse" ${isWH()?'selected':''}>Warehouse (zones, bins, put-away)</option></select></label>
 <label>Max discount cashiers may give (%)<input id="s_md" type="number" step="any" value="${s.maxDisc}"></label><label>Refunds above this need approval<input id="s_ra" type="number" step="any" value="${s.refundAbove}"></label>
 <label>Auto-lock after (minutes, 0 = never)<input id="s_lk" type="number" value="${s.lockMin}"></label><label>Loyalty points enabled<select id="s_lo">${yn(s.loyOn)}</select></label>
 <label>Points earned per spend unit<input id="s_lp" type="number" step="any" value="${s.loyPer}"></label><label>Spend unit (e.g. 100 = 1 point per 100)<input id="s_la" type="number" step="any" value="${s.loyAmt}"></label>
 <label>Value of 1 point (currency)<input id="s_lv" type="number" step="any" value="${s.loyVal}"></label><label>Minimum points to redeem<input id="s_lm" type="number" value="${s.loyMin}"></label><label>Max % of a sale payable by points<input id="s_lx" type="number" value="${s.loyMax}"></label><label>Purchase orders above this amount need approval (0 = off)<input id="s_pa" type="number" step="any" value="${s.poApprove||0}"></label><label>Bill price tolerance vs order (%)<input id="s_mt" type="number" step="any" value="${s.matchTol||0}"></label><label>POS needs an open session to sell<select id="s_ps">${yn(s.posSess!==false)}</select></label></div><div class="ac"><button onclick="saveSet()">Save</button></div></div>`:''}
 ${Um?`<div class="pn"><h3>Users &amp; roles</h3><div class="tb"><button onclick="userForm()">+ User</button></div><div class="tw"><table><tr><th>Name</th><th>Username</th><th>Department / role</th><th>Branch</th><th>Status</th><th></th></tr>${S.users.map(u=>`<tr><td>${esc(u.name)}</td><td>${esc(u.username)}</td><td>${ROLES[u.role]?ROLES[u.role].label:u.role}</td><td>${u.branchId==='ALL'?'All':esc((br(u.branchId)||{name:'?'}).name)}</td><td>${u.active===false?'<span class="tag">disabled</span>':'active'}</td><td class="ra"><button class="b2 sm" onclick="userForm('${u.id}')">Edit</button>${CLOUD&&u.id!==U.id?` <button class="b2 sm" onclick="resetPwForm('${u.id}')">Reset password</button>`:''}</td></tr>`).join('')}</table></div><details style="margin-top:10px"><summary><b>What each role can do</b></summary><div class="tw"><table><tr><th>Role</th><th>What it is for</th></tr>${Object.keys(ROLES).map(k=>`<tr><td>${esc(ROLES[k].label)}</td><td>${esc(ROLE_NOTE[k]||'')}</td></tr>`).join('')}</table></div><p class="mu">One role per user. A role that is not listed for a screen cannot open it, and the database refuses what the role may not change.</p></details>
 <p class="mu">Roles: Administrator (everything), Manager (everything except users/settings; approves discounts and refunds), Purchasing, Warehouse / Logistics, Sales / POS, Accounts.</p></div>`:''}
 ${A?`<div class="pn"><h3>Branches &amp; locations</h3><p class="mu">${S.branches.length} branch(es). This branch has ${S.locations.filter(l=>l.branchId===cur()).length} locations.</p><div class="tb"><button class="b2" onclick="branchForm()">+ Branch</button><button class="b2" onclick="locForm()">+ Locations (bulk)</button><button class="b2" onclick="locMgr()">Warehouse layout</button></div></div>`:''}
 ${can('sync')?`<div class="pn"><h3>Branch sync (no internet needed)</h3><p class="mu">Each branch works offline on its own device. Export a sync file from each branch, import it on head office (or any branch), then export from there and import back. Records merge by ID, so importing twice is safe. Users, loyalty points and returns sync too.</p>
 <div class="tb"><button onclick="exportSync()">Export sync file</button><button class="b2" onclick="importSync()">Import sync file</button></div></div>
 ${can('prod.edit')?rulesPanel():''}${can('settings.edit')?grnPanel():''}${A&&CLOUD?srvPanel()+idPanel()+arcPanel():''}<div class="pn"><h3>Backup</h3><div class="tb"><button class="b2" onclick="dl('aso-tech-backup-'+today()+'.json',JSON.stringify(S))">Download full backup</button><button class="b2" onclick="backupVerify()">Check a backup file</button>${A&&CLOUD?'<button class="b2" onclick="dbCheck()">Check database setup</button>':''}${A?'<button class="b2" onclick="restore()">Restore backup</button><button class="b2" style="color:var(--er)" onclick="resetAll()">Erase everything</button>':''}</div></div>`:''}
 ${can('audit')?`<div class="pn"><h3>Audit log (latest 80)</h3><div class="tw"><table><tr><th>When</th><th>User</th><th>Action</th><th>Detail</th></tr>${S.audit.filter(inS).sort((a,b)=>b.t-a.t).slice(0,80).map(a=>`<tr><td>${new Date(a.t).toLocaleString()}</td><td>${esc(a.user)}</td><td>${esc(a.act)}</td><td>${esc(a.detail)}</td></tr>`).join('')}</table></div></div>`:''}`}
function saveSet(){if(!need('settings.edit'))return;const s=S.settings,n=id=>+$('#'+id).value||0;
 s.company=$('#s_co').value||'ASO-TECH SERVICES';s.currency=$('#s_cur').value;s.taxRate=n('s_tax');s.maxDisc=n('s_md');s.refundAbove=n('s_ra');s.lockMin=n('s_lk');s.loyOn=$('#s_lo').value==='y';s.loyPer=n('s_lp');s.loyAmt=n('s_la')||100;s.loyVal=n('s_lv')||1;s.loyMin=n('s_lm');s.loyMax=n('s_lx');s.poApprove=n('s_pa');s.matchTol=n('s_mt');s.posSess=$('#s_ps').value==='y';
 const b=$('#s_br').value;if(b!==cur()){s.branchId=b;s.scope=b}log('settings changed');save();bump();render()}
function userForm(id){if(!need('users.manage'))return;if(CLOUD)return userFormCloud(id);const u=S.users.find(x=>x.id===id)||{name:'',username:'',role:'sales',branchId:'ALL',active:true};
 openForm(id?'Edit user':'New user',[{k:'name',label:'Full name',val:u.name},{k:'username',label:'Username',val:u.username},{k:'role',label:'Department / role',type:'select',opts:Object.keys(ROLES).map(k=>[k,ROLES[k].label]),val:u.role},{k:'branchId',label:'Branch access',type:'select',opts:[['ALL','All branches']].concat(S.branches.map(b=>[b.id,b.name])),val:u.branchId},{k:'active',label:'Status',type:'select',opts:[['y','Active'],['n','Disabled']],val:u.active===false?'n':'y'},{k:'pw',label:id?'New password (leave blank to keep)':'Password (min 6)',type:'password'}],o=>{
 const un=o.username.trim().toLowerCase();if(!o.name||!un)throw new Error('Name and username are required');if(S.users.some(x=>x.username===un&&x.id!==id))throw new Error('Username already taken');
 if(!id&&o.pw.length<6)throw new Error('Password must be at least 6 characters');if(o.pw&&o.pw.length<6)throw new Error('Password must be at least 6 characters');
 const active=o.active==='y';
 if(id&&u.role==='admin'&&(o.role!=='admin'||!active)&&S.users.filter(x=>x.role==='admin'&&x.active!==false&&x.id!==id).length===0)throw new Error('There must be at least one active administrator');
 if(id){if(un!==u.username)throw new Error('Usernames cannot be changed. Disable this user and create a new one.');
  Object.assign(u,{name:o.name,role:o.role,branchId:o.branchId,active,u:now()});if(o.pw){u.salt=Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2);u.hash=hashPw(u,o.pw)}}
 else S.users.push(mkUser(o.name,un,o.role,o.branchId,o.pw));
 log('user '+(id?'edited':'created'),un+' ('+o.role+')')})}
function branchForm(){if(!need('settings.edit'))return;openForm('New branch',[{k:'code',label:'Short code (e.g. LAG)'},{k:'name',label:'Branch name'},{k:'kind',label:'Branch type',type:'select',opts:[['shop','Shop (shop floor only, no put-away)'],['warehouse','Warehouse (zones, bins, put-away)']]},{k:'copy',label:'Copy storage layout from current branch? (warehouse only)',type:'select',opts:[['y','Yes'],['n','No']]}],o=>{
 if(!o.code||!o.name)throw new Error('Code and name required');if(S.branches.some(b=>b.code===o.code.toUpperCase()))throw new Error('Code already used');
 const id='B'+Math.random().toString(36).slice(2,7);S.branches.push({id,code:o.code.toUpperCase(),name:o.name,kind:o.kind==='warehouse'?'warehouse':'shop',u:now()});
 if(o.copy==='y'&&o.kind==='warehouse')S.locations.filter(l=>l.branchId===cur()&&l.type==='storage').forEach(l=>addLoc(S.locations,id,l.name,'storage'));
 (o.kind==='warehouse'?[['RECEIVING BAY','receiving'],['ISSUING BAY','issuing'],['DISPATCH','dispatch'],['SHOP FLOOR','shop']]:[['ISSUING BAY','issuing'],['DISPATCH','dispatch'],['SHOP FLOOR','shop']]).forEach(x=>addLoc(S.locations,id,x[0],x[1]));
 alert('Branch created. Open this app on that branch\'s device, import a sync file, then choose it under "This device is branch".')})}
function locForm(){if(!need('settings.edit'))return;openForm('Add locations',[{k:'prefix',label:'Name / prefix (e.g. HRF)'},{k:'from',label:'From number (0 = single, no number)',type:'number',val:1},{k:'to',label:'To number',type:'number',val:1},{k:'type',label:'Type',type:'select',opts:[['storage','Storage'],['receiving','Receiving'],['issuing','Issuing'],['dispatch','Dispatch'],['shop','Shop floor']]}],o=>{
 if(!isWH()&&(o.type==='storage'||o.type==='receiving'))throw new Error('This branch is a shop. Zones, bins and the receiving bay belong to the warehouse. Change the branch type first if this is a warehouse.');
 if(!o.prefix)throw new Error('Name required');if(o.from===0)addLoc(S.locations,cur(),o.prefix,o.type);else for(let i=o.from;i<=Math.min(o.to,o.from+500);i++)addLoc(S.locations,cur(),o.prefix+i,o.type)})}
function exportSync(){if(!need('sync'))return;const pkg={app:'stockroom',v:2,from:br().code,at:now()};COLL.forEach(c=>pkg[c]=S[c]);dl(`sync-${br().code}-${today()}.json`,JSON.stringify(pkg))}
/* W7: read-only checks. Neither one changes any data. */
const BK_COLL=()=>COLL.filter(c=>Array.isArray(S[c]));
window.backupDiff=d=>{const rows=[];for(const c of BK_COLL()){const live=(S[c]||[]).filter(x=>!x.del).length,file=Array.isArray(d[c])?d[c].filter(x=>!x.del).length:null;rows.push({c,live,file})}return rows};
window.backupVerify=()=>pick(d=>{if(!d||typeof d!=='object'||!d.settings||!Array.isArray(d.products))return alert('This is not a backup file.');
 const rows=backupDiff(d),bad=rows.filter(r=>r.file===null),diff=rows.filter(r=>r.file!==null&&r.file!==r.live),same=rows.filter(r=>r.file!==null&&r.file===r.live).length;
 const lines=r=>r.map(x=>`<tr><td>${esc(x.c)}</td><td class="ra">${x.file===null?'missing':x.file}</td><td class="ra">${x.live}</td></tr>`).join('');
 modal(`<h3>Backup check</h3><p>${diff.length||bad.length?'The file differs from the live data in '+(diff.length+bad.length)+' of '+rows.length+' record types.':'The file matches the live data in all '+rows.length+' record types.'} Nothing was changed. Counts ignore deleted records.</p>${diff.length||bad.length?`<div class="tw"><table><tr><th>Records</th><th class="ra">In file</th><th class="ra">Live now</th></tr>${lines(bad.concat(diff))}</table></div><p class="mu">${same} other record types match. A file made earlier will have fewer records than today. Restore only a file you trust.</p>`:''}<div class="ac"><button onclick="closeM()">Close</button></div>`)});
window.dbCheck=async()=>{if(!need('settings.edit'))return;let list;try{const sb=webSB();const r=await sb.rpc('schema_status');if(r.error)throw new Error(/schema_status/.test(r.error.message)&&/not|find|exist/i.test(r.error.message)?'The check itself is not installed. Run supabase_version.sql in the Supabase SQL Editor first.':r.error.message);list=r.data}catch(e){return alert(e.message)}
 const miss=list.filter(x=>!x.ok);modal(`<h3>Database setup</h3><p>${miss.length?'<b>'+miss.length+' file'+(miss.length>1?'s':'')+' still to run</b> in the Supabase SQL Editor, in the order shown. '+(miss.some(x=>/approvals/.test(x.file))&&miss.length===1?'This one is optional.':''):'Every setup file has been run.'}</p><div class="tw"><table><tr><th>File</th><th>What it gives</th><th>Status</th></tr>${list.map(x=>`<tr><td>${esc(x.file)}</td><td>${esc(x.why)}</td><td>${x.ok?'Done':'<b>Not run</b>'}</td></tr>`).join('')}</table></div><div class="ac"><button onclick="closeM()">Close</button></div>`)};
function pick(cb){const i=document.createElement('input');i.type='file';i.accept='.json';i.onchange=async()=>{try{cb(JSON.parse(await i.files[0].text()))}catch(e){alert('Could not read file: '+e.message)}};i.click()}
function importSync(){if(S.users.length&&!need('sync'))return;pick(pkg=>{if(pkg.app!=='stockroom')return alert('Not a sync file from this app.');let add=0,upd=0;
 for(const c of COLL){const mine=new Map(S[c].map(x=>[x.id,x]));for(const x of pkg[c]||[]){const m=mine.get(x.id);if(!m){S[c].push(x);add++}else if((x.u||0)>(m.u||0)){Object.assign(m,x);upd++}}}
 if(U)log('sync import','from '+pkg.from+': '+add+' new, '+upd+' updated');save();render();alert(`Imported from ${pkg.from}: ${add} new records, ${upd} updated.`)})}
function restore(){if(CLOUD)return restoreCloud();if(S.users.length&&!need('settings.edit'))return;pick(d=>{if(!d.settings||!d.products)return alert('Not a backup file.');if(!confirm('Replace ALL data on this device with the backup?'))return;S=d;migrate();U=null;try{sessionStorage.removeItem('sr_uid')}catch(e){}save();render()})}
function resetAll(){if(CLOUD)return alert('Erasing is disabled when using the company database. Delete data from the Supabase dashboard if you really need to.');if(!need('settings.edit'))return;if(!confirm('Erase all data on this device, including users? This cannot be undone.'))return;if(prompt('Type ERASE to confirm')!=='ERASE')return;S=seed();U=null;cart=[];try{sessionStorage.removeItem('sr_uid')}catch(e){}save();render()}

/* ============ boot ============ */
/* ============ cloud: Supabase login + shared database ============ */
const CFG=window.ASO_CONFIG||{};
const SB_URL=(CFG.url||'').trim(),SB_KEY=(CFG.key||'').trim();
const CLOUD=!!(SB_URL&&SB_KEY);
let SB=null;const CS={state:'off',since:'1970-01-01T00:00:00Z',err:'',setup:false};
const mapP=p=>({id:p.id,name:p.name,username:p.username,role:p.role,branchId:p.branch_id||'ALL',active:p.active!==false});
const devTag=()=>{try{let t=localStorage.getItem('aso-dev');if(!t){t=Math.random().toString(36).replace(/[^a-z0-9]/g,'').slice(0,2).toUpperCase()||'XX';localStorage.setItem('aso-dev',t)}return t}catch(e){return 'XX'}};
const mkClient=(persist)=>window.supabase.createClient(SB_URL,SB_KEY,{auth:{persistSession:persist,autoRefreshToken:persist,detectSessionInUrl:false,storageKey:persist?'aso-auth':'aso-tmp-'+Math.random().toString(36).slice(2)}});
const fail=r=>{if(r.error)throw new Error(r.error.message||String(r.error));return r.data};
const DB={
 email:u=>String(u).trim().toLowerCase()+'@'+((window.ASO_CONFIG&&window.ASO_CONFIG.emailDomain)||'aso-tech.app'),
 init(){SB=mkClient(true)},
 async setupNeeded(){return !!fail(await SB.rpc('setup_needed'))},
 async session(){const d=fail(await SB.auth.getSession());return d.session},
 async signIn(un,pw){return fail(await SB.auth.signInWithPassword({email:DB.email(un),password:pw})).user},
 async signUpMain(un,pw){const d=fail(await SB.auth.signUp({email:DB.email(un),password:pw}));if(!d.session)throw new Error('Supabase is asking for email confirmation. In Supabase go to Authentication → Providers → Email and turn OFF "Confirm email", then try again.');return d.user.id},
 async signUpOther(un,pw){const c=mkClient(false),d=fail(await c.auth.signUp({email:DB.email(un),password:pw}));if(!d.user)throw new Error('Could not create the login');return d.user.id},
 async signOut(){await SB.auth.signOut()},
 async myProfile(id){return fail(await SB.from('profiles').select('*').eq('id',id).maybeSingle())},
 async profiles(){return fail(await SB.from('profiles').select('*').order('created_at'))},
 async addProfile(p){fail(await SB.from('profiles').insert(p))},
 async setProfile(id,patch){fail(await SB.from('profiles').update(patch).eq('id',id))},
 async verify(un,pw){const c=mkClient(false),u=fail(await c.auth.signInWithPassword({email:DB.email(un),password:pw})).user;return fail(await c.from('profiles').select('*').eq('id',u.id).maybeSingle())},
 async changePw(pw){fail(await SB.auth.updateUser({password:pw}))},
 async pull(since){const out=[],N=1000;for(let from=0;;from+=N){const r=fail(await SB.from('records').select('coll,id,data,u,updated_at').gte('updated_at',since).order('updated_at',{ascending:true}).order('id',{ascending:true}).range(from,from+N-1));out.push(...r);if(r.length<N)break}return out},
 async push(rows){fail(await SB.from('records').upsert(rows,{onConflict:'coll,id'}))},
 async has(coll,ids){const r=fail(await SB.from('records').select('id').eq('coll',coll).in('id',ids));return new Set(r.map(x=>x.id))}
};
/* ---- change tracking: a record is sent when it is new or its "u" stamp is newer than what the server last confirmed ---- */
const SNAP={},SYNCC=()=>COLL.filter(c=>c!=='users'),recU=r=>r.u||r.t||0;
const sharedSet=()=>{const s=Object.assign({},S.settings);delete s.branchId;delete s.scope;delete s.keepDays;return s};
let setHash='';
const REJ={};
/* ---- sync safety: what the server has confirmed is remembered across restarts, so a restart never re-sends the whole device, and anything not yet confirmed is counted and warned about ---- */
const SYK='aso_sync_v1',syGet=()=>{try{return JSON.parse(localStorage.getItem(SYK)||'{}')}catch(e){return{}}},syPut=o=>{try{localStorage.setItem(SYK,JSON.stringify(Object.assign(syGet(),o)))}catch(e){}};
const sdb=()=>new Promise((res,rej)=>{const r=indexedDB.open('stockroom_sync',1);r.onupgradeneeded=()=>r.result.createObjectStore('k');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
async function snapSave(){try{const d=await sdb();await new Promise((res,rej)=>{const tx=d.transaction('k','readwrite');tx.objectStore('k').put({url:SB_URL,snap:SNAP,sh:setHash},'snap');tx.oncomplete=res;tx.onerror=()=>rej(tx.error)});d.close()}catch(e){}}
async function snapLoad(){try{const d=await sdb(),v=await new Promise(res=>{const g=d.transaction('k').objectStore('k').get('snap');g.onsuccess=()=>res(g.result);g.onerror=()=>res(null)});d.close();
 if(v&&v.url===SB_URL&&v.snap){for(const c in v.snap)SNAP[c]=Object.assign(v.snap[c],SNAP[c]||{});if(v.sh&&!setHash)setHash=v.sh}}catch(e){}}
let snapP=null;const snapReady=()=>snapP||(snapP=snapLoad());
function syncInfo(){const r=dirtyRows();let o=0;for(const x of r){const u=x.u||now();if(!o||u<o)o=u}CS.pend=r.length;CS.oldest=o;
 if(r.length&&o&&now()-o>864e5&&!syncInfo.warned){syncInfo.warned=1;try{toast('⚠ '+r.length+' change(s) have not reached the database for over 24 hours. Connect to the internet. If this device could be lost, download a backup now (Settings, Backup).')}catch(e){}}if(!r.length)syncInfo.warned=0;return r.length}
/* ---- POS upload gateway (off unless Settings turn it on): till sales go to the server, which posts stock and journals itself. While a sale is waiting, its stock moves, journals and invoice stay on this device and are NOT sent by the generic sync, so nothing posts twice. ---- */
const gwOn=()=>!!S.settings.posGateway&&typeof API!=='undefined'&&API.configured();
function gwHold(){if(!gwOn())return null;const refs=new Set(),inv=new Set(),rr=new Set(),gc=new Set();for(const s of S.sales)if(!s.gw&&!s.arc){refs.add(s.no);if(s.invId)inv.add(s.invId)}
 for(const r of S.returns)if(r.kind==='cust'&&r.srcType==='sale'&&!r.gw&&!r.arc){rr.add(r.no);if(r.giftCode)gc.add(r.giftCode)}
 return(c,r)=>c==='sales'?!r.gw:c==='returns'?(r.kind==='cust'&&r.srcType==='sale'&&!r.gw):c==='moves'?((r.type==='sale'&&refs.has(r.ref))||(r.type==='return'&&rr.has(r.ref))):c==='journals'?((r.memo==='POS sale'&&refs.has(r.ref))||rr.has(r.ref)):c==='invoices'?inv.has(r.id):c==='vouchers'?gc.has(r.code):c==='points'?(refs.has(r.ref)||rr.has(r.ref)):false}
function dirtyRows(){const rows=[],H=gwHold();for(const c of SYNCC()){const sn=SNAP[c]||(SNAP[c]={});for(const r of S[c]||[]){if(r.arc)continue;const u=recU(r);if((!(r.id in sn)||u>sn[r.id])&&REJ[c+'|'+r.id]!==u&&!(H&&H(c,r)))rows.push({coll:c,id:r.id,data:r,u})}}
 const h=JSON.stringify(sharedSet());if(h!==setHash&&can('settings.edit')){S.settingsU=now();rows.push({coll:'_settings',id:'main',data:sharedSet(),u:S.settingsU,_h:h})}return rows}
/* ---- till catalogue from the server (gateway ON): the server's price, tax and barcode win; what the shop floor holds is kept for the till to show. Works offline from the last copy. ---- */
const CATK='aso_cat_v1';let catBusy=false;
async function gwCatalogue(force){if(!gwOn()||catBusy||!U||!['admin','manager','sales','accounts'].includes(U.role))return 0;
 let last=0;try{last=(JSON.parse(localStorage.getItem(CATK)||'{}')[cur()]||{}).at||0}catch(e){}
 if(!force&&now()-last<6e5)return 0;catBusy=true;let ch=0;
 try{const c=await API.get('/pos/catalogue?branch='+encodeURIComponent(cur()),{version:'erp/v1'});
  for(const x of c.products||[]){const p=S.products.find(y=>y.id===x.id);if(!p)continue;
   if(+p.price!==+x.price){p.price=x.price;ch++}
   if(x.tax!=null&&p.tax!==x.tax){p.tax=x.tax;ch++}
   if(x.barcode&&p.barcode!==x.barcode){p.barcode=x.barcode;ch++}}
  const on={};for(const x of c.products||[])on[x.id]=x.onShop;
  try{const o=JSON.parse(localStorage.getItem(CATK)||'{}');o[cur()]={at:now(),onShop:on};localStorage.setItem(CATK,JSON.stringify(o))}catch(e){}
  window.GW_CAT={at:now(),onShop:on,taxRate:c.taxRate};
  if(ch){log('till catalogue',ch+' change(s) from the server');save()}}
 catch(e){CS.gwErr=e.message}
 catBusy=false;return ch}
let gwUp=false;
async function gwUpload(force){if(!gwOn()||gwUp)return 0;gwUp=true;let done=0;
 try{const L=S.sales.filter(s=>!s.gw&&!s.arc&&(force||!s.gwErr));const by={};for(const s of L)(by[s.branchId]=by[s.branchId]||[]).push(s);
  for(const b in by)for(let i=0;i<by[b].length;i+=50){const batch=by[b].slice(i,i+50),res=await API.post('/pos/sales',{branch:b,sales:batch},{version:'erp/v1'});
   for(const r of res.results||[]){const s=S.sales.find(x=>x.id===r.id);if(!s)continue;
    if(r.status==='rejected'){s.gwErr=r.error;continue}
    delete s.gwErr;s.gw=1;done++;if(r.points)S.points=S.points.filter(p=>!(p.ref===s.no&&(p.type==='earn'||p.type==='redeem')));
    if(r.status==='accepted'||r.src==='server'){S.moves=S.moves.filter(m=>!(m.type==='sale'&&m.ref===s.no));S.journals=S.journals.filter(j=>!(j.ref===s.no&&j.memo==='POS sale'));if(s.invId)S.invoices=S.invoices.filter(x=>x.id!==s.invId)}
    (SNAP.sales||(SNAP.sales={}))[s.id]=recU(s)}}
  done+=await gwUploadReturns();
  if(done){bustSums();save();await pullNow()}}
 catch(e){CS.gwErr=e.message}
 gwUp=false;return done}
async function gwUploadReturns(){let done=0;const L=S.returns.filter(r=>r.kind==='cust'&&r.srcType==='sale'&&!r.gw&&!r.arc&&!r.gwErr),by={};
 for(const r of L)(by[r.branchId]=by[r.branchId]||[]).push(r);
 for(const b in by)for(let i=0;i<by[b].length;i+=50){const batch=by[b].slice(i,i+50),res=await API.post('/pos/returns',{branch:b,returns:batch},{version:'erp/v1'});
  for(const x of res.results||[]){const r=S.returns.find(y=>y.id===x.id);if(!r)continue;
   if(x.status==='rejected'){if(x.code!=='POS_SALE_MISSING')r.gwErr=x.error;continue}
   delete r.gwErr;r.gw=1;done++;
   S.moves=S.moves.filter(m=>!(m.type==='return'&&m.ref===r.no));S.journals=S.journals.filter(j=>j.ref!==r.no);
   if(r.giftCode)S.vouchers=S.vouchers.filter(v=>v.code!==r.giftCode);if(x.giftCode)r.giftCode=x.giftCode;
   if(x.points)S.points=S.points.filter(p=>p.ref!==r.no);
   (SNAP.returns||(SNAP.returns={}))[r.id]=recU(r)}}
 return done}
const gwWaiting=()=>S.sales.filter(s=>!s.gw&&!s.arc).concat(S.returns.filter(r=>r.kind==='cust'&&r.srcType==='sale'&&!r.gw&&!r.arc));
function gwStatus(){const w=gwWaiting(),bad=w.filter(s=>s.gwErr);alert(S.settings.posGateway?(w.length?w.length+' sale(s) are waiting to go to the server'+(bad.length?'. The server refused '+bad.length+':\n'+bad.slice(0,8).map(s=>s.no+': '+s.gwErr).join('\n'):'.'):'Every till sale on this device has reached the server.'):'Server upload is OFF. Tills use the older sync.')}
function gwToggle(){if(!can('settings.edit'))return alert('Only an administrator or manager can change this.');const on=!S.settings.posGateway;
 if(!confirm(on?'Turn ON server upload for till sales?\n\nFrom now on finished sales go to the server, which checks them and posts stock and accounts itself. Do this only after the server is live and tested.':'Turn OFF server upload? Tills go back to the older sync.'))return;
 S.settings.posGateway=on;S.settingsU=now();log('pos gateway',on?'on':'off');save();pushSoon();render();alert('Server upload is now '+(on?'ON':'OFF')+'.')}
function gwRelease(){if(!can('settings.edit'))return alert('Only an administrator or manager can do this.');const bad=gwWaiting().filter(s=>s.gwErr);if(!bad.length)return alert('No refused sales to release.');
 if(!confirm('Send '+bad.length+' refused sale(s) through the older sync instead? Use this only after you checked them.'))return;for(const s of bad){s.gw='old';delete s.gwErr;s.u=now()}log('pos gateway release',bad.length+' sale(s)');save();pushSoon();render()}
let pushing=false,pushAgain=false,pT;
function pushSoon(){clearTimeout(pT);pT=setTimeout(pushNow,700)}
const netErr=e=>!navigator.onLine||/failed to fetch|network|load failed/i.test(e.message||'');
async function sendRows(ch){try{await DB.push(ch.map(r=>({coll:r.coll,id:r.id,data:r.data,u:r.u})));ch.forEach(r=>{if(r.coll==='_settings')setHash=r._h;else SNAP[r.coll][r.id]=r.u})}
 catch(e){if(netErr(e))throw e;if(ch.length===1){REJ[ch[0].coll+'|'+ch[0].id]=ch[0].u;CS.nRej=(CS.nRej||0)+1;CS.lastRej=e.message;return}for(const r of ch)await sendRows([r])}}
async function pushNow(){if(!CLOUD||!U)return;if(pushing){pushAgain=true;return}pushing=true;CS.nRej=0;let sent=0;
 try{await snapReady();await gwUpload();await gwCatalogue();do{pushAgain=false;const rows=dirtyRows();for(let i=0;i<rows.length;i+=400){await sendRows(rows.slice(i,i+400));sent+=Math.min(400,rows.length-i)}}while(pushAgain);
  if(CS.nRej){CS.state='error';CS.err=CS.nRej+' change(s) were refused by the server: '+CS.lastRej}else{CS.state='synced';CS.err=''}
  if(sent)await snapSave();if(!CS.nRej&&!syncInfo())syPut({ok:now()})}
 catch(e){CS.state='error';CS.err=e.message;try{syncInfo()}catch(e2){}}pushing=false;netStat()}
const replaceObj=(o,n)=>{for(const k of Object.keys(o))delete o[k];Object.assign(o,n)};
let pulling=false;
function applySettings(d,u){if(u>(S.settingsU||0)){const keep={branchId:S.settings.branchId,scope:S.settings.scope,keepDays:S.settings.keepDays};S.settings=Object.assign({},DEFS,d,keep);S.settingsU=u}setHash=JSON.stringify(sharedSet())}
async function pullNow(full){if(!CLOUD||!U||pulling)return 0;pulling=true;let n=0;
 try{await snapReady();const rows=await DB.pull(full?'1970-01-01T00:00:00Z':CS.since),idx={},first=S.cloudOf!==SB_URL;let mx=CS.since;
  for(const r of rows){if(r.updated_at>mx)mx=r.updated_at;
   if(r.coll==='_settings'){applySettings(r.data,r.u);continue}
   if(!SYNCC().includes(r.coll))continue;const arr=S[r.coll],sn=SNAP[r.coll]||(SNAP[r.coll]={});
   const m=idx[r.coll]||(idx[r.coll]=new Map(arr.map(x=>[x.id,x]))),cur_=m.get(r.id);
   if(!cur_&&S.histCut&&HWIN.has(r.coll)&&arcDate(r.data||{})<S.histCut){sn[r.id]=r.u;continue}
   if(!cur_){arr.push(r.data);m.set(r.id,r.data);n++}else if(first){replaceObj(cur_,r.data);n++}else if(r.u>recU(cur_)){Object.assign(cur_,r.data);n++}
   sn[r.id]=r.u}
  CS.since=mx;CS.err='';
  if(first&&full){if(U.branchId!=='ALL')for(const c of SYNCC())S[c]=S[c].filter(r=>!r.branchId||r.branchId===U.branchId);S.cloudOf=SB_URL;n++}}
 catch(e){CS.state='error';CS.err=e.message}
 pulling=false;if(n){bustSums();save();if(!document.querySelector('#modal .mb')&&!/INPUT|SELECT|TEXTAREA/.test((document.activeElement||{}).tagName||''))render()}netStat();return n}
async function verifySample(){let miss=0,chk=0;for(const c of ['moves','invoices','journals','sales','payments','bills','po','dos']){const arr=(S[c]||[]).filter(r=>!r.arc).slice(-60);if(!arr.length)continue;const have=await DB.has(c,arr.map(r=>r.id));chk+=arr.length;let m=0;for(const r of arr)if(!have.has(r.id))m++;if(m){miss+=m;SNAP[c]={}}}
 CS.vChk=chk;CS.vMiss=miss;if(miss)log('sync check','missing on the server: '+miss+' of '+chk+' checked; sending again');return miss}
async function arcAuto(){if(!keepDays()||(S.lastArcDay||'')===today())return;if(arcReady())return;try{const R=arcRun();S.lastArcDay=today();save();toast('Old history was rolled into opening balances ('+R.plan.total+' records). Everything is safe in the database.')}catch(e){}}
let cyc=false;
async function dailyCycle(force){if(cyc||!CLOUD||!U||!navigator.onLine)return;if(!force&&now()-(syGet().full||0)<864e5)return;cyc=true;
 try{await pullNow(false);await pushNow();if(await verifySample())await pushNow();
  if(!syncInfo()&&!Object.keys(REJ).length){syPut({full:now(),ok:now()});await arcAuto()}}
 catch(e){CS.err=e.message}cyc=false;netStat()}
let pollT;
function startPoll(){clearInterval(pollT);pollT=setInterval(()=>{if(navigator.onLine&&U){pullNow(false).then(()=>pushNow()).then(()=>dailyCycle())}},20000)}
addEventListener('online',()=>{if(CLOUD&&U){pullNow(false).then(()=>pushNow()).then(()=>dailyCycle())}});
document.addEventListener('visibilitychange',()=>{if(CLOUD&&U&&!document.hidden)pullNow(false).then(()=>dailyCycle())});
/* ---- sign in / set-up ---- */
async function cloudEnter(uid){const p=await DB.myProfile(uid);if(!p||p.active===false){await DB.signOut().catch(()=>{});throw new Error('This account is disabled or has no profile. Ask the administrator.')}
 U=mapP(p);CS.state='syncing';await pullNow(true);
 if(U.branchId!=='ALL'&&S.branches.some(b=>b.id===U.branchId)){S.settings.branchId=U.branchId;S.settings.scope=U.branchId}
 S.users=can('users.manage')?(await DB.profiles()).map(mapP):[U];
 log('login');save();startPoll();pushNow().then(()=>dailyCycle())}
/* ---- offline sign-in: a salted PBKDF2 check kept only on this device, valid 30 days after the last online sign-in ---- */
const OFFK='aso_offline_v1',OFFDAYS=30;
const offGet=()=>{try{return JSON.parse(localStorage.getItem(OFFK)||'{}')}catch(e){return{}}};
const offSet=o=>{try{localStorage.setItem(OFFK,JSON.stringify(o))}catch(e){}};
async function pbk(pw,salt){const en=new TextEncoder(),k=await crypto.subtle.importKey('raw',en.encode(pw),'PBKDF2',false,['deriveBits']);
 const bits=await crypto.subtle.deriveBits({name:'PBKDF2',salt:en.encode(salt),iterations:150000,hash:'SHA-256'},k,256);return btoa(String.fromCharCode(...new Uint8Array(bits)))}
async function offRemember(un,pw,prof){try{if(!window.crypto||!crypto.subtle)return;const o=offGet(),salt=Math.random().toString(36).slice(2)+Math.random().toString(36).slice(2);o[un]={salt,hash:await pbk(pw,salt),prof,t:now()};offSet(o)}catch(e){}}
async function offUnlock(un,pw){const e=offGet()[un];if(!e)throw new Error('This device has not signed in to that account online yet. Connect to the internet and sign in once.');
 if(now()-e.t>OFFDAYS*864e5)throw new Error('Offline access for this account expired. Connect to the internet and sign in.');
 if(!window.crypto||!crypto.subtle)throw new Error('Offline sign-in needs a secure (https) page.');
 if(await pbk(pw,e.salt)!==e.hash)throw new Error('Wrong username or password');return e.prof}
function offEnter(prof){U=prof;S.users=[U];CS.state='syncing';CS.err='';
 if(U.branchId!=='ALL'&&S.branches.some(b=>b.id===U.branchId)){S.settings.branchId=U.branchId;S.settings.scope=U.branchId}
 log('login (offline)');save();startPoll()}
addEventListener('online',async()=>{if(CLOUD&&U&&window.supabase){try{const ses=await DB.session();if(!ses){CS.state='error';CS.err='Your sign-in expired while offline. Press Lock, then sign in again while online to resume syncing.';netStat()}else{pullNow(false).then(()=>pushNow())}}catch(e){}}});
async function cloudBoot(){let lock=false;try{lock=sessionStorage.getItem('aso_lock')==='1'}catch(e){}
 if(!window.supabase){if(!Object.keys(offGet()).length)CS.err='lib';return}
 try{DB.init();if(lock)return;const ses=await DB.session();if(ses)await cloudEnter(ses.user.id);else CS.setup=await DB.setupNeeded()}
 catch(e){U=null;if(netErr(e))CS.err='';else CS.err=e.message}}
async function cloudLogin(){if(now()<lockUntil)return alert('Too many attempts. Wait '+Math.ceil((lockUntil-now())/1000)+' seconds.');
 const un=$('#lu').value.trim(),pw=$('#lpw').value;if(!un||!pw)return alert('Enter your username and password');
 try{let u;try{if(!window.supabase)throw new Error('failed to fetch');u=await DB.signIn(un,pw);if(window.mfaGate)await window.mfaGate()}
  catch(e){if(!netErr(e)&&window.supabase)throw e;const prof=await offUnlock(un.toLowerCase(),pw);offEnter(prof);fails=0;try{sessionStorage.removeItem('aso_lock')}catch(_){}page='dash';bump();render();return}
  await cloudEnter(u.id);offRemember(un.toLowerCase(),pw,U);CS.err='';try{sessionStorage.removeItem('aso_lock')}catch(_){}fails=0;page=homePage();bump();render();try{API.configured()&&API.loginOk().catch(()=>{})}catch(_){}}
 catch(e){U=null;if(/invalid login/i.test(e.message))try{API.configured()&&API.loginFailed(un).catch(()=>{})}catch(_){}if(++fails>=5){fails=0;lockUntil=now()+30000}alert(/invalid login/i.test(e.message)?'Wrong username or password':e.message)}}
async function cloudSetup(){const n=$('#su_n').value.trim(),u=$('#su_u').value.trim().toLowerCase(),p=$('#su_p').value;
 if(!n||!u)return alert('Name and username are required');if(!/^[a-z0-9._-]+$/.test(u))return alert('Username: letters, numbers, dot, dash or underscore only');if(p.length<6)return alert('Password must be at least 6 characters');if(p!==$('#su_p2').value)return alert('Passwords do not match');
 try{let uid;try{uid=await DB.signUpMain(u,p)}catch(e){if(/already/i.test(e.message)){uid=(await DB.signIn(u,p)).id}else throw e}
  await DB.addProfile({id:uid,username:u,name:n,role:'admin',branch_id:'ALL',active:true});CS.setup=false;await cloudEnter(uid);page='dash';bump();render()}catch(e){alert(e.message)}}
function cloudGate(){const brand=`<div class="lb"><span class="logo">${icon('dash')}</span>${esc(S.settings.company)}</div>`;
 if(CS.err==='lib')return `<div class="login"><div class="pn">${brand}<h2>Cannot connect</h2><p class="mu">The cloud library could not load. Check your internet connection and reload the page.</p></div></div>`;
 if(CS.setup)return `<div class="login"><div class="pn">${brand}<h2>Welcome. Create the administrator</h2><p class="mu">This is the first account for the company database. It manages users, roles and settings. Keep the password safe.</p><div class="fg"><label>Full name<input id="su_n"></label><label>Username<input id="su_u" autocomplete="off"></label><label>Password (min 6)<input id="su_p" type="password"></label><label>Repeat password<input id="su_p2" type="password"></label></div><div class="ac"><button onclick="cloudSetup()">Create &amp; sign in</button></div></div></div>`;
 return `<div class="login"><div class="pn">${brand}<h2>Sign in</h2><p class="sub">Enter your details to continue.${!navigator.onLine?' <b>You are offline: use the details you last signed in with on this device.</b>':''}</p>${CS.err?`<p class="low">${esc(CS.err)}</p>`:''}<div class="fg" style="grid-template-columns:1fr"><label>Username<input id="lu" autocomplete="username"></label><label>Password<input id="lpw" type="password" autocomplete="current-password" onkeydown="if(event.key==='Enter')cloudLogin()"></label></div><div class="ac"><button onclick="cloudLogin()">Sign in</button></div></div></div>`}
function userFormCloud(id){const u=S.users.find(x=>x.id===id)||{name:'',username:'',role:'sales',branchId:'ALL',active:true};
 openForm(id?'Edit user':'New user',[{k:'name',label:'Full name',val:u.name},{k:'username',label:id?'Username (cannot be changed)':'Username',val:u.username},{k:'role',label:'Department / role',type:'select',opts:Object.keys(ROLES).map(k=>[k,ROLES[k].label]),val:u.role},{k:'branchId',label:'Branch access',type:'select',opts:[['ALL','All branches']].concat(S.branches.map(b=>[b.id,b.name])),val:u.branchId},{k:'active',label:'Status',type:'select',opts:[['y','Active'],['n','Disabled']],val:u.active===false?'n':'y'}].concat(id?[]:[{k:'pw',label:'Password (min 6)',type:'password'}]),o=>{
  const un=o.username.trim().toLowerCase(),active=o.active==='y';if(!o.name||!un)throw new Error('Name and username are required');
  if(!id){if(!/^[a-z0-9._-]+$/.test(un))throw new Error('Username: letters, numbers, dot, dash or underscore only');if(S.users.some(x=>x.username===un))throw new Error('Username already taken');if((o.pw||'').length<6)throw new Error('Password must be at least 6 characters')}
  if(id&&u.role==='admin'&&(o.role!=='admin'||!active)&&S.users.filter(x=>x.role==='admin'&&x.active!==false&&x.id!==id).length===0)throw new Error('There must be at least one active administrator');
  (async()=>{try{if(id)await DB.setProfile(id,{name:o.name,role:o.role,branch_id:o.branchId,active});else{const uid=await DB.signUpOther(un,o.pw);await DB.addProfile({id:uid,username:un,name:o.name,role:o.role,branch_id:o.branchId,active:true})}
   log('user '+(id?'edited':'created'),un+' ('+o.role+')');S.users=(await DB.profiles()).map(mapP);closeM();save();render()}catch(e){alert(e.message)}})();return false})}
function accountPanel(){return `<div class="pn"><h3>My account</h3><p class="mu">Signed in as <b>${esc(U.username)}</b>. Data is stored in the company database and shared between devices${CS.state==='synced'?' (all changes saved)':CS.state==='error'?' — <span class="low">sync problem: '+esc(CS.err)+'</span>':' (syncing…)'}.</p><div class="tb"><button class="b2" onclick="changeMyPw()">Change my password</button><button class="b2" onclick="fullSignOut()">Sign out completely</button><button class="b2" onclick="pullNow(true).then(()=>pushNow()).then(()=>alert('Sync finished'))">Sync now</button></div></div>`}
function changeMyPw(){openForm('Change my password',[{k:'p1',label:'New password (min 6)',type:'password'},{k:'p2',label:'Repeat password',type:'password'}],o=>{if(o.p1.length<6)throw new Error('Password must be at least 6 characters');if(o.p1!==o.p2)throw new Error('Passwords do not match');
 DB.changePw(o.p1).then(()=>{closeM();alert('Password changed')}).catch(e=>alert(e.message));return false})}

(async()=>{S=await load();if(!S){S=seed();save()}migrate();
 if(CLOUD){await cloudBoot()}else{try{const id=sessionStorage.getItem('sr_uid');const u=S.users.find(x=>x.id===id&&x.active!==false);if(u)U=u}catch(e){}}
 if('serviceWorker' in navigator&&/^https?:/.test(location.protocol))navigator.serviceWorker.register('sw.js').catch(()=>{});
 bump();render()})();
