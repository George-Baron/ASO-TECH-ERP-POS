/* Helpdesk through the server: the server sets each deadline from the priority, owns every status change,
   requires a note to solve a ticket, and keeps closed tickets final. */
{const e=encodeURIComponent,rid=r=>r.id||'',
 users=()=>staffSel(['admin','manager','sales'],['','(nobody)']),
 custs=()=>[['','(not a customer on file)']].concat(typeof S!=='undefined'?S.partners.filter(x=>x.type!=='vendor'&&!x.del).map(x=>[x.id,x.name]):[]),
 PRI=[['low','Low'],['normal','Normal'],['high','High'],['urgent','Urgent']],T=r=>'/helpdesk/tickets/'+e(rid(r)),isOpen=r=>!['solved','closed'].includes(r.status),
 left=r=>r.status==='solved'||r.status==='closed'?(r.late?'Solved late':'Solved in time'):(r.late?Math.abs(Math.round(r.leftHours*10)/10)+' h overdue':Math.round(r.leftHours*10)/10+' h left'),
 cols=['no','title','customer','priority','status','assignedTo','deadline'],
 mark=x=>({rows:x.rows.map(r=>Object.assign({},r,{deadline:left(r)}))}),
 acts=[{label:'Open',fn:r=>tkOpen(r.id)},
  {label:'Start',when:r=>r.status==='new',path:r=>T(r)+'/status',body:()=>({status:'open'}),ok:'In progress.'},
  {label:'Waiting for customer',when:r=>['new','open'].includes(r.status),path:r=>T(r)+'/status',body:()=>({status:'pending'}),ok:'Waiting for customer.'},
  {label:'Solve',when:isOpen,fields:[{label:'What was done to solve it'}],path:r=>T(r)+'/status',body:(r,v)=>({status:'solved',note:v[0]}),ok:'Solved.'},
  {label:'Reopen',when:r=>r.status==='solved',fields:[{label:'Why'}],path:r=>T(r)+'/status',body:(r,v)=>({status:'open',note:v[0]}),ok:'Reopened.'},
  {label:'Close',when:r=>r.status==='solved',confirm:'Close this ticket? It is final.',path:r=>T(r)+'/status',body:()=>({status:'closed'}),ok:'Closed.'},
  {label:'Assign',when:isOpen,fields:[{label:'Assign to',sel:users}],path:r=>T(r)+'/assign',body:(r,v)=>({asg:v[0]}),ok:'Assigned.'},
  {label:'Priority',when:isOpen,fields:[{label:'Priority',sel:PRI}],path:r=>T(r)+'/priority',body:(r,v)=>({priority:v[0]}),ok:'Priority changed; the deadline is recalculated.'},
  {label:'Email customer',when:r=>r.status!=='closed',fields:[{label:'Message',area:true},{label:'Send to (blank = the customer\'s email address)',type:'email'}],path:r=>T(r)+'/email',body:(r,v)=>({message:v[0],to:v[1]||undefined}),ok:r=>(r&&r.note)||'Queued.'},
  {label:'Add note',when:r=>r.status!=='closed',fields:[{label:'Note'}],path:r=>T(r)+'/note',body:(r,v)=>({text:v[0]}),ok:'Note added.'}];
 window.tkOpen=async id=>{try{const r=await API.get('/helpdesk/tickets/'+e(id),SG.opts(SG.mods.helpdesk)),t=r.ticket;
  modal(`<h3>${esc(t.no)} · ${esc(t.title)}</h3><p><span class="tag">${esc(t.status)}</span> ${esc(t.priority)} priority${t.ref?' · ref '+esc(t.ref):''}</p>${t.descr?`<p>${esc(t.descr)}</p>`:''}<div class="tw"><table>${t.notes.slice().reverse().map(n=>`<tr><td class="mu" style="white-space:nowrap">${esc(new Date(n.t).toLocaleString())}</td><td><b>${esc(n.by)}</b>: ${esc(n.txt)}</td></tr>`).join('')}</table></div><div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`,1)}catch(x){toast(x.message)}};
 const tab=(id,label,f)=>({id,label,get:{rows:'/helpdesk/tickets?filter='+f},cols:{rows:cols},post:{rows:mark},row:{rows:acts}});
 SG.reg('helpdesk',{title:'Helpdesk',version:'erp/v1',intro:'Deadlines are set by the server from the priority. A ticket needs a note to be solved, only a manager can close it, and a closed ticket is final.',
 tabs:[Object.assign(tab('op','Open','open'),{make:[{label:'New ticket',path:'/helpdesk/tickets',fields:[{label:'Subject'},{label:'What happened'},{label:'Customer',sel:custs},{label:'Sale, invoice or delivery number (optional)'},{label:'Priority',sel:PRI,val:'normal'},{label:'Assign to',sel:users}],body:v=>({title:v[0],descr:v[1],custId:v[2],ref:v[3],priority:v[4]||'normal',asg:v[5],branch:typeof cur==='function'?cur():''}),ok:r=>'Ticket '+((r&&r.ticket&&r.ticket.no)||'')+' opened.'}]}),
  tab('mi','Mine','mine'),tab('la','Overdue','late'),tab('so','Solved','solved'),tab('al','All',''),
  {id:'rp',label:'Service report',get:{sum:'/helpdesk/report'},post:{sum:x=>({total:x.total,open:x.open,overdue:x.overdue,unassigned:x.unassigned,solved:x.solved,solvedInTime:x.solvedInTimePct==null?'n/a':x.solvedInTimePct+'%',avgHoursToSolve:x.avgHoursToSolve==null?'n/a':x.avgHoursToSolve,urgentOpen:x.byPriority.urgent.open,highOpen:x.byPriority.high.open})},titles:{sum:'Service levels'},
   make:[{label:'Change deadlines (managers)',fields:[{label:'Low (hours)',type:'number',val:72},{label:'Normal (hours)',type:'number',val:24},{label:'High (hours)',type:'number',val:8},{label:'Urgent (hours)',type:'number',val:2}],path:'/helpdesk/sla',body:v=>({low:+v[0],normal:+v[1],high:+v[2],urgent:+v[3]}),ok:'Deadlines saved for new tickets.'}]}
 ]});
 window.deskSrvPage=()=>{staffLoad();return SG.page('helpdesk')};
}
