/* Reports from the server: every figure is worked out on the server from the one stock record and the one accounting ledger.
   Nothing here adds anything up in the browser. The server limits each report by role and branch. */
{window.RPT={from:'',to:''};
 const day=n=>new Date(Date.now()-n*864e5).toISOString().slice(0,10),m1=()=>day(0).slice(0,8)+'01',per=()=>'from='+(RPT.from||m1())+'&to='+(RPT.to||day(0)),
 mk=()=>[{label:'Change dates',fn:()=>SG.form('Report dates',[{label:'From',type:'date',val:RPT.from||m1()},{label:'To',type:'date',val:RPT.to||day(0)}],v=>{RPT.from=v[0]||'';RPT.to=v[1]||'';SG.load('rpt')})}],
 ageCols=['name','current','d31_60','d61_90','d90plus','total','documents','oldestDays'],
 aged=(id,label,path,t)=>({id,label,get:{rows:path,sum:path},cols:{rows:ageCols},post:{rows:x=>({rows:x.rows}),sum:x=>Object.assign({asOf:x.asof,branch:x.branch},x.total)},titles:{rows:t,sum:'Totals'}}),
 sales=(id,label,by)=>({id,label,get:{rows:()=>'/insights/sales/'+by+'?'+per(),sum:()=>'/insights/sales/'+by+'?'+per()},cols:{rows:['name','qty','revenue','cost','margin','marginPct']},post:{rows:x=>({rows:x.rows}),sum:x=>Object.assign({from:x.from,to:x.to,branch:x.branch},x.total)},titles:{rows:'By '+by,sum:'Totals for the period'},note:'Revenue is before tax. Cost is the cost recorded on the sale, or the product cost when none was recorded.',make:mk()});
 SG.reg('rpt',{title:'Reports',version:'erp/v1',intro:'Worked out on the server from the stock record and the accounting ledger, so they always agree with Accounting. Branch users see only their branch.',
 tabs:[{id:'kp',label:'Key figures',get:{sum:'/insights/kpis'},titles:{sum:'Today'}},
  aged('ar','Who owes us','/insights/receivables','Customers, by age of invoice (days)'),
  aged('ap','Who we owe','/insights/payables','Suppliers, by age of bill (days)'),
  {id:'cs',label:'Cash and bank',get:{rows:'/insights/cash'},cols:{rows:['account','name','balance']},titles:{rows:'Cash and bank accounts'}},
  sales('sp','Sales by product','product'),sales('sc','Sales by customer','customer'),sales('sb','Sales by branch','branch')]});
 window.rptSrvPage=()=>SG.page('rpt');
}
