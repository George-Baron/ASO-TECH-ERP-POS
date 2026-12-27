"""Load test for the browser app (index.html). Not part of the release gate (slow, numbers depend on the machine).
Run from the tests folder:  python3 load_test.py 10000:100000 66000:500000 100000:1000000
Each argument is products:moves. Prints a table and writes load_results.json."""
import asyncio,json,os,re,sys,time
from playwright.async_api import async_playwright
src=open('shots.py').read();SEED=re.search(r'SEED=r"""(.*?)"""',src,re.S).group(1)
GEN=r"""async([NP,NM])=>{
 S.products.length=0;S.moves.length=0;S.journals.length=0;S.invoices.length=0;S.lots.length=0;S.po.length=0;S.dos.length=0;
 const rec=locOf('receiving'),shop=locOf('shop'),b=cur(),t0=Date.now(),D=86400000;
 const cats=['Food','Drinks','Home','Care','Stationery','Hardware','Electronics','Toys'];
 for(let i=0;i<NP;i++)S.products.push({id:'P'+i,sku:'SKU-'+(100000+i),name:(['Premium','Classic','Fresh','Pure','Royal'][i%5])+' Item '+i+' '+cats[i%8],category:cats[i%8],uom:'pcs',barcode:String(6000000000000+i*7),cost:50+i%500,price:80+i%700,tax:0,reorder:i%9===0?10:0,packs:[],u:t0});
 let n=0;for(let i=0;i<NP&&n<NM;i++){S.moves.push({id:'M'+(n++),t:t0-5*D,date:today(),branchId:b,p:'P'+i,loc:rec.id,q:500,type:'receipt',ref:'PO',cost:50,lot:'',by:''});S.moves.push({id:'M'+(n++),t:t0-5*D,date:today(),branchId:b,p:'P'+i,loc:rec.id,q:-300,type:'transfer',ref:'T',cost:50,lot:'',by:''});S.moves.push({id:'M'+(n++),t:t0-5*D,date:today(),branchId:b,p:'P'+i,loc:shop.id,q:300,type:'transfer',ref:'T',cost:50,lot:'',by:''})}
 let s=0;while(n<NM){const day=addDays(today(),-(s%60)),p='P'+((s*7919)%NP);S.moves.push({id:'M'+(n++),t:t0-(s%60)*D,date:day,branchId:b,p,loc:shop.id,q:-1,type:'sale',ref:'INV'+s,cost:50,lot:'',by:''});
  if(s%3===0){S.journals.push({id:'J'+s,no:'J'+s,date:day,branchId:b,memo:'sale',lines:[{acc:'1000',dr:100,cr:0},{acc:'4000',dr:0,cr:100}],u:t0});S.invoices.push({id:'I'+s,no:'INV'+s,date:day,branchId:b,total:100,lines:[{p,q:1,price:100}],status:'paid',u:t0})}s++}
 bcVer++;return{products:S.products.length,moves:S.moves.length,journals:S.journals.length,invoices:S.invoices.length}}"""
OPS=r"""async()=>{const T={},tm=(k,f)=>{const a=performance.now();const r=f();T[k]=+(performance.now()-a).toFixed(1);return r};
 const tmA=async(k,f)=>{const a=performance.now();await f();T[k]=+(performance.now()-a).toFixed(1)};
 window.alert=()=>{};
 await tmA('save_full_ms',()=>persist(true));
 const heap=()=>performance.memory?Math.round(performance.memory.usedJSHeapSize/1048576):0;T.heap_mb=heap();
 tm('stock_index_cold',()=>stockIdx());tm('stock_index_warm',()=>stockIdx());tm('stock_totals_cold',()=>tot());tm('lot_stock_cold',()=>lotStock());
 tm('barcode_index_cold',()=>bcFind('6000000000007'));let a=performance.now();for(let i=0;i<1000;i++)bcFind(String(6000000000000+((i*7919)%S.products.length)*7));T.barcode_lookup_avg_ms=+((performance.now()-a)/1000).toFixed(3);
 tm('inventory_dashboard',()=>invDash());
 for(const [k,tab] of [['stock_tab','stock'],['overview_tab','ovw'],['dashboard_tab','dash']]){invTab=tab;q='';tm(k+'_render',()=>{go('stock');render()})}
 q='';tm('pos_page_render',()=>{go('pos');render()});
 q='item 4';tm('pos_search_render',()=>{render()});q='';
 tm('products_page_render',()=>{go('prods');render()});q='premium item 77';tm('products_search_render',()=>{render()});q='';
 // one sale: 3 lines, then everything that has to be redone
 const sh=locOf('shop');const sale=()=>{for(let i=0;i<3;i++)mv('P'+(i*1013%S.products.length),sh.id,-1,'sale','LT',50,'')};
 tm('sale_post_3_lines',sale);tm('after_sale_stock_index_recompute',()=>{stockIdx();tot()});
 await tmA('save_incremental_ms',async()=>{await persist(false)});
 tm('ledger_check',()=>{try{ledgerCheck()}catch(e){}});
 T.heap_end_mb=heap();return T}"""
async def one(pw,NP,NM):
    b=await pw.chromium.launch(args=['--enable-precise-memory-info','--js-flags=--max-old-space-size=6144']);ctx=await b.new_context(viewport={'width':1360,'height':900});pg=await ctx.new_page()
    async def r(route):
        u=route.request.url
        await (route.continue_() if u.startswith('file:') and not u.endswith('config.js') else route.abort())
    await pg.route('**/*',r);errs=[];pg.on('pageerror',lambda e:errs.append(str(e)[:200]))
    await pg.goto('file://'+os.path.abspath('../index.html'));await pg.wait_for_timeout(1200);await pg.evaluate(SEED);await pg.wait_for_timeout(500)
    t=time.time();g=await pg.evaluate(GEN,[NP,NM]);gen=round(time.time()-t,1)
    res=await pg.evaluate(OPS);res.update(gen_s=gen,products=NP,moves=NM)
    t=time.time();await pg.reload();await pg.wait_for_function("typeof S!=='undefined'&&S&&S.products&&S.products.length>0",timeout=300000);res['startup_load_s']=round(time.time()-t,2)
    res['loaded_products']=await pg.evaluate("S.products.length");res['loaded_moves']=await pg.evaluate("S.moves.length");res['errors']=errs[:3]
    await b.close();return res
async def main():
    sc=[tuple(map(int,a.split(':'))) for a in sys.argv[1:]] or [(10000,100000),(66000,500000)]
    out=[]
    async with async_playwright() as pw:
        for NP,NM in sc:
            try:out.append(await one(pw,NP,NM))
            except Exception as e:out.append({'products':NP,'moves':NM,'FAILED':str(e)[:700]})
            print(json.dumps(out[-1]),flush=True)
    json.dump(out,open('load_results.json','w'),indent=1)
asyncio.run(main())
