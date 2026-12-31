/* Projects through the server: projects, tasks, time and costs. The server numbers projects, checks who may change what,
   refuses work on closed projects and works out budget health from logged time and costs. */
{const e=encodeURIComponent,rid=r=>r.id||'',D0=()=>new Date().toISOString().slice(0,10),D1=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10),
 users=()=>staffSel(['admin','manager','sales','purchasing','accounts'],['','Me / the project manager']),
 custs=()=>[['','None']].concat(typeof S!=='undefined'?S.partners.filter(x=>x.type==='customer'&&!x.del).map(x=>[x.id,x.name]):[]),
 live=r=>['planning','active','on_hold'].includes(r.status),openP=r=>['planning','active'].includes(r.status);
 window.prjGantt=async id=>{try{const g=await API.get('/projects/'+e(id)+'/gantt',SG.opts(SG.mods.projects));
  if(!g.rows.length){modal('<h3>Timeline</h3><p class="mu">No tasks with dates yet. Add tasks with a start and due date.</p><p><button class="btn" onclick="closeM()">Close</button></p>');return}
  const pc=x=>(x*100/g.days).toFixed(2),bar=r=>`<div style="display:flex;align-items:center;margin:3px 0"><div style="width:30%;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${esc(r.title)}">${esc(r.title)} <span class="mu">${esc(r.owner)}</span></div><div style="position:relative;flex:1;height:18px;background:#f1f1f1;border-radius:4px"><div class="gbar" title="${esc(r.start)} to ${esc(r.due)} · ${esc(r.status)}" style="position:absolute;left:${pc(r.offset)}%;width:${pc(r.span)}%;height:18px;border-radius:4px;background:${r.status==='done'?'#2e9d5b':r.late?'#d64545':'#3b6fd4'}"></div>${g.todayOffset==null?'':`<div style="position:absolute;left:${pc(g.todayOffset)}%;top:-2px;bottom:-2px;width:2px;background:#222"></div>`}</div></div>`;
  modal(`<h3>Timeline · ${esc(g.project.no)} ${esc(g.project.name)}</h3><p class="mu">${esc(g.from)} to ${esc(g.to)} (${g.days} days). Blue: planned, green: done, red: late. The black line is today.</p>${g.rows.map(bar).join('')}<p><button class="btn" onclick="closeM()">Close</button></p>`)}catch(x){toast(x.message)}};
 window.prjOpen=async id=>{try{const r=await API.get('/projects/'+e(id),SG.opts(SG.mods.projects));const p=r.project,s=r.stats;
  const tb=(h,rows)=>`<div class="tw"><table><tr>${h.map(x=>`<th>${esc(x)}</th>`).join('')}</tr>${rows||'<tr><td class="mu" colspan="'+h.length+'">None yet.</td></tr>'}</table></div>`;
  modal(`<h3>${esc(p.no)} · ${esc(p.name)}</h3><p><span class="tag">${esc(p.status)}</span> <b>${esc(s.health)}</b> · ${esc(p.start)} to ${esc(p.due)} · manager ${esc(p.ownerName||'')}</p>
  <p class="mu">Tasks ${esc(s.done)}/${esc(s.tasks)} done (${esc(s.pct)}%) · ${esc(s.overdue)} overdue · ${esc(s.hours)} h logged · labour ${money(s.labour)} + other ${money(s.other)} = <b>${money(s.actual)}</b> of budget ${money(p.budget)} (${esc(s.budgetUsed)}%)</p>
  <h4>Tasks</h4>${tb(['No.','Task','Assigned','Due','Status'],r.tasks.map(t=>`<tr><td>${esc(t.no)}</td><td>${esc(t.title)}</td><td>${esc(t.owner)}</td><td>${esc(t.due)}</td><td>${esc(t.status)}</td></tr>`).join(''))}
  <h4>Time</h4>${tb(['Date','Who','Hours','Cost','Note'],r.time.map(t=>`<tr><td>${esc(t.date)}</td><td>${esc(t.userName)}</td><td>${esc(t.hours)}</td><td class="ra">${money(t.hours*t.rate)}</td><td>${esc(t.note)}</td></tr>`).join(''))}
  <h4>Other costs</h4>${tb(['Date','Amount','For'],r.costs.map(c=>`<tr><td>${esc(c.date)}</td><td class="ra">${money(c.amount)}</td><td>${esc(c.desc)}</td></tr>`).join(''))}
  <div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`,1)}catch(x){toast(x.message)}};
 const P=r=>'/projects/'+e(rid(r));
 SG.reg('projects',{title:'Projects',version:'erp/v1',intro:'Projects, tasks, time and costs are kept on the server. Health is worked out there from logged time and costs against the budget. Closed projects (done or cancelled) cannot be changed.',
 tabs:[
 {id:'pl',label:'Projects',get:{rows:'/projects'},cols:{rows:['no','name','status','health','pct','budgetUsed','due','ownerName']},
  note:'pct = tasks done, budgetUsed = share of budget spent.',
  row:{rows:[{label:'Open',fn:r=>prjOpen(r.id)},{label:'Timeline',fn:r=>prjGantt(r.id)},
   {label:'Start',when:r=>r.status==='planning',path:r=>P(r)+'/status',body:()=>({status:'active'}),ok:'Project started.'},
   {label:'Put on hold',when:r=>r.status==='active',path:r=>P(r)+'/status',body:()=>({status:'on_hold'}),ok:'On hold.'},
   {label:'Resume',when:r=>r.status==='on_hold',path:r=>P(r)+'/status',body:()=>({status:'active'}),ok:'Resumed.'},
   {label:'Mark done',when:r=>r.status==='active',confirm:'Mark this project done? It cannot be reopened.',path:r=>P(r)+'/status',body:()=>({status:'done'}),ok:'Project done.'},
   {label:'Cancel project',when:live,confirm:'Cancel this project? Its open tasks are cancelled too, and it cannot be reopened.',path:r=>P(r)+'/status',body:()=>({status:'cancelled'}),ok:'Project cancelled.'},
   {label:'Add task',when:openP,fields:[{label:'Task'},{label:'Assigned to',sel:users},{label:'Start',type:'date',val:D0()},{label:'Due',type:'date',val:D1(7)},{label:'Priority',sel:[['normal','Normal'],['high','High'],['urgent','Urgent'],['low','Low']]}],path:r=>P(r)+'/tasks',body:(r,v)=>({title:v[0],owner:v[1]||undefined,start:v[2],due:v[3],priority:v[4]||'normal'}),ok:'Task added.'},
   {label:'Log time',when:openP,fields:[{label:'Date',type:'date',val:D0()},{label:'Hours',type:'number',val:1},{label:'What was done'}],path:r=>P(r)+'/time',body:(r,v)=>({date:v[0],hours:+v[1],note:v[2]}),ok:r=>r&&r.overBudget?'Time logged. This project is now over budget.':'Time logged.'},
   {label:'Add cost',when:openP,fields:[{label:'Date',type:'date',val:D0()},{label:'Amount',type:'number'},{label:'What was it for'}],path:r=>P(r)+'/costs',body:(r,v)=>({date:v[0],amount:+v[1],desc:v[2]}),ok:r=>r&&r.overBudget?'Cost added. This project is now over budget.':'Cost added.'},
   {label:'Edit',when:live,fields:[{label:'Budget',type:'number'},{label:'Due',type:'date'}],path:r=>P(r),body:(r,v)=>({budget:v[0]===''?r.budget:+v[0],due:v[1]||r.due}),ok:'Project updated.'}]},
  make:[{label:'New project',path:'/projects',fields:[{label:'Project name'},{label:'Client',sel:custs},{label:'Project manager',sel:users},{label:'Start',type:'date',val:D0()},{label:'Due',type:'date',val:D1(30)},{label:'Budget',type:'number',val:0},{label:'Default hourly cost',type:'number',val:0},{label:'Notes'}],body:v=>({name:v[0],custId:v[1],owner:v[2]||undefined,start:v[3],due:v[4],budget:+v[5]||0,rate:+v[6]||0,notes:v[7],branch:typeof cur==='function'?cur():''}),ok:r=>'Project '+((r&&r.project&&r.project.no)||'')+' created.'}]},
 {id:'tk',label:'My open tasks',get:{rows:'/projects/tasks?mine=1&open=1'},cols:{rows:['no','title','priority','due','status']},
  row:{rows:[{label:'Start',when:r=>r.status==='open',path:r=>'/projects/tasks/'+e(rid(r))+'/status',body:()=>({status:'doing'}),ok:'Task started.'},
   {label:'Done',fields:[{label:'Note (optional)'}],path:r=>'/projects/tasks/'+e(rid(r))+'/status',body:(r,v)=>({status:'done',note:v[0]}),ok:'Task done.'}]}},
 {id:'at',label:'All open tasks',get:{rows:'/projects/tasks?open=1'},cols:{rows:['no','title','priority','due','status']},
  row:{rows:[{label:'Cancel task',confirm:'Cancel this task?',path:r=>'/projects/tasks/'+e(rid(r))+'/status',body:()=>({status:'cancelled'}),ok:'Task cancelled.'}]}}
 ]});
 window.prjSrvPage=()=>{staffLoad();return SG.page('projects')};
}
