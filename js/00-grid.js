/* Server screens toolkit: one small engine that draws a module as tabs. Each tab reads a list from the server and can have row buttons and a "new" form.
   Used by Warehouse and Manufacturing. The server decides who may see or do anything; a refusal is shown in plain words. Nothing here is trusted for permissions. */
const SG={mods:{},st:{}};
SG.hum=k=>String(k).replace(/_/g,' ').replace(/([a-z])([A-Z])/g,'$1 $2').replace(/^./,c=>c.toUpperCase());
SG.fmt=v=>v==null?'':typeof v==='number'?(Number.isInteger(v)?String(v):v.toLocaleString(undefined,{maximumFractionDigits:3})):typeof v==='boolean'?(v?'yes':'no'):/^\d{4}-\d\d-\d\dT/.test(v)?String(v).slice(0,16).replace('T',' '):String(v);
SG.rows=d=>{if(Array.isArray(d))return d;if(d&&typeof d==='object'){for(const k of Object.keys(d))if(Array.isArray(d[k])&&d[k].length&&typeof d[k][0]==='object')return d[k]}return null};
SG.cols=(rows,want)=>{if(want)return want.map(c=>Array.isArray(c)?c:[c,SG.hum(c)]);const r=rows[0]||{},ks=Object.keys(r).filter(k=>r[k]===null||typeof r[k]!=='object');return ks.filter(k=>!/^(company_id|u|created_by|updated_at|hash)$/.test(k)).slice(0,9).map(k=>[k,SG.hum(k)])};
SG.reg=(id,def)=>{SG.mods[id]=def;SG.st[id]={tab:def.tabs[0].id,data:{},busy:false,err:'',ok:''}};
SG.page=id=>{const m=SG.mods[id],s=SG.st[id];
 if(typeof API==='undefined'||!API.configured())return `<h2>${esc(m.title)}</h2><p class="mu">This screen needs the server address in config.js.</p>`;
 if(!s.started){s.started=true;setTimeout(()=>SG.load(id),0)}
 return `<h2 class="nx-h">${esc(m.title)}</h2><p class="mu nx-h">${esc(m.intro)}</p><div class="tb nx-tabs" id="sg_t_${id}">${SG.tabs(id)}</div><div id="sg_b_${id}">${SG.body(id)}</div>`};
SG.tabs=id=>SG.mods[id].tabs.map(t=>`<button class="${SG.st[id].tab===t.id?'':'b2'}" onclick="SG.go('${id}','${t.id}')">${esc(t.label)}</button>`).join('');
SG.go=(id,t)=>{const s=SG.st[id];s.tab=t;s.err='';s.ok='';SG.paint(id);SG.load(id)};
SG.paint=id=>{const t=document.getElementById('sg_t_'+id),b=document.getElementById('sg_b_'+id);if(t)t.innerHTML=SG.tabs(id);if(b)b.innerHTML=SG.body(id)};
SG.tab=id=>SG.mods[id].tabs.find(t=>t.id===SG.st[id].tab);
SG.opts=m=>({version:m.version,branch:(typeof cur==='function'?cur():undefined)});
SG.load=async id=>{const m=SG.mods[id],s=SG.st[id],t=SG.tab(id);s.busy=true;s.err='';SG.paint(id);
 try{const d={};for(const [k,p] of Object.entries(t.get)){try{const pv=typeof p==='function'?p():p,ps=typeof pv==='object'?pv.p:pv,o=SG.opts(m);if(typeof pv==='object'&&pv.v)o.version=pv.v;d[k]=await API.get(ps,o);if(t.post&&t.post[k])d[k]=t.post[k](d[k])}catch(e){if(Object.keys(t.get).length===1)throw e;d[k]={_err:e.message}}}s.data[t.id]=d}catch(e){s.err=e.message}
 s.busy=false;SG.paint(id)};
SG.table=(id,t,k,rows)=>{const cols=SG.cols(rows,(t.cols||{})[k]),acts=(t.row||{})[k]||[];
 if(!rows.length)return '<p class="mu">Nothing here yet.</p>';
 return `<div class="tw pn"><table><tr>${cols.map(c=>`<th>${esc(c[1])}</th>`).join('')}${acts.length?'<th></th>':''}</tr>${rows.slice(0,300).map((r,i)=>`<tr>${cols.map(c=>`<td>${esc(SG.fmt(r[c[0]]))}</td>`).join('')}${acts.length?`<td>${acts.map((a,j)=>!a.when||a.when(r)?`<button class="b2" onclick="SG.act('${id}','${k}',${i},${j})">${esc(a.label)}</button>`:'').join(' ')}</td>`:''}</tr>`).join('')}</table></div>`};
SG.kv=d=>{const o=d||{};return `<div class="tw pn"><table>${Object.keys(o).filter(k=>o[k]===null||typeof o[k]!=='object').map(k=>`<tr><th style="width:40%">${esc(SG.hum(k))}</th><td>${esc(SG.fmt(o[k]))}</td></tr>`).join('')}</table></div>`};
SG.body=id=>{const m=SG.mods[id],s=SG.st[id],t=SG.tab(id),D=s.data[t.id];
 let h=(s.err?`<p role="alert" style="color:var(--red,#b42318)">${esc(s.err)}</p>`:'')+(s.ok?`<p class="mu" role="status">${esc(s.ok)}</p>`:'')+(s.busy?'<p class="mu">Loading…</p>':'');
 if(t.note)h+=`<p class="mu">${esc(t.note)}</p>`;
 if(t.make)h+=`<div class="tb">${t.make.map((a,j)=>`<button onclick="SG.mk('${id}',${j})">${esc(a.label)}</button>`).join('')}</div>`;
 if(!D)return h;
 for(const k of Object.keys(t.get)){const d=D[k];if(!d)continue;if(d._err){h+=`<p class="mu">${esc((t.titles||{})[k]||SG.hum(k))}: ${esc(d._err)}</p>`;continue}
  const rows=SG.rows(d);if(Object.keys(t.get).length>1)h+=`<h3>${esc((t.titles||{})[k]||SG.hum(k))}</h3>`;
  if(rows)h+=SG.table(id,t,k,rows);else if(d&&typeof d==='object'){h+=SG.kv(d);const sub=Object.keys(d).filter(x=>Array.isArray(d[x])&&d[x].length&&typeof d[x][0]==='object');sub.forEach(x=>{h+=`<h3>${esc(SG.hum(x))}</h3>`+SG.table(id,{cols:{}},x,d[x])})}}
 return h};
SG.lineRow=i=>`<div class="tb sgl"><select class="sgl_p">${(typeof SG._lp==='function'?SG._lp():[]).map(o=>`<option value="${esc(o[0])}">${esc(o[1])}</option>`).join('')}</select><input class="sgl_q" type="number" step="any" min="0" placeholder="Qty" style="max-width:90px"><input class="sgl_d" type="number" step="any" min="0" max="100" placeholder="Disc %" style="max-width:90px"></div>`;
SG.addRow=i=>{document.getElementById('sgf'+i).insertAdjacentHTML('beforeend',SG.lineRow(i))};
SG.form=(title,fields,go,okLabel)=>{window._sgGo=go;(window.inl&&document.getElementById('psv_body')?window.inl:modal)(`<h3>${esc(title)}</h3>${fields.map((f,i)=>f.lines?`<div><b>${esc(f.label)}</b><div id="sgf${i}">${SG._lp=f.lines,SG.lineRow(i)+SG.lineRow(i)}</div><div class="tb"><button class="b2" type="button" onclick="SG.addRow(${i})">Add a line</button></div></div>`:`<label>${esc(f.label)}${f.sel?`<select id="sgf${i}">${(typeof f.sel==='function'?f.sel():f.sel).map(o=>`<option value="${esc(Array.isArray(o)?o[0]:o)}"${String(Array.isArray(o)?o[0]:o)===String(f.val==null?'':f.val)?' selected':''}>${esc(Array.isArray(o)?o[1]:o)}</option>`).join('')}</select>`:f.area?`<textarea id="sgf${i}" rows="8" placeholder="${esc(f.ph||'')}">${esc(f.val==null?'':f.val)}</textarea>`:`<input id="sgf${i}" type="${f.type||'text'}"${f.type==='number'?' step="any"':''} value="${esc(f.val==null?'':f.val)}" placeholder="${esc(f.ph||'')}">`}</label>`).join('')}<div class="tb"><button onclick="SG.formGo(${fields.length})">${esc(okLabel||'Save')}</button><button class="b2" onclick="closeM()">Cancel</button></div>`)};
SG.formGo=n=>{const v=[];for(let i=0;i<n;i++){const e=document.getElementById('sgf'+i);if(e.querySelector&&e.querySelector('.sgl'))v.push([...e.querySelectorAll('.sgl')].map(r=>({p:r.querySelector('.sgl_p').value,q:+r.querySelector('.sgl_q').value,d:+r.querySelector('.sgl_d').value||0})).filter(l=>l.p&&l.q>0));else v.push(e.value.trim())}window._sgGo(v)};
SG.do=async(id,fn,okMsg)=>{const m=SG.mods[id],s=SG.st[id];try{const r=await fn(SG.opts(m));closeM();s.err='';s.ok=typeof okMsg==='function'?okMsg(r):(okMsg||'Done.');await SG.load(id)}catch(e){s.err=e.message;s.ok='';SG.paint(id);toast(e.message)}};
SG.key=()=>'sg-'+Date.now().toString(36)+Math.random().toString(36).slice(2,10);
SG.send=(id,path,body,okMsg,ver)=>SG.do(id,o=>API.post(path,body,Object.assign({idempotencyKey:SG.key()},o,ver?{version:ver}:{})),okMsg);
SG.act=(id,k,i,j)=>{const t=SG.tab(id),row=SG.rows(SG.st[id].data[t.id][k])[i],a=t.row[k][j];
 if(a.fn)return a.fn(row);const run=v=>SG.send(id,a.path(row),a.body?a.body(row,v||[]):{},a.ok,a.version);
 if(a.confirm&&!confirm(a.confirm))return;
 if(a.fields&&a.fields.length)SG.form(a.label,a.fields,run);else run()};
SG.mk=(id,j)=>{const a=SG.tab(id).make[j];if(a.fn)return a.fn();const go=v=>SG.send(id,a.path,a.body(v),a.ok,a.version);if(a.fields.length)SG.form(a.label,a.fields,go);else go([])};

/* staff list from the server (real user ids), used by the people pickers on server screens */
window.STAFF=[];window.staffLoad=async()=>{try{if(typeof API!=='undefined'&&API.configured())window.STAFF=(await API.get('/staff',{version:'erp/v1'})).rows}catch(x){}};
window.staffSel=(roles,first)=>(first?[first]:[]).concat(window.STAFF.filter(u=>!roles||roles.includes(u.role)).map(u=>[u.id,u.name+' ('+u.role+')']));

/* print a server-made document (opens a page the browser can print or save as PDF) and email one through the message queue */
SG.docPrint=async path=>{try{const r=await API.get(path),w=window.open('','_blank');if(!w){toast('Allow pop-ups for this site to print.');return}w.document.write(r.html);w.document.close()}catch(x){toast(x.message)}};
SG.docMail=path=>SG.form('Email this document',[{label:"Send to (leave blank to use the contact's email address)",type:'email',val:''}],async v=>{try{const r=await API.post(path,v[0]?{to:v[0]}:{});closeM();toast(r.note||'Queued.')}catch(x){toast(x.message)}});
