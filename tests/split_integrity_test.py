"""index.html loads js/*.js in order; every file is listed in the offline cache; each parses; the app boots with no errors."""
import glob,re,subprocess,sys,os
fails=0
def chk(n,ok,x=''):
    global fails
    print(('PASS ' if ok else 'FAIL ')+n,x)
    if not ok:fails+=1
html=open('index.html',encoding='utf8').read();sw=open('sw.js').read()
files=sorted(glob.glob('js/*.js'))
tags=re.findall(r'<script src="(js/[^"]+)"></script>',html)
chk('index.html loads every js file, in file-name order',tags==files,(tags,files))
chk('no big inline script left in index.html',not re.search(r'<script>[\s\S]{2000,}</script>',html))
chk('offline cache lists every js file',all("'./%s'"%f in sw for f in files))
bad=[f for f in files if subprocess.run(['node','--check',f],capture_output=True).returncode]
chk('every file parses on its own',not bad,bad)
# a top-level const/let declared twice across files would stop the app at start-up
seen={};dup=[]
for f in files:
    for m in re.finditer(r'^(?:const|let)\s+([A-Za-z_$][\w$]*)',open(f,encoding='utf8').read(),re.M):
        if m.group(1) in seen:dup.append((m.group(1),seen[m.group(1)],f))
        seen[m.group(1)]=f
chk('no top-level const/let declared twice',not dup,dup)
from playwright.sync_api import sync_playwright
with sync_playwright() as p:
    b=p.chromium.launch();pg=b.new_page();errs=[];pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.route('**/*',lambda r:r.continue_() if r.request.url.startswith('file:') else r.abort())
    pg.goto('file://'+os.path.abspath('index.html'));pg.wait_for_timeout(1500)
    chk('app boots without errors',not errs,errs)
    chk('shell is drawn',pg.evaluate("()=>typeof S==='object'&&typeof go==='function'&&document.body.innerText.length>50"))
    b.close()
print('fail=%d'%fails);sys.exit(1 if fails else 0)
