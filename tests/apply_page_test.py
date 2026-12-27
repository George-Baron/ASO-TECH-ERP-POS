import asyncio, json, re, tempfile, os
from playwright.async_api import async_playwright
ROOT='file:///home/claude/work/'
TOK='0123456789abcdef0123456789abcdef'
def mkfile(name,data=b'%PDF-1.4 test'):
    d=tempfile.mkdtemp();p=os.path.join(d,name);open(p,'wb').write(data);return p
async def run(b,info,submit_err=None,upload_status=200):
    pg=await b.new_page();log={'up':[],'rpc':[]};errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
    async def h(r):
        u=r.request.url
        if u.startswith('file:'):return await r.continue_()
        if '/rpc/recruit_info' in u:return await r.fulfill(status=200,content_type='application/json',body=json.dumps(info))
        if '/rpc/recruit_submit' in u:
            log['rpc'].append(json.loads(r.request.post_data))
            if submit_err:return await r.fulfill(status=400,content_type='application/json',body=json.dumps({'message':submit_err}))
            return await r.fulfill(status=200,content_type='application/json',body='{"ok":true}')
        if '/storage/v1/object/recruit/' in u:
            log['up'].append((u,r.request.headers.get('content-type'),r.request.headers.get('x-upsert'),r.request.headers.get('apikey')))
            return await r.fulfill(status=upload_status,content_type='application/json',body='{}')
        await r.abort()
    await pg.route('**/*',h);await pg.add_init_script("window.ASO_CONFIG={url:'https://x.supabase.co',key:'anonkey'}")
    return pg,log,errs
async def main():
    res=[];ok=lambda n,c,v='':res.append(('PASS ' if c else 'FAIL ')+n+'  '+str(v)[:110])
    async with async_playwright() as pw:
        b=await pw.chromium.launch()
        # --- application link
        pg,log,errs=await run(b,{'kind':'apply','job':'<b>Store keeper</b>','dept':'Warehouse','descr':'Count stock'})
        await pg.goto(ROOT+'apply.html?t='+TOK);await pg.wait_for_selector('#f')
        t=await pg.inner_text('#app');ok('job title shown, escaped','Store keeper' in t and await pg.evaluate("document.querySelector('h1 b')")is None,t[:60])
        await pg.click('#go');ok('empty form: asks for name',('full name' in await pg.inner_text('#msg')))
        await pg.fill('#f_name','Ada Obi');await pg.click('#go');ok('no phone or email: asked',('phone number or an email' in await pg.inner_text('#msg')))
        await pg.fill('#f_phone','0803');await pg.click('#go');ok('no CV: asked',('CV' in await pg.inner_text('#msg')))
        await pg.fill('#f_email','bad');await pg.set_input_files('#cv',mkfile('cv.pdf'));await pg.click('#go');ok('bad email: asked',('email' in await pg.inner_text('#msg')))
        await pg.fill('#f_email','');await pg.set_input_files('#cv',mkfile('cv.exe',b'MZ'));await pg.click('#go');ok('wrong file type refused',('PDF, Word' in await pg.inner_text('#msg')),await pg.inner_text('#msg'))
        await pg.set_input_files('#cv',mkfile('big.pdf',b'x'*(5*1024*1024+1)));await pg.click('#go');ok('file over 5 MB refused',('5 MB' in await pg.inner_text('#msg')))
        ok('nothing uploaded while invalid',len(log['up'])==0 and len(log['rpc'])==0)
        await pg.set_input_files('#cv',mkfile('my cv.pdf'));await pg.set_input_files('#more',[mkfile('cert.png',b'\x89PNG'),mkfile('id.pdf')])
        await pg.fill('#f_note','Hello');await pg.click('#go');await pg.wait_for_selector('.ok')
        ok('3 files uploaded to the link folder, no overwrite',len(log['up'])==3 and all(('/recruit/'+TOK+'/') in u[0] and u[2]=='false' and len(u[3])>20 for u in log['up']),[(u[0][-30:],u[1],u[2],u[3]) for u in log['up']])
        p=log['rpc'][0]['p'];ok('submission carries name, phone, 3 labelled files',log['rpc'][0]['tok']==TOK and p['name']=='Ada Obi' and p['phone']=='0803' and [f['label'] for f in p['files']]==['CV','Other','Other'],p['files'][0])
        ok('paths look like token/random/name',all(re.match('^'+TOK+r'/[0-9a-f]{12}/[A-Za-z0-9._ ()-]+$',f['path']) for f in p['files']),[f['path'] for f in p['files']])
        ok('thank-you shown','received' in await pg.inner_text('#app'))
        ok('no page errors',errs==[],errs)
        # server refuses (duplicate)
        pg,log,errs=await run(b,{'kind':'apply','job':'J','dept':'','descr':''},submit_err='You have already applied for this job.')
        await pg.goto(ROOT+'apply.html?t='+TOK);await pg.wait_for_selector('#f');await pg.fill('#f_name','Ada Obi');await pg.fill('#f_phone','0803');await pg.set_input_files('#cv',mkfile('cv.pdf'));await pg.click('#go')
        await pg.wait_for_function("document.getElementById('msg').textContent.length>0")
        ok('server message shown, button usable again','already applied' in await pg.inner_text('#msg') and not await pg.is_disabled('#go'))
        # upload failure
        pg,log,errs=await run(b,{'kind':'apply','job':'J','dept':'','descr':''},upload_status=403)
        await pg.goto(ROOT+'apply.html?t='+TOK);await pg.wait_for_selector('#f');await pg.fill('#f_name','Ada Obi');await pg.fill('#f_phone','0803');await pg.set_input_files('#cv',mkfile('cv.pdf'));await pg.click('#go')
        await pg.wait_for_function("document.getElementById('msg').textContent.length>0")
        ok('failed upload: clear message, nothing submitted','Could not upload' in await pg.inner_text('#msg') and log['rpc']==[])
        # --- onboarding link
        pg,log,errs=await run(b,{'kind':'onboard','name':'Hannah <i>Offer</i>','job':'Store keeper','docs':['ID card','Passport photo']})
        await pg.goto(ROOT+'apply.html?t='+TOK);await pg.wait_for_selector('#f');t=await pg.inner_text('#app')
        ok('welcome with name, listed documents, kin fields','Hannah' in t and 'ID card' in t and 'Passport photo' in t and 'Next of kin' in t and await pg.evaluate("document.querySelector('h1 i')")is None)
        await pg.fill('#f_name','Hannah Offer');await pg.click('#go');ok('address and kin required','address and next of kin' in await pg.inner_text('#msg'))
        for k,v in [('address','1 Road'),('nokName','Kin'),('nokPhone','0802'),('bank','GTB'),('acct','0123'),('dob','1995-02-03')]:await pg.fill('#f_'+k,v)
        await pg.set_input_files('#d0',mkfile('id.pdf'));await pg.click('#go');ok('second document missing: named in the message','Passport photo' in await pg.inner_text('#msg'))
        await pg.set_input_files('#d1',mkfile('me.jpg',b'\xff\xd8\xff'));
        await pg.click('#go');await pg.wait_for_selector('.ok')
        p=log['rpc'][0]['p'];ok('onboarding payload: fields, labels match the list',p['address']=='1 Road' and p['nokName']=='Kin' and p['bank']=='GTB' and p['dob']=='1995-02-03' and [f['label'] for f in p['files']]==['ID card','Passport photo'],p)
        ok('onboarding thank-you','documents have been received' in await pg.inner_text('#app') and len(log['up'])==2)
        ok('no page errors',errs==[],errs)
        pg,log,errs=await run(b,None);await pg.goto(ROOT+'apply.html?t='+TOK);await pg.wait_for_selector('.card');ok('dead link message','no longer active' in await pg.inner_text('#app'))
        pg,log,errs=await run(b,{'kind':'apply'});await pg.goto(ROOT+'apply.html?t=zz');await pg.wait_for_selector('.card');ok('bad token: message, no request','not valid' in await pg.inner_text('#app') and log['rpc']==[])
        await b.close()
    print('\n'.join(res))
asyncio.run(main())
