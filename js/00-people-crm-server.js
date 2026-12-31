/* CRM through the server: leads, pipeline, contact history, winning a lead into a customer record, customer overview.
   The server numbers leads, checks who may change a lead, refuses duplicates and makes (or links) the customer when a lead is won. */
{const e=encodeURIComponent,rid=r=>r.id||'',STG=['new','contacted','qualified','proposal','won','lost'],
 open=r=>!['won','lost'].includes(r.stage),
 owners=()=>(typeof S!=='undefined'&&S.users?S.users.filter(u=>!u.off&&!u.del).map(u=>[u.id,u.name||u.username||u.id]):[]),
 KIND=['call','email','visit','whatsapp','note'],
 dl=async path=>{try{const r=await API.get(path),a=document.createElement('a');a.href=URL.createObjectURL(new Blob([r.csv],{type:'text/csv'}));a.download=r.filename;document.body.appendChild(a);a.click();a.remove()}catch(x){toast(x.message)}},
 csvRows=t=>t.split(/\r?\n/).map(l=>l.trim()).filter(l=>l).map(l=>{const o=[];l.replace(/("([^"]|"")*"|[^,\t]*)([,\t]|$)/g,(m,a)=>{if(m!=='')o.push(a.replace(/^"|"$/g,'').replace(/""/g,'"'));return ''});return o}),
 impLeads=()=>SG.form('Import leads',[{label:'One lead per line: name, company, phone, email, source, expected value',area:true,ph:'Ada Obi,Ada Ltd,0801,ada@example.com,fair,5000'},{label:'What to do',sel:[['check','Check only, save nothing'],['save','Check and save']],val:'check'}],v=>{const rows=csvRows(v[0]).filter(c=>!/^name$/i.test(c[0])).map(c=>({name:c[0],company:c[1],phone:c[2],email:c[3],source:c[4],value:c[5]}));SG.do('crm',o=>API.post('/crm/leads/import',{rows,branch:typeof cur==='function'?cur():'',commit:v[1]==='save'},o),r=>(r.committed?'Saved: ':'Checked: ')+r.added+' new, '+r.skipped+' skipped, '+r.errors+' with errors. '+r.note+(r.results.filter(x=>x.status==='error').slice(0,3).map(x=>' [row '+x.row+': '+x.error+']').join('')))}),
 D1=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10);
 SG.reg('crm',{title:'CRM',version:'erp/v1',intro:'Leads and customers are kept on the server. Each lead gets a server number, only its owner or a manager can change it, and winning a lead creates the customer once (or links one that already exists).',
 tabs:[
 {id:'pi',label:'Pipeline',get:{st:'/crm/pipeline',od:'/crm/pipeline'},
  post:{st:p=>({rows:STG.map(s=>({stage:s,count:p.stages[s].count,value:p.stages[s].value,weight:p.weights[s]+'%'})),openValue:p.openValue,forecast:p.forecast,winRate:p.winRate==null?'n/a':p.winRate+'%'}),od:p=>({rows:p.overdue})},
  titles:{st:'Where the leads are',od:'Follow-ups that are overdue'},cols:{st:['stage','count','value','weight'],od:['no','name','next','ownerName']},
  note:'Forecast weights: new 10%, contacted 25%, qualified 50%, proposal 75%. Winning a lead is final; so is marking it lost.',
  make:[{label:'New lead',path:'/crm/leads',fields:[{label:'Contact name'},{label:'Company'},{label:'Phone'},{label:'Email'},{label:'Source (referral, walk-in, social...)'},{label:'Expected value',type:'number'},{label:'Next follow-up',type:'date',val:D1(2)}],body:v=>({name:v[0],company:v[1],phone:v[2],email:v[3],source:v[4],value:+v[5]||0,next:v[6]}),ok:r=>'Lead '+((r&&r.lead&&r.lead.no)||'')+' saved.'}]},
 {id:'ld',label:'All leads',get:{rows:'/crm/leads'},cols:{rows:['no','name','company','stage','value','next','ownerName']},
  row:{rows:[
   {label:'Log contact',when:open,fields:[{label:'Type',sel:KIND},{label:'What was discussed'},{label:'Next follow-up',type:'date'}],path:r=>'/crm/leads/'+e(rid(r))+'/contact',body:(r,v)=>({kind:v[0],text:v[1],next:v[2]}),ok:'Contact logged.'},
   {label:'Move to…',when:open,fields:[{label:'Stage',sel:['new','contacted','qualified','proposal']}],path:r=>'/crm/leads/'+e(rid(r))+'/stage',body:(r,v)=>({stage:v[0]}),ok:'Stage changed.'},
   {label:'Mark won',when:open,confirm:'Mark this lead as won? This creates the customer record and cannot be undone.',path:r=>'/crm/leads/'+e(rid(r))+'/stage',body:r=>({stage:'won',confirmZero:!(r.value>0)}),ok:r=>'Won. Customer: '+((r&&r.customer&&r.customer.name)||'')+(r&&r.customer&&r.customer.existing?' (already existed)':' (created)')+'.'},
   {label:'Mark lost',when:open,fields:[{label:'Why was it lost?'}],path:r=>'/crm/leads/'+e(rid(r))+'/stage',body:(r,v)=>({stage:'lost',reason:v[0]}),ok:'Marked lost.'},
   {label:'Edit',when:open,fields:[{label:'Expected value',type:'number'},{label:'Next follow-up',type:'date'}],path:r=>'/crm/leads/'+e(rid(r)),body:(r,v)=>({value:+v[0]||0,next:v[1]}),ok:'Lead updated.'},
   {label:'Reassign',when:open,fields:[{label:'New owner',sel:owners}],path:r=>'/crm/leads/'+e(rid(r))+'/assign',body:(r,v)=>({owner:v[0]}),ok:'Lead reassigned.'},
   {label:'Add task',when:open,fields:[{label:'What to do'},{label:'Due date',type:'date',val:D1(2)}],path:()=>'/crm/tasks',body:(r,v)=>({lead:r.id,title:v[0],due:v[1]}),ok:'Task added.'}]},
  make:[{label:'Import leads',fn:impLeads},{label:'Download leads',fn:()=>dl('/crm/leads/export')}]},
 {id:'tk',label:'Follow-up tasks',get:{rows:'/crm/tasks'},cols:{rows:['title','who','due','ownerName','status','overdue']},
  note:'Tasks due before today and still open show overdue. Sales staff see their own tasks; managers see everyone\'s.',
  row:{rows:[{label:'Done',when:r=>r.status==='open',fields:[{label:'Result'}],path:r=>'/crm/tasks/'+e(rid(r))+'/done',body:(r,v)=>({result:v[0]}),ok:'Task done.'},{label:'Move date',when:r=>r.status==='open',fields:[{label:'New due date',type:'date',val:D1(1)}],path:r=>'/crm/tasks/'+e(rid(r))+'/move',body:(r,v)=>({due:v[0]}),ok:'Date changed.'},{label:'Cancel',when:r=>r.status==='open',confirm:'Cancel this task?',path:r=>'/crm/tasks/'+e(rid(r))+'/cancel',body:()=>({}),ok:'Cancelled.'},{label:'Reopen',when:r=>r.status!=='open',path:r=>'/crm/tasks/'+e(rid(r))+'/reopen',body:()=>({}),ok:'Reopened.'}]}},
 {id:'cu',label:'Customers',get:{rows:'/crm/customers'},make:[{label:'Download customers',fn:()=>dl('/crm/customers/export')}],cols:{rows:['name','phone','email','orders','total','last','contacts']},
  note:'Orders and totals come from till sales and invoices. Log a call or visit to keep a history.',
  row:{rows:[{label:'Log contact',fields:[{label:'Type',sel:KIND},{label:'What was discussed'},{label:'Follow-up date',type:'date'}],path:r=>'/crm/customers/'+e(rid(r))+'/contacts',body:(r,v)=>({kind:v[0],text:v[1],next:v[2],branch:typeof cur==='function'?cur():''}),ok:'Contact logged.'},{label:'Add task',fields:[{label:'What to do'},{label:'Due date',type:'date',val:D1(2)}],path:()=>'/crm/tasks',body:(r,v)=>({partner:r.id,title:v[0],due:v[1],branch:typeof cur==='function'?cur():''}),ok:'Task added.'}]}}
 ]});
 window.crmSrvPage=()=>SG.page('crm');
}
