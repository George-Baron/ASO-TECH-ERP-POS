/* Warehouse scan work for phones and handheld scanners: one task at a time, each step scanned and checked by the warehouse server.
   Hardware and Bluetooth scanners type the code and press Enter; the camera button works in browsers that support BarcodeDetector.
   A wrong bin or wrong product is refused with a plain message before anything is posted. Each confirmation carries its own idempotency key,
   so tapping twice or retrying on a weak signal cannot post twice. */
{const e=encodeURIComponent,W=o=>Object.assign({version:'wms/v1',branch:typeof cur==='function'?cur():''},o||{}),
 key=()=>'ws'+Date.now().toString(36)+Math.random().toString(36).slice(2,8),
 T={task:null,kind:'',step:0,data:{},msg:'',busy:false,keyv:''},
 say=m=>{T.msg=m;draw()},
 resolve=(code,expect)=>API.post('/scan/resolve',{code,expect,device:'phone'},W()),
 kinds={
  pick:{title:'Pick',list:async()=>(await API.get('/picking/list',W())).filter(r=>r.status!=='picked'&&r.status!=='done'&&(r.picked_qty||0)<r.qty).map(r=>({id:r.id,label:r.do_no+' · '+(r.pname||r.product)+' × '+(r.qty-(r.picked_qty||0))+' from '+(r.loc_name||r.loc),raw:r})),
   steps:[{ask:t=>'Scan the bin '+(t.raw.loc_name||t.raw.loc),expect:'location',check:(r,t)=>r.kind==='location'&&r.location.id===t.raw.loc?'':'Wrong bin. Go to '+(t.raw.loc_name||t.raw.loc)+'.'},
    {ask:t=>'Scan '+(t.raw.pname||t.raw.product),expect:'product',check:(r,t)=>r.kind==='product'&&r.product.id===t.raw.product?'':'That is not '+(t.raw.pname||t.raw.product)+'.'},
    {ask:()=>'Quantity picked',qty:true,def:t=>t.raw.qty-(t.raw.picked_qty||0)}],
   send:(t,d)=>API.post('/picking/confirm',{reservation:t.raw.id,loc:t.raw.loc,qty:d.qty},W({idempotencyKey:T.keyv}))},
  put:{title:'Put away',list:async()=>(await API.get('/inbound/waiting',W())).map(r=>({id:r.product+'|'+r.lot,label:(r.pname||r.product)+' × '+r.qty+(r.lot?' · lot '+r.lot:''),raw:r})),
   steps:[{ask:t=>'Scan '+(t.raw.pname||t.raw.product),expect:'product',check:(r,t)=>r.kind==='product'&&r.product.id===t.raw.product?'':'That is not '+(t.raw.pname||t.raw.product)+'.'},
    {ask:()=>'Scan the bin to put it in',expect:'location',check:r=>r.kind==='location'?'':'That is not a bin.'},
    {ask:()=>'Quantity put away',qty:true,def:t=>t.raw.qty}],
   send:(t,d)=>API.post('/inbound/putaway',{product:t.raw.product,lot:t.raw.lot||'',to:d.loc,qty:d.qty},W({idempotencyKey:T.keyv}))},
  rep:{title:'Replenish',list:async()=>(await API.get('/replen/tasks?status=open',W())).map(r=>({id:r.id,label:(r.pname||r.product)+' × '+r.qty+': '+(r.from_name||r.from_loc)+' to '+(r.to_name||r.to_loc),raw:r})),
   steps:[{ask:t=>'Scan the bin to take from: '+(t.raw.from_name||t.raw.from_loc),expect:'location',check:(r,t)=>r.kind==='location'&&r.location.id===t.raw.from_loc?'':'Wrong bin. Take from '+(t.raw.from_name||t.raw.from_loc)+'.'},
    {ask:t=>'Scan '+(t.raw.pname||t.raw.product),expect:'product',check:(r,t)=>r.kind==='product'&&r.product.id===t.raw.product?'':'That is not '+(t.raw.pname||t.raw.product)+'.'},
    {ask:t=>'Scan the bin to move to: '+(t.raw.to_name||t.raw.to_loc),expect:'location',check:(r,t)=>r.kind==='location'&&r.location.id===t.raw.to_loc?'':'Wrong bin. Move to '+(t.raw.to_name||t.raw.to_loc)+'.'},
    {ask:()=>'Quantity moved',qty:true,def:t=>t.raw.qty}],
   send:(t,d)=>API.post('/replen/confirm',{task:t.raw.id,from:t.raw.from_loc,to:t.raw.to_loc,qty:d.qty},W({idempotencyKey:T.keyv}))},
  cnt:{title:'Count',list:async()=>(await API.get('/counts?status=open',W())).map(r=>({id:r.id,label:'Count '+(r.no||r.id),raw:r})),
   steps:[{ask:()=>'Scan the bin you are counting',expect:'location',check:r=>r.kind==='location'?'':'That is not a bin.'},
    {ask:()=>'Scan the product',expect:'product',check:r=>r.kind==='product'?'':'That is not a known product.'},
    {ask:()=>'Quantity you counted (count what is there, not what you expect)',qty:true,def:()=>''}],
   send:(t,d)=>API.post('/counts/'+e(t.raw.id)+'/submit',{loc:d.loc,product:d.product,qty:d.qty},W({idempotencyKey:T.keyv}))}};
 const draw=()=>{const k=kinds[T.kind];if(!k)return;
  if(!T.task)return;const st=k.steps[T.step],done=Object.keys(T.data).filter(x=>['loc','product'].includes(x)).length;
  modal('<h3>'+esc(k.title)+'</h3><p><b>'+esc(T.task.label)+'</b></p><p class="mu">Step '+(T.step+1)+' of '+k.steps.length+'</p><p style="font-size:18px">'+esc(st.ask(T.task))+'</p>'
   +'<input id="wsIn" autocomplete="off" inputmode="'+(st.qty?'decimal':'text')+'" style="width:100%;font-size:22px;padding:12px" placeholder="'+(st.qty?'Quantity':'Scan or type the code')+'" value="'+(st.qty&&T.data.__q!=null?T.data.__q:(st.qty?esc(st.def(T.task)):''))+'" onkeydown="if(event.key===\'Enter\')whScanNext()">'
   +(T.msg?'<p style="color:#b42318;font-weight:600">'+esc(T.msg)+'</p>':'')
   +'<div class="ac">'+(st.qty?'':'<button class="b2" onclick="whScanCam()">Camera</button>')+'<button class="b2" onclick="closeM()">Cancel</button><button '+(T.busy?'disabled ':'')+'onclick="whScanNext()">'+(st.qty?'Confirm':'Next')+'</button></div>',1);
  setTimeout(()=>{const i=document.getElementById('wsIn');if(i){i.focus();i.select&&i.select()}},60)};
 window.whScanNext=async()=>{const k=kinds[T.kind],st=k.steps[T.step],i=document.getElementById('wsIn'),v=(i&&i.value||'').trim();if(!v||T.busy)return;
  try{T.busy=true;
   if(st.qty){const q=Number(v);if(!(q>0))return say('Enter a quantity above zero.');T.data.qty=q;await k.send(T.task,T.data);T.busy=false;closeM();toast('Done.');return whScan(T.kind,true)}
   const r=await resolve(v,st.expect);const bad=r.kind==='unknown'?'Code not recognised.':r.kind==='invalid'?(r.error||'Invalid code.'):r.kind==='ambiguous'?'That code matches several products. Use the product barcode.':st.check(r,T.task);
   if(bad){T.busy=false;return say(bad)}
   if(r.kind==='location')T.data.loc=r.location.id;if(r.kind==='product'){T.data.product=r.product.id;T.data.scanUnits=r.units}
   T.step++;T.msg='';T.busy=false;const nx=k.steps[T.step];if(nx&&nx.qty&&T.data.scanUnits>1&&T.kind==='cnt')T.data.__q=T.data.scanUnits;draw()
  }catch(x){T.busy=false;say(x.message||'Could not complete. Nothing was posted twice; you can try again.')}};
 window.whScanCam=async()=>{if(!('BarcodeDetector' in window)||!navigator.mediaDevices)return say('This browser cannot scan with the camera. Use a scanner or type the code.');
  let s;try{s=await navigator.mediaDevices.getUserMedia({video:{facingMode:'environment'}})}catch(x){return say('Camera permission was refused.')}
  modal('<h3>Point at the barcode</h3><video id="wsV" playsinline muted style="width:100%;border-radius:10px"></video><div class="ac"><button class="b2" id="wsX">Back</button></div>',1);const v=document.getElementById('wsV');v.srcObject=s;await v.play();
  const det=new BarcodeDetector({formats:['ean_13','ean_8','upc_a','upc_e','code_128','code_39','qr_code']});let on=true;const stop=()=>{on=false;s.getTracks().forEach(t=>t.stop())};
  document.getElementById('wsX').onclick=()=>{stop();draw()};
  (async()=>{while(on){try{const c=await det.detect(v);if(c.length){stop();draw();setTimeout(()=>{const i=document.getElementById('wsIn');if(i){i.value=c[0].rawValue;whScanNext()}},100);return}}catch(x){}await new Promise(r=>setTimeout(r,250))}})()};
 // list the tasks for a kind, then start the chosen one. after=true means we just finished one: show the list again.
 window.whScan=async(kind,after)=>{const k=kinds[kind];T.kind=kind;T.task=null;T.step=0;T.data={};T.msg='';
  try{const rows=await k.list();if(!rows.length){closeM();toast(after?'All done. Nothing left in this list.':'Nothing waiting.');return}
   window._wsRows=rows;modal('<h3>'+esc(k.title)+': choose a task</h3><div style="max-height:60vh;overflow:auto">'+rows.slice(0,60).map((r,i)=>'<button class="b2" style="display:block;width:100%;text-align:left;margin:6px 0;padding:12px" onclick="whScanStart('+i+')">'+esc(r.label)+'</button>').join('')+'</div><div class="ac"><button class="b2" onclick="closeM()">Close</button></div>',1)}catch(x){toast(x.message)}};
 window.whScanStart=i=>{T.task=window._wsRows[i];T.step=0;T.data={};T.msg='';T.keyv=key();draw()};
 window.whScanMenu=()=>modal('<h3>Scan work</h3><p class="mu">Pick a job. Each step is scanned and checked by the warehouse server.</p>'+Object.keys(kinds).map(k=>'<button style="display:block;width:100%;margin:8px 0;padding:16px;font-size:18px" onclick="whScan(\''+k+'\')">'+esc(kinds[k].title)+'</button>').join('')+'<div class="ac"><button class="b2" onclick="closeM()">Close</button></div>',1);
}
