/* HR and payroll through the server. Only administrators and managers can open it.
   Payroll is calculated on the server from salary, attendance and approved unpaid leave; one person prepares and another verifies; posting makes the accounting entries; a posted month is locked. */
{const e=encodeURIComponent,rid=r=>r.id||'',D0=()=>new Date().toISOString().slice(0,10),
 brs=()=>(typeof S!=='undefined'?S.branches.map(b=>[b.id,b.name]):[]),
 emps=()=>(typeof S!=='undefined'?S.employees.filter(x=>!x.end||x.end>=D0()).map(x=>[x.id,x.name]):[]),
 M0=()=>D0().slice(0,7),
 br=()=>typeof cur==='function'?cur():'';
 window.HRD=D0();
 window.hrOpenPay=async id=>{try{const r=await API.get('/hr/payroll/'+e(id),Object.assign(SG.opts(SG.mods.hr),{}));const p=r.payroll;
  modal(`<h3>${esc(p.no)}: ${esc(p.month)}</h3><p><span class="tag">${esc(p.status)}</span> <small class="mu">prepared by ${esc(p.preparedName)}${p.verifiedName?', verified by '+esc(p.verifiedName)+(p.selfVerified?' (same person, only HR manager)':''):''} · pension ${esc(p.rates.pension)}% · tax ${esc(p.rates.tax)}% · ${esc(p.rates.days)} pay days</small></p><div class="tw"><table><tr><th>Employee</th><th>Salary</th><th>Days off</th><th>Deduction</th><th>Gross</th><th>Pension</th><th>Tax</th><th>Net</th></tr>${p.lines.map(l=>`<tr><td>${esc(l.name)}</td><td class="ra">${money(l.salary)}</td><td>${esc(l.offDays)}</td><td class="ra">${money(l.deduct)}</td><td class="ra">${money(l.gross)}</td><td class="ra">${money(l.pension)}</td><td class="ra">${money(l.tax)}</td><td class="ra"><b>${money(l.net)}</b></td></tr>`).join('')}<tr><th colspan="4">Total</th><th class="ra">${money(p.totals.gross)}</th><th class="ra">${money(p.totals.pension)}</th><th class="ra">${money(p.totals.tax)}</th><th class="ra">${money(p.totals.net)}</th></tr></table></div><p class="mu">Rates are set in Settings. They are not a statutory tax calculation.</p><div class="ac"><button class="b2" onclick="closeM()">Close</button></div>`,1)}catch(x){toast(x.message)}};
 SG.reg('hr',{title:'HR and payroll',version:'erp/v1',intro:'Salaries, attendance and leave are kept on the server and only administrators and managers can see them. Payroll is calculated on the server; the person who prepares it cannot verify it when another HR manager exists.',
 tabs:[
 {id:'ov',label:'Overview',get:{sum:'/hr/summary'},post:{sum:x=>({headcount:x.headcount,monthlySalaryBill:x.monthlySalaryBill,pendingLeave:x.pendingLeave,openPayroll:x.openPayroll,lastPayroll:x.lastPayroll?x.lastPayroll.no+' · '+x.lastPayroll.month+' · '+x.lastPayroll.status+' · net '+x.lastPayroll.net:'none yet'})},titles:{sum:'Today'}},
 {id:'em',label:'Employees',get:{rows:'/hr/employees'},cols:{rows:['no','name','title','salary','start','end','phone']},
  row:{rows:[{label:'Edit',fields:[{label:'Job title'},{label:'Monthly salary',type:'number'},{label:'Last day (leave empty if still working)',type:'date'}],path:r=>'/hr/employees/'+e(rid(r)),body:(r,v)=>({title:v[0]||r.title,salary:v[1]===''?r.salary:+v[1],end:v[2]}),ok:'Employee updated.'}]},
  make:[{label:'New employee',path:'/hr/employees',fields:[{label:'Full name'},{label:'Job title'},{label:'Monthly salary',type:'number'},{label:'Start date',type:'date',val:D0()},{label:'Phone'},{label:'Email'},{label:'Branch',sel:brs}],body:v=>({name:v[0],title:v[1],salary:+v[2]||0,start:v[3],phone:v[4],email:v[5],branchId:v[6]||br()}),ok:r=>'Employee '+((r&&r.employee&&r.employee.no)||'')+' saved.'}]},
 {id:'at',label:'Attendance',get:{rows:()=>'/hr/attendance?date='+e(window.HRD)+'&branch='+e(br())},titles:{rows:'Attendance'},cols:{rows:['no','name','status']},
  note:'Choose a day with "Change day". Absent days are deducted in payroll. A month whose payroll is posted cannot be changed.',
  row:{rows:[{label:'Mark',fields:[{label:'Status',sel:[['present','Present'],['late','Late'],['absent','Absent'],['leave','On leave'],['off','Day off'],['','Not marked']]}],path:()=>'/hr/attendance',body:(r,v)=>({emp:r.emp,date:window.HRD,status:v[0]}),ok:'Saved.'}]},
  make:[{label:'Change day',fn:()=>{const d=prompt('Day (YYYY-MM-DD)',window.HRD);if(d&&/^\d{4}-\d{2}-\d{2}$/.test(d)){window.HRD=d;SG.load('hr')}}}]},
 {id:'lv',label:'Leave',get:{rows:'/hr/leaves'},cols:{rows:['no','employee','type','from','to','days','status']},
  row:{rows:[{label:'Approve',when:r=>r.status==='pending',path:r=>'/hr/leaves/'+e(rid(r))+'/decide',body:()=>({decision:'approve'}),ok:'Leave approved.'},{label:'Reject',when:r=>r.status==='pending',path:r=>'/hr/leaves/'+e(rid(r))+'/decide',body:()=>({decision:'reject'}),ok:'Leave rejected.'}]},
  make:[{label:'New leave request',path:'/hr/leaves',fields:[{label:'Employee',sel:emps},{label:'Type',sel:[['annual','Annual'],['sick','Sick'],['unpaid','Unpaid'],['other','Other (paid)']]},{label:'From',type:'date',val:D0()},{label:'To',type:'date',val:D0()},{label:'Reason'}],body:v=>({emp:v[0],type:v[1],from:v[2],to:v[3],reason:v[4]}),ok:'Leave requested.'}]},
 {id:'pr',label:'Payroll',get:{rows:'/hr/payroll'},cols:{rows:['no','month','staff','status']},
  note:'Prepare, then another HR manager verifies, then post to the accounts, then mark paid. Unpaid leave, absent days and days outside employment are deducted.',
  post:{rows:rs=>rs.rows?{rows:rs.rows.map(p=>Object.assign({},p,{net:p.totals.net,gross:p.totals.gross}))}:rs},
  row:{rows:[{label:'Open',fn:r=>hrOpenPay(r.id)},
   {label:'Verify',when:r=>r.status==='draft',path:r=>'/hr/payroll/'+e(rid(r))+'/verify',body:()=>({}),ok:'Verified.'},
   {label:'Post to accounts',when:r=>r.status==='verified',confirm:'Post this payroll to the accounts? After this the month is locked.',path:r=>'/hr/payroll/'+e(rid(r))+'/post',body:()=>({}),ok:'Posted to the accounts.'},
   {label:'Mark paid',when:r=>r.status==='posted',fields:[{label:'Pay from',sel:[['1010','Bank'],['1000','Cash']]}],path:r=>'/hr/payroll/'+e(rid(r))+'/pay',body:(r,v)=>({account:v[0]}),ok:'Marked paid.'},
   {label:'Cancel',when:r=>r.status==='draft'||r.status==='verified',fields:[{label:'Reason'}],path:r=>'/hr/payroll/'+e(rid(r))+'/cancel',body:(r,v)=>({reason:v[0]}),ok:'Cancelled.'}]},
  make:[{label:'Prepare payroll',path:'/hr/payroll',fields:[{label:'Month',type:'month',val:M0()},{label:'Branch',sel:brs}],body:v=>({month:v[0],branch:v[1]||br()}),ok:r=>'Payroll '+((r&&r.payroll&&r.payroll.no)||'')+' prepared.'}]}
 ]});
 window.hrSrvPage=()=>SG.page('hr');
}
