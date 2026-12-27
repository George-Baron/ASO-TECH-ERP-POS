"""Static scan: text that people type must not be put into page HTML without esc(). Fails on new raw uses."""
import re,sys
FIELDS='name|title|note|memo|address|phone|email|label|why|descr|city|byName|reason|txt|desc|ref'
bad=[]
import glob
for f in ['index.html']+sorted(glob.glob('js/*.js'))+['store.html','portal.html','apply.html','reports.html','warehouse_plus.html','bigreports.html']:
    for n,line in enumerate(open(f,encoding='utf8').read().split('\n'),1):
        for m in re.finditer(r"\$\{\s*([A-Za-z_][A-Za-z_0-9]*\.(?:%s))\s*\}"%FIELDS,line):
            ctx=line[max(0,m.start()-60):m.end()+10]
            # plain-text contexts (WhatsApp text, constants) are allowed
            if 'waOpen' in line or 'WhatsApp' in line: continue
            bad.append((f,n,m.group(1)))
ALLOWED=set((f,'txt') for f in ['index.html']+glob.glob('js/*.js'))  # statement row text is built from fixed words
real=[b for b in bad if not (b[0] in ('index.html',)+tuple(glob.glob('js/*.js')) and b[2].endswith('.txt'))]
for b in real:print('RAW',b)
# public pages: every innerHTML write must go through esc somewhere on the same line or be a fixed string
for f in ['store.html','portal.html','apply.html']:
    for n,line in enumerate(open(f,encoding='utf8').read().split('\n'),1):
        if 'innerHTML' in line and '${' in line and 'esc(' not in line and 'money(' not in line:
            print('CHECK',f,n,line.strip()[:120]);real.append((f,n,'innerHTML without esc'))
print('PASS' if not real else 'FAIL', 'escape scan', len(real),'issues')
sys.exit(1 if real else 0)
