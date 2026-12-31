/* Manufacturing: orders, bills of materials, routings, planning (schedule, MRP), shop floor, quality, maintenance and reports, all through the manufacturing server.
   Stock for materials and finished goods moves through the one stock ledger; the server checks every rule. */
{const rid=r=>r.id||r.no||'',e=encodeURIComponent,D0=()=>new Date().toISOString().slice(0,10),D1=n=>new Date(Date.now()+n*864e5).toISOString().slice(0,10),
 prods=()=>(typeof S!=='undefined'?S.products.filter(p=>!p.del).slice(0,1500).map(p=>[p.id,p.name+(p.sku?' · '+p.sku:'')]):[]);
 wcs=async()=>{const r=await API.get('/workcentres',{version:'mfg/v1',branch:cur()});return Array.isArray(r)?r:(r.rows||[])},
 num=x=>+x||0,
 parseOps=(t,wc)=>t.split(/\r?\n/).map(l=>l.trim()).filter(l=>l).map(l=>{const c=l.split(/[,\t]/).map(x=>x.trim()),w=wc.find(k=>k.code.toLowerCase()===(c[2]||'').toLowerCase()||k.id===c[2]);if(!w)throw new Error('Work centre "'+(c[2]||'')+'" not found. Use its code.');return{seq:+c[0]||undefined,name:c[1],workcentre_id:w.id,setup_min:num(c[3]),run_min:num(c[4]),wait_min:num(c[5]),transfer_min:num(c[6]),labour_count:+c[7]||1,inspection:/^(y|yes|true|1)$/i.test(c[8]||'')}}),
 editOps=async r=>{let g,wc;try{[g,wc]=await Promise.all([API.get('/routings/versions/'+e(r.vid),{version:'mfg/v1',branch:cur()}),wcs()])}catch(x){toast(x.message);return}
  const curTxt=(g.ops||[]).map(o=>[o.seq,o.name,(wc.find(k=>k.id===o.workcentre_id)||{}).code||o.workcentre_id,o.setup_min,o.run_min,o.wait_min,o.transfer_min,o.labour_count,o.inspection?'yes':'no'].join(',')).join('\n');
  SG.form('Operations for routing '+r.no,[{label:'One step per line: sequence, name, work centre code, setup min, run min, wait min, move min, people, inspection (yes/no). Available work centres: '+wc.map(k=>k.code).join(', '),area:true,val:curTxt,ph:'10,Mix,MIX-1,15,30,0,5,2,no'}],v=>{let ops;try{ops=parseOps(v[0],wc)}catch(x){toast(x.message);return}SG.send('mf','/routings/versions/'+e(r.vid)+'/save',{ops},'Operations saved.')})},
 editMps=async r=>{let g;try{g=await API.get('/mps/'+e(r.id),{version:'mfg/v1',branch:cur()})}catch(x){toast(x.message);return}
  const curTxt=(g.lines||[]).map(l=>[l.product_id,l.qty,String(l.due).slice(0,10),l.note||''].join(',')).join('\n');
  SG.form('Planning lines for '+(r.name||r.no||'schedule'),[{label:'One line per row: product id, quantity, due date (YYYY-MM-DD), note. Due dates cannot be in the past.',area:true,val:curTxt,ph:'P_100,50,'+D1(14)+',Weekly batch'}],v=>{const lines=v[0].split(/\r?\n/).map(l=>l.trim()).filter(l=>l).map(l=>{const c=l.split(',').map(x=>x.trim());return{product:c[0],qty:+c[1],due:c[2],note:c.slice(3).join(',')||undefined}});SG.send('mf','/mps/'+e(r.id)+'/save',{lines},'Planning lines saved.')})},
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
  post:{routings:rs=>rs.map(b=>{const v=(b.versions||[]).slice(-1)[0]||{};return Object.assign({},b,{vid:v.id,vno:v.ver,vstatus:v.status,maker:v.maker})}),boms:rs=>rs.map(b=>{const v=(b.versions||[]).slice(-1)[0]||{};return Object.assign({},b,{vid:v.id,vno:v.ver,vstatus:v.status,maker:v.maker})})},
  cols:{boms:['no','name','product_id','vno','vstatus','maker'],routings:['no','name','product_id','vno','vstatus','maker']},
  row:{routings:[
   {label:'Operations',when:r=>r.vstatus==='draft',fn:editOps},
   {label:'Submit',when:r=>r.vstatus==='draft',path:r=>'/routings/versions/'+e(r.vid)+'/submit',ok:'Submitted for approval.'},
   {label:'Approve',when:r=>r.vstatus==='submitted',path:r=>'/routings/versions/'+e(r.vid)+'/approve',ok:'Approved.',confirm:'Approve this routing? The person who made it cannot approve it.'},
   {label:'Reject',when:r=>r.vstatus==='submitted',fields:[{label:'Reason'}],path:r=>'/routings/versions/'+e(r.vid)+'/reject',body:(r,v)=>({comment:v[0]}),ok:'Rejected.'},
   {label:'New draft',when:r=>r.vstatus==='approved',path:r=>'/routings/'+e(r.id)+'/draft',ok:'New draft version made.'}],
  boms:[
   {label:'Components',when:r=>r.vstatus==='draft',fields:[{label:'Component',sel:prods},{label:'Quantity per batch',type:'number',val:1},{label:'Batch makes',type:'number',val:1}],path:r=>'/boms/versions/'+e(r.vid)+'/save',body:(r,v)=>({head:{out_qty:+v[2]||1},lines:[{component:v[0],qty:+v[1]}]}),ok:'Components saved.'},
   {label:'Submit',when:r=>r.vstatus==='draft',path:r=>'/boms/versions/'+e(r.vid)+'/submit',ok:'Submitted for approval.'},
   {label:'Approve',when:r=>r.vstatus==='submitted',path:r=>'/boms/versions/'+e(r.vid)+'/approve',ok:'Approved.',confirm:'Approve this recipe? The person who made it cannot approve it.'},
   {label:'Reject',when:r=>r.vstatus==='submitted',fields:[{label:'Reason'}],path:r=>'/boms/versions/'+e(r.vid)+'/reject',body:(r,v)=>({comment:v[0]}),ok:'Rejected.'},
   {label:'New draft',when:r=>r.vstatus==='approved',path:r=>'/boms/'+e(r.id)+'/draft',ok:'New draft version made.'}]},
  make:[{label:'New routing',path:'/routings',fields:[{label:'Product',sel:prods},{label:'Name'}],body:v=>({product:v[0],name:v[1]}),ok:'Routing created. Open it to add operations.'},
        {label:'New bill of materials',path:'/boms',fields:[{label:'Product',sel:prods},{label:'Name'}],body:v=>({product:v[0],name:v[1]}),ok:'Bill of materials created. Open it to add components.'},
        {label:'Bring in old recipes',path:'/boms/import',fields:[],body:()=>({}),ok:'Old recipes brought in.'}]},
 {id:'pl',label:'Planning',get:{mps:'/mps',mrp:'/mrp',cap:()=>'/capacity?from='+D0()+'&to='+D1(30)},
  cols:{mps:['no','name','status','line_count']},
  row:{mps:[{label:'Lines',when:r=>r.status==='draft',fn:editMps},{label:'Submit',when:r=>r.status==='draft',path:r=>'/mps/'+e(r.id)+'/submit',ok:'Submitted for approval.'},{label:'Approve',when:r=>r.status==='submitted',path:r=>'/mps/'+e(r.id)+'/approve',ok:'Approved.',confirm:'Approve this schedule? The person who made it cannot approve it.'},{label:'Reject',when:r=>r.status==='submitted',fields:[{label:'Reason'}],path:r=>'/mps/'+e(r.id)+'/reject',body:(r,v)=>({comment:v[0]}),ok:'Rejected.'}]},titles:{mps:'Master schedules',mrp:'Material planning runs',cap:'Capacity, next 30 days'},
  make:[{label:'New master schedule',path:'/mps',fields:[{label:'Name'}],body:v=>({name:v[0]}),ok:'Schedule created.'},{label:'Run material planning',path:'/mrp/run',fields:[{label:'Look ahead (days)',type:'number',val:30}],body:v=>({horizon_days:+v[0]||30}),ok:'Planning run finished.'}]},
 {id:'fl',label:'Shop floor',get:{wip:'/wip',down:'/downtime'},titles:{wip:'Work in progress',down:'Machine downtime'},
  row:{down:[{label:'End',when:r=>!r.ended_at&&!r.end,path:r=>'/downtime/'+e(rid(r))+'/end',ok:'Downtime ended.'}]},
  make:[{label:'Start downtime',path:'/downtime/start',fields:[{label:'Work centre'},{label:'Reason'}],body:v=>({workcentre:v[0],reason:v[1]}),ok:'Downtime started.'}]},
 {id:'qc',label:'Quality',get:{plans:'/quality/plans',insp:'/quality/inspections',ncrs:'/quality/ncrs',capas:'/quality/capas'},titles:{plans:'Quality plans',insp:'Inspections',ncrs:'Non-conformances',capas:'Corrective actions'},
  make:[{label:'New quality plan',path:'/quality/plans',fields:[{label:'Product',sel:prods},{label:'Check name (for example Moisture)'},{label:'Kind',sel:[['number','A measured number'],['passfail','Pass or fail']]},{label:'Lowest allowed (numbers only)',type:'number'},{label:'Highest allowed (numbers only)',type:'number'},{label:'Must be done before finishing?',sel:[['yes','Yes'],['no','No']],val:'yes'}],body:v=>({product:v[0],name:v[1],kind:v[2],min:v[3]===''?null:+v[3],max:v[4]===''?null:+v[4],mandatory:v[5]!=='no'}),ok:'Quality plan saved.'}]},
 {id:'mt',label:'Maintenance',get:{due:'/maintenance/due?ahead=14'},titles:{due:'Maintenance due in 14 days'},
  make:[{label:'Report a breakdown',path:'/maintenance',fields:[{label:'Machine'},{label:'What happened'}],body:v=>({machine:v[0],note:v[1]}),ok:'Breakdown reported.'}]},
 {id:'rp',label:'Reports',get:{list:'/reports',control:'/control',var:()=>'/variance?from='+D1(-30)+'&to='+D0()},titles:{list:'Available reports',control:'Control tower',var:'Cost variance, last 30 days'}}
 ]});}
function mfPage(){return SG.page('mf')}
