/* Inbox: approvals waiting for me, my own requests, and in-app notifications. Everything shown comes from the server; decisions are made there. */
let INB={tab:'wait',rows:null,notes:null,err:'',busy:false,count:0};
const INB_ST={pending:'Waiting',approved:'Approved',rejected:'Rejected',cancelled:'Cancelled',expired:'Expired'};
function inbAge(t){const m=Math.max(0,Math.round((Date.now()-new Date(t).getTime())/60000));return m<60?m+' min':m<1440?Math.round(m/60)+' h':Math.round(m/1440)+' d'}
async function inbLoad(){
 if(!(typeof API!=='undefined'&&API.configured())){INB.rows={wait:[],mine:[]};INB.notes=[];INB.err='The server address is not set in config.js, so approvals are not available on this device.';return inbPaint()}
 INB.busy=true;INB.err='';
 try{
  const [w,m,n]=await Promise.all([API.approvals({mine:'pending'}),API.approvals({requested:'1'}),API.notifications()]);
  INB.rows={wait:w.rows,mine:m.rows};INB.notes=n.rows;INB.count=n.rows.filter(x=>!x.read_at).length;
 }catch(e){INB.err=e.code==='SESSION_EXPIRED'?'Your session has ended. Sign in again.':'Could not reach the server: '+e.message;if(!INB.rows){INB.rows={wait:[],mine:[]};INB.notes=[]}}
 INB.busy=false;inbPaint();
}
function inbPaint(){const el=document.getElementById('inb_body');if(el)el.innerHTML=inbBody();const t=document.getElementById('inb_tabs');if(t)t.innerHTML=inbTabs()}
function inbTabs(){const r=INB.rows||{wait:[],mine:[]};return [['wait','Waiting for me',r.wait.length],['mine','My requests',r.mine.length],['notes','Notifications',INB.count]].map(t=>`<button class="${INB.tab===t[0]?'on':''}" onclick="INB.tab='${t[0]}';inbPaint()">${t[1]}${t[2]?' ('+t[2]+')':''}</button>`).join('')}
function inbBody(){
 const err=INB.err?`<p class="mu" role="alert" style="color:var(--red,#b42318)">${esc(INB.err)}</p>`:'';
 if(!INB.rows)return '<p class="mu">Loading…</p>';
 if(INB.tab==='notes'){const L=INB.notes||[];
  return err+(L.length?`<div class="tb"><button class="b2" onclick="inbReadAll()">Mark all as read</button></div><div class="pn">${L.map(n=>`<div style="padding:8px 0;border-bottom:1px solid var(--ln);${n.read_at?'opacity:.6':''}"><b>${esc(n.title)}</b>${n.read_at?'':' <span class="pill">new</span>'}<div class="mu">${esc(n.body||'')} · ${inbAge(n.created_at)} ago ${n.request_id?`<a href="#" onclick="inbOpen('${esc(n.request_id)}');return false">Open</a>`:''}</div></div>`).join('')}</div>`:'<p class="mu">No notifications.</p>')}
 const L=INB.rows[INB.tab]||[];
 if(!L.length)return err+`<p class="mu">${INB.tab==='wait'?'Nothing is waiting for your decision.':'You have not sent anything for approval.'}</p>`;
 return err+`<div class="tw pn"><table><tr><th>What</th><th>Module</th><th>Amount</th><th>From</th><th>Status</th><th>Age</th></tr>${L.map(r=>`<tr onclick="inbOpen('${esc(r.id)}')" style="cursor:pointer"><td><b>${esc(r.entity)}</b> ${esc(r.record_id)}${r.version>1?' (v'+r.version+')':''}</td><td>${esc(r.module)}</td><td>${esc(r.amount)}</td><td>${esc(r.requested_by_name||'')}</td><td>${esc(INB_ST[r.status]||r.status)}${r.status==='pending'?' · level '+esc(r.current_level):''}</td><td>${inbAge(r.created_at)}</td></tr>`).join('')}</table></div>`}
function inboxPage(){
 if(!INB.rows&&!INB.busy)setTimeout(inbLoad,0);
 return `<h2>Inbox</h2><p class="mu">Requests that need your decision, requests you sent, and notices. Decisions are checked and recorded on the server.</p><div class="tb"><button class="b2" onclick="INB.rows=null;INB.err='';inbPaint();inbLoad()">Refresh</button></div><div class="tabs" id="inb_tabs">${inbTabs()}</div><div id="inb_body">${inbBody()}</div>`}
async function inbOpen(id){
 try{
  const d=await API.approval(id),r=d.request,steps=d.steps;
  const lv=[...new Set(steps.map(s=>s.level))];
  modal(`<h3>${esc(r.entity)} ${esc(r.record_id)} <small class="mu">${esc(INB_ST[r.status]||r.status)}</small></h3>
   <p class="mu">${esc(r.module)} · amount <b>${esc(r.amount)}</b> · from ${esc(r.requested_by_name||'')} · version ${esc(r.version)}${r.reason?' · '+esc(r.reason):''}</p>
   <p class="mu">Approval levels: ${lv.map(l=>`<b${l===r.current_level&&r.status==='pending'?' style="text-decoration:underline"':''}>${l}</b>: ${steps.filter(s=>s.level===l).map(s=>esc(s.role)+(s.required>1?' ×'+s.required:'')).join(' + ')}`).join(' → ')}</p>
   <div class="pn" style="max-height:200px;overflow:auto">${d.history.map(h=>`<div class="mu" style="padding:3px 0">${new Date(h.at).toLocaleString()} · <b>${esc(h.action)}</b> ${esc(h.user_name||'system')}${h.role?' ('+esc(h.role)+')':''}${h.on_behalf_of?' for a delegator':''}${h.comment?' — '+esc(h.comment):''}</div>`).join('')}</div>
   ${d.can_decide?`<label>Comment (needed to reject)<textarea id="inb_c" rows="2" style="width:100%"></textarea></label><div class="tb"><button onclick="inbDecide('${esc(id)}','approve')">Approve</button><button class="b2" onclick="inbDecide('${esc(id)}','reject')">Reject</button><button class="b2" onclick="closeM()">Close</button></div>`
   :`<div class="tb">${r.status==='pending'?`<button class="b2" onclick="inbCancel('${esc(id)}')">Cancel request</button>`:''}${['rejected','expired','cancelled'].includes(r.status)?`<button onclick="inbResubmit('${esc(id)}')">Resubmit</button>`:''}<button class="b2" onclick="closeM()">Close</button></div>`}`);
 }catch(e){toast(e.message)}
}
async function inbAct(fn){try{await fn();closeM();INB.rows=null;await inbLoad()}catch(e){toast(e.message+(e.requestId?' (request '+e.requestId+')':''))}}
function inbDecide(id,d){const c=(document.getElementById('inb_c')||{}).value||'';if(d==='reject'&&!c.trim())return toast('Write a reason to reject.');inbAct(()=>API.approvalDecide(id,d,c))}
function inbCancel(id){inbAct(()=>API.approvalCancel(id,''))}
function inbResubmit(id){inbAct(()=>API.approvalResubmit(id,{}))}
async function inbReadAll(){try{await API.notifRead({all:true});INB.notes.forEach(n=>n.read_at=n.read_at||new Date().toISOString());INB.count=0;inbPaint()}catch(e){toast(e.message)}}
