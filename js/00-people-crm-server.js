/* CRM through the server: leads, pipeline, contact history, winning a lead into a customer record, customer overview.
   The server numbers leads, checks who may change a lead, refuses duplicates and makes (or links) the customer when a lead is won. */
{const e=encodeURIComponent,rid=r=>r.id||'',STG=['new','contacted','qualified','proposal','won','lost'],
 open=r=>!['won','lost'].includes(r.stage),
 owners=()=>(typeof S!=='undefined'&&S.users?S.users.filter(u=>!u.off&&!u.del).map(u=>[u.id,u.name||u.username||u.id]):[]),
 KIND=['call','email','visit','whatsapp','note'],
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
   {label:'Reassign',when:open,fields:[{label:'New owner',sel:owners}],path:r=>'/crm/leads/'+e(rid(r))+'/assign',body:(r,v)=>({owner:v[0]}),ok:'Lead reassigned.'}]}},
 {id:'cu',label:'Customers',get:{rows:'/crm/customers'},cols:{rows:['name','phone','email','orders','total','last','contacts']},
  note:'Orders and totals come from till sales and invoices. Log a call or visit to keep a history.',
  row:{rows:[{label:'Log contact',fields:[{label:'Type',sel:KIND},{label:'What was discussed'},{label:'Follow-up date',type:'date'}],path:r=>'/crm/customers/'+e(rid(r))+'/contacts',body:(r,v)=>({kind:v[0],text:v[1],next:v[2],branch:typeof cur==='function'?cur():''}),ok:'Contact logged.'}]}}
 ]});
 window.crmSrvPage=()=>SG.page('crm');
}
