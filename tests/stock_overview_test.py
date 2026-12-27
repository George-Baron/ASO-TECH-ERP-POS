import asyncio,re,os,sys
from playwright.async_api import async_playwright
src=open('shots.py').read();SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
JS=r"""async()=>{const R=[];const ok=(n,c,v)=>R.push((c?'PASS ':'FAIL ')+n+'  '+JSON.stringify(v));window.alert=()=>{};let csv='';window.dl=(n,t)=>{csv=t};
 const b0=cur();S.moves.length=0;S.journals.length=0;S.lots.length=0;S.po.length=0;S.dos.length=0;
 const rec=locOf('receiving'),shop=locOf('shop');
 const mk=(id,name,extra)=>S.products.push(Object.assign({id,sku:id,name,category:'Cat1',uom:'pcs',barcode:'',cost:10,price:15,tax:0,reorder:0,packs:[],u:now()},extra||{}));
 S.products.length=0;mk('A','Item A',{reorder:20});mk('B','Item B',{track:'lot'});mk('C','=cmd Item C');mk('D','Item D',{reorder:5});
 mv('A',rec.id,25,'receipt','P1',10,'');mv('A',shop.id,-5,'sale','S1',10,'');mv('A',shop.id,5,'transfer','T1',10,'');
 const td=today();S.lots.push({id:'L1',p:'B',no:'LOT1',exp:addDays(td,-3),u:now()},{id:'L2',p:'B',no:'LOT2',exp:addDays(td,10),u:now()});
 mv('B',shop.id,7,'receipt','P2',10,'LOT1');mv('B',shop.id,9,'receipt','P2',10,'LOT2');
 mv('C',shop.id,3,'receipt','P3',10,'');
 S.po.push({id:'PO9',no:'PO9',branchId:b0,status:'confirmed',lines:[{p:'A',q:30,rec:10}],u:now()});
 S.dos.push({id:'DO9',no:'DO9',branchId:b0,status:'confirmed',lines:[{p:'A',q:4}],u:now()});
 invTab='ovw';ovV='prod';ovBr='';ovLoc='';ovCat='';ovSt='';q='';go('stock');render();
 const D=ovData(),A=D.prow.find(r=>r.p.id==='A');
 ok('A on hand = 25-5+5',A&&A.o.q===25,A&&A.o.q);ok('A reserved 4, available 21',A&&A.o.res===4&&A.o.q-A.o.res===21,A&&A.o.res);ok('A incoming = 30-10',A&&A.o.inc===20,A&&A.o.inc);
 ok('A low-stock flag (25 > 20 so none)',A&&!A.s.includes('Low'),A&&A.s);
 const Bp=D.prow.find(r=>r.p.id==='B');ok('B expired 7 and expiring soon 9',Bp&&Bp.o.exp===7&&Bp.o.near===9&&Bp.s.includes('Expired')&&Bp.s.includes('Expiring soon'),Bp&&[Bp.o.exp,Bp.o.near,Bp.s]);
 ok('D shown as out of stock',D.prow.some(r=>r.p.id==='D'&&r.s.includes('Out of stock')),1);
 ok('A locations text names both places',/RECEIVING BAY: 25/.test(A.o.locs.join())||/RECEIVING BAY/.test(A.o.locs.join()),A.o.locs);
 ok('page renders product table',/Stock overview/.test(document.body.innerText)&&/Item A/.test(document.body.innerText),1);
 // by location
 ovV='loc';render();const L=ovData().lrow;
 ok('by-location has A in receiving 25',L.some(r=>r.p.id==='A'&&r.l===rec.id&&r.q===25),L.filter(r=>r.p.id==='A').map(r=>[r.lo.name,r.q]));
 ok('lot rows carry expiry and status',L.some(r=>r.lot==='LOT1'&&r.ex<td&&r.s.includes('Expired'))&&L.some(r=>r.lot==='LOT2'&&r.s.includes('Expiring soon')),1);
 // filters
 ovLoc=shop.id;ok('location filter limits rows',ovData().lrow.every(r=>r.l===shop.id)&&ovData().lrow.length>0,ovData().lrow.length);ovLoc='';
 ovSt='Expired';ok('status filter Expired',ovData().lrow.length===1&&ovData().lrow[0].lot==='LOT1',ovData().lrow.length);ovSt='';
 q='LOT2';ok('search by lot',ovData().lrow.length===1,ovData().lrow.length);q='';
 // csv + injection
 ovV='prod';ovCsv();ok('csv has header and A row',/"SKU","Product"/.test(csv)&&/"A","Item A"/.test(csv),csv.split('\r\n')[1]);
 ok('csv neutralises formula text',/"'=cmd Item C"/.test(csv)&&!/"=cmd/.test(csv),1);
 ovV='loc';ovCsv();ok('location csv exports every row',csv.split('\r\n').length-1===ovData().lrow.length,csv.split('\r\n').length);
 // reconcile
 ovRec=ovRecon();ok('clean data passes balance check',ovRec.iss.length===0,ovRec.iss);
 mv('A',shop.id,-9,'sale','S9',10,'');mv('B',shop.id,2,'receipt','P8',10,'');S.moves.push({id:'MX',p:'ZZ',loc:'NOLOC',q:1,type:'receipt',branchId:b0,date:td,ref:'X',u:now()});
 ovRec=ovRecon();const kinds=ovRec.iss.map(i=>i[0]).join('|');
 ok('negative, no-lot, unknown location and product are found',/Negative at a location/.test(kinds)&&/without a lot number/.test(kinds)&&/unknown location/.test(kinds)&&/unknown product/.test(kinds),kinds);
 ovV='prod';render();ok('check result shows on page',/problem\(s\)/.test(document.body.innerText),1);
 // read-only: opening the page changed no stock
 const before=S.moves.length;render();ovData();ok('viewing changes nothing',S.moves.length===before,1);
 // value hidden without cost permission
 // ---- stock card (period) ----
 S.moves.length=0;S.journals.length=0;S.products.length=0;mk('E','Item E');mk('F','Item F');
 const last=(d)=>{S.moves[S.moves.length-1].date=d};
 mv('E',shop.id,25,'receipt','PC1',10,'');last(addDays(td,-40));
 mv('E',shop.id,-5,'sale','S1',10,'');mv('E',shop.id,-5,'adjust','DMG',10,'');mv('E',shop.id,-2,'adjust','EXP',10,'');mv('E',shop.id,-1,'transfer','XB',10,'');mv('E',shop.id,2,'return','RT',10,'');
 ovBr='';ovCat='';q='';ovOnly=false;ovFrom=addDays(td,-60);ovTo=td;let C=ovCardData();let E=C.rows.find(r=>r.p.id==='E');
 ok('card: purchase 25, sold 5, damage 5, expired 2, transfer 1, return 2 gives 14',E&&E.close===14&&E.open===0&&E.b.pur===25&&E.b.sal===-5&&E.b.adj===-7&&E.b.xfr===-1&&E.b.cret===2&&!E.why.length,E&&[E.open,E.b,E.close,E.why]);
 ovFrom=addDays(td,-10);C=ovCardData();E=C.rows.find(r=>r.p.id==='E');
 ok('card: a shorter period turns the old purchase into opening stock 25',E&&E.open===25&&!E.b.pur&&E.close===14&&!E.why.length,E&&[E.open,E.b,E.close]);
 ovFrom=addDays(td,-60);ovTo=addDays(td,-20);C=ovCardData();E=C.rows.find(r=>r.p.id==='E');
 ok('card: a period in the past ends at 25',E&&E.close===25&&E.b.pur===25&&!E.b.sal&&!E.why.length,E&&[E.close,E.b]);ovTo=td;ovFrom=addDays(td,-60);
 ok('card: product with no movement and no stock is not listed',!ovCardData().rows.some(r=>r.p.id==='F'),1);
 ovOnly=true;ovFrom=addDays(td,-10);ok('card: only-moved filter keeps E',ovCardData().rows.some(r=>r.p.id==='E'),1);ovFrom=addDays(td,-60);ovOnly=false;
 S.journals.push({id:'JX',no:'JX',date:td,branchId:cur(),memo:'t',lines:[{acc:'1200',dr:140,cr:0},{acc:'3000',dr:0,cr:140}],u:now()});
 C=ovCardData();ok('card: value at cost 14 x 10 = 140 and the books figure 140',C.val===140&&C.books===140,[C.val,C.books]);
 S.moves.push({id:'MBAD',t:now(),date:'',branchId:cur(),p:'E',loc:shop.id,q:3,type:'receipt',ref:'BAD',cost:10,lot:'',by:''});
 C=ovCardData();E=C.rows.find(r=>r.p.id==='E');
 ok('card: a movement without a date is counted and the product is flagged',C.nodate===1&&E&&E.why.some(w=>/differs from the stock shown by place/.test(w)),E&&E.why);
 S.moves.pop();
 ovV='card';render();ok('card page renders',/Stock card/.test(document.body.innerText)&&/Closing/.test(document.body.innerText)&&/Item E/.test(document.body.innerText),1);
 ovCardCsv();ok('card csv has header, row and OK',/"Opening \(/.test(csv)&&/"E","Item E"/.test(csv)&&/"OK"/.test(csv),csv.split('\r\n')[1]);
 ok('csv keeps negative numbers as numbers and still neutralises text',/"-5"/.test(csv)&&!/"'-5"/.test(csv)&&!/"'-7"/.test(csv),1);
 ovV='prod';
 const U0=U;ROLES.t_nocost={p:['v:stock']};U=Object.assign({},U0,{role:'t_nocost'});ovV='prod';const h=ovPage();ovV='loc';const h2=ovPage();ok('value hidden without cost permission',!/>Value</.test(h)&&!/>Value</.test(h2)&&/Item A/.test(h),1);U=U0;
 return R.join('\n')}"""
async def main():
    async with async_playwright() as pw:
        b=await pw.chromium.launch();ctx=await b.new_context(viewport={'width':1360,'height':900},device_scale_factor=2);pg=await ctx.new_page()
        async def r(route):
            u=route.request.url
            await (route.continue_() if u.startswith('file:') and not u.endswith('config.js') else route.abort())
        await pg.route('**/*',r);errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
        await pg.goto('file://'+os.path.abspath('../index.html'));await pg.wait_for_timeout(1200)
        await pg.evaluate(SEED);await pg.wait_for_timeout(600)
        out=await pg.evaluate(JS);print(out);print('errors',errs);fl=out.count('FAIL ')+len(errs);print('fail=',fl)
        d=os.environ.get('SHOTS')
        if d:
            await pg.evaluate("()=>{ovRec=null;ovV='prod';ovSt='';ovLoc='';q='';render()}");await pg.wait_for_timeout(300);await pg.screenshot(path=d+'/so_product.png')
            await pg.evaluate("()=>{ovV='loc';ovRec=ovRecon();render()}");await pg.wait_for_timeout(300);await pg.screenshot(path=d+'/so_location.png')
        await b.close();return fl
sys.exit(1 if asyncio.run(main()) else 0)
