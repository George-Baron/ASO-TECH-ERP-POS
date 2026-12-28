/* Logistics through the server (new module): vehicles, delivery trips that carry loaded delivery orders, stop results, fuel log.
   Warehouse staff plan and dispatch trips and record failed stops. Confirming a delivery posts the invoice and stock out through Sales, so it needs sales, manager or administrator. */
{const e=encodeURIComponent,rid=r=>r.id||'',D0=()=>new Date().toISOString().slice(0,10),br=()=>typeof cur==='function'?cur():'',
 api=(p)=>API.get(p,SG.opts(SG.mods.logistics)),
 drivers=()=>staffSel(['driver','warehouse','manager']);
 const T=r=>'/logistics/trips/'+e(rid(r));
 window.lgOpen=async id=>{try{const t=(await api('/logistics/trips/'+e(id))).trip;
  modal(`<h3>${esc(t.no)} · ${esc(t.date)}</h3><p><span class="tag">${esc(t.status)}</span> ${esc(t.plate)} · driver ${esc(t.driverName)} · ${esc(t.units)} units${t.odoStart!=null?' · odometer '+esc(t.odoStart)+(t.odoEnd!=null?' to '+esc(t.odoEnd)+' ('+esc(t.km)+' km)':''):''}</p>
  <div class="tw"><table><tr><th>#</th><th>Order</th><th>Customer</th><th>Address</th><th>Result</th><th></th></tr>${t.stops.map(s=>`<tr><td>${esc(s.seq)}</td><td>${esc(s.doNo)}</td><td>${esc(s.cust)}</td><td>${esc(s.address)}</td><td>${esc(s.status)}${s.reason?': '+esc(s.reason):''}${s.invoiceNo?' · '+esc(s.invoiceNo):''}</td><td>${t.status==='out'&&s.status==='pending'?`<button class="b2 sm" onclick="lgStop('${esc(t.id)}',${s.seq},'delivered')">Delivered</button> <button class="b2 sm" onclick="lgStop('${esc(t.id)}',${s.seq},'failed')">Failed</button>`:''}</td></tr>`).join('')}</table></div><div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`,1)}catch(x){toast(x.message)}};
 window.lgStop=(tid,seq,res)=>{const go=v=>{closeM();SG.send('logistics','/logistics/trips/'+e(tid)+'/stop',res==='failed'?{seq,result:res,reason:v[0]}:{seq,result:res,receivedBy:v[0]},res==='failed'?'Failure recorded.':'Delivery confirmed and posted.')};
  SG.form(res==='failed'?'Why did it fail?':'Who received it?',[{label:res==='failed'?'Reason':'Received by (name)'}],go)};
 window.lgPlan=async()=>{try{await staffLoad();const [vs,rd]=await Promise.all([api('/logistics/vehicles?branch='+e(br())),api('/logistics/trips/ready?branch='+e(br()))]);
  const V=vs.rows.filter(v=>v.status==='active'),D=drivers();if(!V.length)return toast('Add a vehicle first.');if(!rd.rows.length)return toast('No picked or loaded delivery orders are waiting for a trip.');
  modal(`<h3>Plan a trip</h3><div class="fg"><label>Day<input id="lg_d" type="date" value="${D0()}"></label><label>Vehicle<select id="lg_v">${V.map(v=>`<option value="${esc(v.id)}">${esc(v.plate)} ${esc(v.name||'')}${v.capacity?' (cap '+esc(v.capacity)+')':''}${v.onTrip?' - on '+esc(v.onTrip):''}</option>`).join('')}</select></label><label>Driver<select id="lg_r">${D.map(d=>`<option value="${esc(d[0])}">${esc(d[1])}</option>`).join('')}</select></label></div>
  <p class="mu">Choose the delivery orders to carry (only picked or loaded orders can go):</p><div class="tw"><table>${rd.rows.map(o=>`<tr><td><input type="checkbox" class="lg_o" value="${esc(o.id)}"></td><td>${esc(o.no)}</td><td>${esc(o.customer)}</td><td>${esc(o.units)} units</td><td>${esc(o.status)}</td></tr>`).join('')}</table></div>
  <div class="tb"><button onclick="lgPlanGo()">Plan trip</button><button class="b2" onclick="closeM()">Cancel</button></div>`,1)}catch(x){toast(x.message)}};
 window.lgPlanGo=()=>{const o=[...document.querySelectorAll('.lg_o:checked')].map(x=>x.value),b={branch:br(),date:document.getElementById('lg_d').value,vehicleId:document.getElementById('lg_v').value,driverId:document.getElementById('lg_r').value,orders:o};closeM();SG.send('logistics','/logistics/trips',b,'Trip planned.')};
 window.lgFuel=async()=>{try{const vs=(await api('/logistics/vehicles?branch='+e(br()))).rows;if(!vs.length)return toast('Add a vehicle first.');
  SG.form('Log fuel',[{label:'Vehicle',sel:vs.map(v=>[v.id,v.plate+' '+(v.name||'')])},{label:'Date',type:'date',val:D0()},{label:'Litres',type:'number'},{label:'Amount paid',type:'number'},{label:'Odometer',type:'number'}],v=>SG.send('logistics','/logistics/fuel',{vehicleId:v[0],date:v[1],litres:+v[2],amount:+v[3],odometer:+v[4]},'Fuel logged.'))}catch(x){toast(x.message)}};
 SG.reg('logistics',{title:'Logistics',version:'erp/v1',intro:'Plan trips that carry loaded delivery orders. The server checks the vehicle, driver, capacity and odometer. Confirming a delivery posts the invoice and stock out through Sales, so only sales, managers and administrators can do that; warehouse staff record failed stops.',
 tabs:[
 {id:'tr',label:'Trips',get:{rows:'/logistics/trips'},cols:{rows:['no','date','plate','driverName','status','stopCount','units','km']},
  row:{rows:[{label:'Open',fn:r=>lgOpen(r.id)},
   {label:'Dispatch',when:r=>r.status==='planned',fields:[{label:'Odometer at departure',type:'number'}],path:r=>T(r)+'/dispatch',body:(r,v)=>({odometer:+v[0]}),ok:'Trip is out on the road.'},
   {label:'Complete',when:r=>r.status==='out',fields:[{label:'Odometer on return',type:'number'}],path:r=>T(r)+'/complete',body:(r,v)=>({odometer:+v[0]}),ok:'Trip completed.'},
   {label:'Cancel',when:r=>r.status==='planned',fields:[{label:'Why'}],path:r=>T(r)+'/cancel',body:(r,v)=>({reason:v[0]}),ok:'Trip cancelled.'}]},
  make:[{label:'Plan a trip',fn:()=>lgPlan()}]},
 {id:'ve',label:'Vehicles',get:{rows:'/logistics/vehicles'},cols:{rows:['no','plate','name','type','capacity','status','onTrip']},
  row:{rows:[{label:'Set status',fields:[{label:'Status',sel:[['active','Active'],['maintenance','In maintenance'],['retired','Retired']]}],path:r=>'/logistics/vehicles/'+e(rid(r)),body:(r,v)=>({status:v[0]}),ok:'Vehicle updated.'}]},
  make:[{label:'New vehicle',path:'/logistics/vehicles',fields:[{label:'Plate number'},{label:'Name (e.g. Hilux)'},{label:'Type (van, truck, bike)'},{label:'Capacity in units (0 = no limit)',type:'number',val:0}],body:v=>({plate:v[0],name:v[1],type:v[2],capacity:+v[3]||0,branch:br()}),ok:r=>'Vehicle '+((r&&r.vehicle&&r.vehicle.no)||'')+' saved.'}]},
 {id:'fu',label:'Fuel',get:{rows:'/logistics/fuel'},cols:{rows:['date','plate','litres','amount','odometer','by']},make:[{label:'Log fuel',fn:()=>lgFuel()}]},
 {id:'rp',label:'Report',get:{sum:'/logistics/report'},post:{sum:x=>({trips:x.trips,completed:x.completed,out:x.out,planned:x.planned,deliveredStops:x.delivered+' of '+x.stops,successRate:x.successPct==null?'n/a':x.successPct+'%',km:x.km,fuelLitres:x.fuelLitres,fuelCost:x.fuelCost,costPerKm:x.costPerKm==null?'n/a':x.costPerKm})},titles:{sum:'Transport'}}
 ]});
 window.logSrvPage=()=>{staffLoad();return SG.page('logistics')};
}
