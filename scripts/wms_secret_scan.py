#!/usr/bin/env python3
# Release gate: no Supabase service_role key (or other JWT with role service_role) and no private key may be in any tracked file.
import base64, json, re, subprocess, sys
files = subprocess.check_output(['git', 'ls-files'], text=True).split('\n')
bad = []
for f in files:
    if not f or f.endswith(('.zip', '.png', '.jpg', '.ico', '.woff2')): continue
    try: s = open(f, encoding='utf-8', errors='ignore').read()
    except Exception: continue
    for m in re.finditer(r'eyJ[A-Za-z0-9_-]{10,}\.([A-Za-z0-9_-]{10,})\.[A-Za-z0-9_-]{10,}', s):
        try:
            p = m.group(1); p += '=' * (-len(p) % 4); j = json.loads(base64.urlsafe_b64decode(p))
            if j.get('role') == 'service_role': bad.append(f + ': service_role key')
        except Exception: pass
    if re.search(r'-----BEGIN [A-Z ]*PRIVATE KEY-----', s): bad.append(f + ': private key')
    if re.search(r'sk_(live|test)_[A-Za-z0-9]{16,}', s): bad.append(f + ': Paystack secret key')
    if re.search(r'postgres(ql)?://[^\s:@/]+:[^\s@/]{4,}@', s) and 'test' not in f and not f.startswith(('docs/', 'tests/')): bad.append(f + ': database URL with a password')
print('secret scan: %d problem(s)' % len(bad)); [print('  ' + b) for b in bad]; sys.exit(1 if bad else 0)
