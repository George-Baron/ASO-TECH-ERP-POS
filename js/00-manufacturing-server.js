/* Manufacturing: orders, bills of materials, routings, planning (schedule, MRP), shop floor, quality, maintenance and reports, all through the manufacturing server.
   Stock for materials and finished goods moves through the one stock ledger; the server checks every rule. */
{const rid=r=>r.id||r.no||'',e=encodeURIComponent,D0=()=>new Date().toISOString().slice(0,10),D1=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10),
 prods=()=>(typeof S!=='undefined'?S.products.filter(p=>!p.del).slice(0,1500).map(p=>[p.id,p.name+(p.sku?' · '+p.sku:'')]):[]);
 SG.reg('mf',{title:'Manufacturing',version:'mfg/v1',intro:'Production orders, recipes and plans are checked on the manufacturing server for the branch you are in. Material and finished-goods stock use the same stock ledger as the warehouse.',
 tabs:[
 {id:'db',label:'Overview',get:{dash:'/dashboard',alerts:'/alerts'},titles:{dash:'Factory today',alerts:'Alerts'}},
 {id:'or',label:'Production orders',get:{orders:'/orders'},
  row:{orders:[
   {label:'Release',when:r=>r.status==='draft'||r.status==='planned',path:r=>'/orders/'+e(rid(r))+'/release',ok:'Order released.'},
   {label:'Finish',when:r=>r.status==='released'||r.status==='in_progress'||r.status==='progress',path:r=>'/orders/'+e(rid(r))+'/complete',ok:'Order completed.',confirm:'Mark this order completed?'},
   {label:'Close',when:r=>r.status==='completed',fields:[{label:'Note (optional)'}],path:r=>'/orders/'+e(rid(r))+'/close',body:(r,v)=>({note:v[0]}),ok:'Order closed.'},
   {label:'Cancel',when:r=>!['completed','closed','cancelled'].includes(r.status),fields:[{label:'Reason'}],path:r=>'/orders/'+e(rid(r))+'/cancel',body:(r,v)=>({reason:v[0]}),ok:'Order cancelled.'}]},
  make:[{label:'New production order',path:'/orders',fields:[{label:'Product',sel:prods},{label:'Quantity',type:'number'},{label:'Due date',type:'date',val:D1(7)}],body:v=>({product:v[0],qty:+v[1],due:v[2]}),ok:'Order created.'}]},
 {id:'en',label:'Recipes & routings',get:{boms:'/boms',routings:'/routings',prods:'/products'},titles:{boms:'Bills of materials',routings:'Routings',prods:'Products made here'},
  note:'A recipe is used for orders only after it has components, is submitted, and a different person approves it. Changes after approval make a new draft version.',
  post:{boms:rs=>rs.map(b=>{const v=(b.versions||[]).slice(-1)[0]||{};return Object.assign({},b,{vid:v.id,vno:v.ver,vstatus:v.status,maker:v.maker})})},
  cols:{boms:['no','name','product_id','vno','vstatus','maker']},
  row:{boms:[
   {label:'Components',when:r=>r.vstatus==='draft',fields:[{label:'Component',sel:prods},{label:'Quantity per batch',type:'number',val:1},{label:'Batch makes',type:'number',val:1}],path:r=>'/boms/versions/'+e(r.vid)+'/save',body:(r,v)=>({head:{out_qty:+v[2]||1},lines:[{component:v[0],qty:+v[1]}]}),ok:'Components saved.'},
   {label:'Submit',when:r=>r.vstatus==='draft',path:r=>'/boms/versions/'+e(r.vid)+'/submit',ok:'Submitted for approval.'},
   {label:'Approve',when:r=>r.vstatus==='submitted',path:r=>'/boms/versions/'+e(r.vid)+'/approve',ok:'Approved.',confirm:'Approve this recipe? The person who made it cannot approve it.'},
   {label:'Reject',when:r=>r.vstatus==='submitted',fields:[{label:'Reason'}],path:r=>'/boms/versions/'+e(r.vid)+'/reject',body:(r,v)=>({comment:v[0]}),ok:'Rejected.'},
   {label:'New draft',when:r=>r.vstatus==='approved',path:r=>'/boms/'+e(r.id)+'/draft',ok:'New draft version made.'}]},
  make:[{label:'New bill of materials',path:'/boms',fields:[{label:'Product',sel:prods},{label:'Name'}],body:v=>({product:v[0],name:v[1]}),ok:'Bill of materials created. Open it to add components.'},
        {label:'Bring in old recipes',path:'/boms/import',fields:[],body:()=>({}),ok:'Old recipes brought in.'}]},
 {id:'pl',label:'Planning',get:{mps:'/mps',mrp:'/mrp',cap:()=>'/capacity?from='+D0()+'&to='+D1(30)},titles:{mps:'Master schedules',mrp:'Material planning runs',cap:'Capacity, next 30 days'},
  make:[{label:'New master schedule',path:'/mps',fields:[{label:'Name'}],body:v=>({name:v[0]}),ok:'Schedule created.'},{label:'Run material planning',path:'/mrp/run',fields:[{label:'Look ahead (days)',type:'number',val:30}],body:v=>({horizon_days:+v[0]||30}),ok:'Planning run finished.'}]},
 {id:'fl',label:'Shop floor',get:{wip:'/wip',down:'/downtime'},titles:{wip:'Work in progress',down:'Machine downtime'},
  row:{down:[{label:'End',when:r=>!r.ended_at&&!r.end,path:r=>'/downtime/'+e(rid(r))+'/end',ok:'Downtime ended.'}]},
  make:[{label:'Start downtime',path:'/downtime/start',fields:[{label:'Work centre'},{label:'Reason'}],body:v=>({workcentre:v[0],reason:v[1]}),ok:'Downtime started.'}]},
 {id:'qc',label:'Quality',get:{plans:'/quality/plans',insp:'/quality/inspections',ncrs:'/quality/ncrs',capas:'/quality/capas'},titles:{plans:'Quality plans',insp:'Inspections',ncrs:'Non-conformances',capas:'Corrective actions'}},
 {id:'mt',label:'Maintenance',get:{due:'/maintenance/due?ahead=14'},titles:{due:'Maintenance due in 14 days'},
  make:[{label:'Report a breakdown',path:'/maintenance',fields:[{label:'Machine'},{label:'What happened'}],body:v=>({machine:v[0],note:v[1]}),ok:'Breakdown reported.'}]},
 {id:'rp',label:'Reports',get:{list:'/reports',control:'/control',var:()=>'/variance?from='+D1(-30)+'&to='+D0()},titles:{list:'Available reports',control:'Control tower',var:'Cost variance, last 30 days'}}
 ]});}
function mfPage(){return SG.page('mf')}
