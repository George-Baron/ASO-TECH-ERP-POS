/* Warehouse: receiving, picking, packing and shipping, counts, replenishment, quality, returns, locations and stock, all through the warehouse server.
   The server checks every rule (branch, permission, stock, idempotency). This file only draws tabs and sends requests. */
{const rid=r=>r.id||r.do||r.no||'',e=encodeURIComponent;
 SG.reg('wh',{title:'Warehouse',version:'wms/v1',intro:'Everything here is counted and checked on the warehouse server for the branch you are in. Phones and scanners use the same server.',
 tabs:[
 {id:'ov',label:'Overview',get:{status:'/ops/status',flags:'/flags'},titles:{status:'Warehouse status',flags:'Switches'},
  note:'Each switch turns a warehouse job on for this company. Only an administrator can change them.',
  row:{flags:[{label:'Turn on',when:r=>!r.enabled,path:r=>'/flags/'+e(r.module),body:()=>({enabled:true}),ok:'Switched on.',confirm:'Turn this job on? Browser screens for it will stop posting stock.'},{label:'Turn off',when:r=>r.enabled,path:r=>'/flags/'+e(r.module),body:()=>({enabled:false}),ok:'Switched off.',confirm:'Turn this job off?'}]}},
 {id:'sc',label:'Scan work',get:{tasks:'/replen/tasks?status=open'},titles:{tasks:'Open replenishment tasks'},note:'For phones and handheld scanners: pick, put away, replenish or count one task at a time. Every bin and product is scanned and checked before anything is posted.',
  make:[{label:'Pick',fn:()=>whScan('pick')},{label:'Put away',fn:()=>whScan('put')},{label:'Replenish',fn:()=>whScan('rep')},{label:'Count',fn:()=>whScan('cnt')}]},
 {id:'rc',label:'Receiving',get:{inbound:'/inbound/orders',waiting:'/inbound/waiting',asn:'/asn'},titles:{inbound:'Orders waiting for goods',waiting:'Received, waiting for put-away',asn:'Advance shipping notices'},
  note:'Receive goods with the scanner or the Scan page; they are counted here as soon as they are booked in.',
  row:{asn:[{label:'Arrived',when:r=>r.status!=='arrived'&&r.status!=='cancelled',path:r=>'/asn/'+e(rid(r))+'/arrive',ok:'Marked as arrived.'},{label:'Cancel',when:r=>r.status!=='cancelled'&&r.status!=='closed',path:r=>'/asn/'+e(rid(r))+'/cancel',ok:'Cancelled.',confirm:'Cancel this notice?'}]}},
 {id:'pk',label:'Picking',get:{orders:'/picking/orders',waves:'/picking/waves'},titles:{orders:'Orders to pick',waves:'Pick waves'},
  row:{orders:[{label:'Reserve stock',path:r=>'/picking/reserve',body:r=>({do:rid(r)}),ok:'Stock reserved.'},{label:'Release',path:r=>'/picking/release',body:r=>({do:rid(r)}),ok:'Reservation released.',confirm:'Release the reserved stock?'}]},
  make:[{label:'New wave',path:'/picking/waves',fields:[{label:'Order ids, separated by commas'}],body:v=>({dos:v[0].split(',').map(x=>x.trim()).filter(Boolean)}),ok:'Wave created.'}]},
 {id:'sh',label:'Packing & shipping',get:{pack:'/packing/orders',ship:'/shipments',pal:'/pallets',car:'/carriers'},titles:{pack:'Orders to pack',ship:'Shipments',pal:'Pallets',car:'Carriers'},
  make:[{label:'New shipment',path:'/shipments',fields:[{label:'Vehicle'},{label:'Driver'}],body:v=>({vehicle:v[0],driver:v[1]}),ok:'Shipment created.'},{label:'New pallet',path:'/pallets',fields:[],body:()=>({}),ok:'Pallet created.'}]},
 {id:'ct',label:'Counts',get:{counts:'/counts'},make:[{label:'New count',path:'/counts',fields:[{label:'Bin ids, separated by commas'}],body:v=>({locs:v[0].split(',').map(x=>x.trim()).filter(Boolean),blind:true}),ok:'Count started.'}]},
 {id:'rp',label:'Replenishment',get:{tasks:'/replen/tasks',rules:'/replen/rules'},titles:{tasks:'Tasks',rules:'Rules'},
  row:{tasks:[{label:'Cancel',when:r=>r.status==='open'||r.status==='pending',path:()=>'/replen/cancel',body:r=>({task:rid(r)}),ok:'Task cancelled.',confirm:'Cancel this task?'}]},
  make:[{label:'Make tasks now',path:'/replen/generate',fields:[],body:()=>({}),ok:r=>'Tasks made: '+((r&&(r.created!=null?r.created:r.length))||0)}]},
 {id:'qa',label:'Quality',get:{held:'/quality/held',insp:'/inspections?status=pending'},titles:{held:'Goods on hold',insp:'Waiting for a decision'},
  row:{insp:[{label:'Decide',fields:[{label:'How many are accepted?',type:'number'},{label:'Reason, if any are rejected'}],path:()=>'/inspections/decide',body:(r,v)=>({inspection:rid(r),accept:+v[0],reason:v[1],disposition:'hold'}),ok:'Decision saved.'}]}},
 {id:'rt',label:'Returns & credit notes',get:{returns:'/returns',cn:'/credit-notes'},titles:{returns:'Returns',cn:'Credit notes'},
  row:{cn:[{label:'Approve',when:r=>r.status==='draft'||r.status==='pending',path:()=>'/credit-notes/decide',body:r=>({id:rid(r),decision:'approve'}),ok:'Credit note approved and posted.',confirm:'Approve this credit note? The accounts will be updated.'},{label:'Reject',when:r=>r.status==='draft'||r.status==='pending',fields:[{label:'Reason'}],path:()=>'/credit-notes/decide',body:(r,v)=>({id:rid(r),decision:'reject',reason:v[0]}),ok:'Rejected.'}]}},
 {id:'lc',label:'Locations',get:{loc:'/locations',docks:'/docks'},titles:{loc:'Bins and zones',docks:'Dock doors'},
  row:{loc:[{label:'Block',when:r=>!r.blocked,path:r=>'/locations/'+e(rid(r))+'/block',body:()=>({blocked:true}),ok:'Blocked.'},{label:'Unblock',when:r=>r.blocked,path:r=>'/locations/'+e(rid(r))+'/block',body:()=>({blocked:false}),ok:'Unblocked.'}]},
  make:[{label:'New location',path:'/locations',fields:[{label:'Name'},{label:'Type',sel:['bin','zone','dock','quarantine','staging']},{label:'Barcode (optional)'}],body:v=>({name:v[0],type:v[1],barcode:v[2]}),ok:'Location saved.'}]},
 {id:'sk',label:'Stock',get:{stock:'/stock',rec:'/stock/reconcile'},titles:{stock:'Stock by bin',rec:'Check against the ledger'}},
 {id:'ag',label:'Alerts & assistants',get:{alerts:'/alerts',agents:'/agents',finds:'/agents/findings'},titles:{alerts:'Alerts',agents:'Assistants',finds:'Findings'},
  note:'Assistants look for problems and suggest fixes. They never move stock or post accounts on their own.',
  row:{alerts:[{label:'Seen',when:r=>!r.acked_at,path:r=>'/alerts/'+e(rid(r))+'/ack',ok:'Marked as seen.'}]},
  make:[{label:'Run the assistants now',path:'/agents/run',fields:[],body:()=>({}),ok:'Assistants ran.'}]}
 ]});}
function whPage(){return SG.page('wh')}
