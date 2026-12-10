# -*- coding: utf-8 -*-
import json, os, sys, io, re
from collections import Counter, defaultdict
import zstandard
sys.stdout=io.TextIOWrapper(sys.stdout.buffer,encoding='utf8',errors='replace')
ROOT=os.path.expanduser("~/.dsh/sessions")
def iter_records(path):
    d=zstandard.ZstdDecompressor()
    with open(path,'rb') as f:
        r=d.stream_reader(f,read_across_frames=True); buf=b''
        while True:
            c=r.read(1<<20)
            if not c: break
            buf+=c
            while True:
                i=buf.find(b'\n')
                if i<0: break
                line,buf=buf[:i],buf[i+1:]
                if line.strip():
                    try: yield json.loads(line)
                    except: pass
files=[]
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if fn.endswith('.jsonl.zstd'): files.append(os.path.join(dp,fn))

def norm(s):
    s=re.sub(r'0x[0-9a-fA-F]+','0x…',s)
    s=re.sub(r'\d+','N',s)
    s=re.sub(r'[A-Za-z]:\\?[^\s"\']+','<path>',s)
    return s[:110]

# tool/result error text
err_norm=Counter(); err_sample={}
# inner ptc dispatch errors
ptc_norm=Counter(); ptc_sample={}
inbox=Counter(); inbox_len=[]
for path in files:
    for r in iter_records(path):
        t=r.get('type'); d=r.get('data') or {}
        if t=='tool/result':
            e=d.get('error')
            msg=d.get('message') or {}
            if e or msg.get('isError'):
                blob=json.dumps(e, ensure_ascii=False) if e else ' '.join(x.get('text') or '' for x in (msg.get('content') or []) if isinstance(x,dict))
                k=norm(blob); err_norm[k]+=1; err_sample.setdefault(k, blob[:400])
        elif t=='tool/ptc-dispatch' and d.get('isError'):
            blob=' '.join(x.get('text') or '' for x in (d.get('content') or []) if isinstance(x,dict))
            k=(d.get('name') or '?')+' :: '+norm(blob); ptc_norm[k]+=1; ptc_sample.setdefault(k, blob[:400])
        elif t=='agent/inbox/spliced':
            ins=d.get('inserted') or []
            for it in ins:
                txt=' '.join(x.get('text') or '' for x in (it.get('content') or []) if isinstance(x,dict))
                inbox_len.append(len(txt))
                k=txt[:60].replace('\n',' ')
                inbox[k]+=1; inbox_sample.setdefault(k, txt[:300]) if False else None
inbox_sample={}
for k in list(inbox): inbox_sample[k]=k
print("=== top-level tool/result errors (normalized) ===")
for k,v in err_norm.most_common(12):
    print(f"  {v:5d}  {k}")
print("\n=== inner run_code dispatch errors (normalized) ===")
for k,v in ptc_norm.most_common(22):
    print(f"  {v:5d}  {k}")
print("\n=== injected inbox content (top 20 by frequency) ===")
for k,v in inbox.most_common(20):
    print(f"  {v:5d}  {k}")
inbox_len.sort()
if inbox_len:
    n=len(inbox_len)
    print(f"\ninjected message count={n} chars p50={inbox_len[n//2]} p90={inbox_len[int(n*.9)]} total={sum(inbox_len)/1e6:.2f}M chars (~{sum(inbox_len)/3.2/1e6:.2f}M tokens)")
