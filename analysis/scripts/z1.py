# -*- coding: utf-8 -*-
import json, os, sys, io, time
from collections import Counter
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
# 1. compaction failures by date & session
byday=Counter(); sess=Counter()
# 2. tool-decl token cost per request (ptc vs others) over time
decl=[]
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    preset=recs[0].get('agentPreset')
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}
        if t=='compaction/end' and d.get('error'):
            byday[time.strftime('%Y-%m-%d', time.localtime(r['time']/1000))]+=1
            sess[os.path.basename(os.path.dirname(path))]+=1
        elif t=='request/header':
            hdr=d.get('header') or {}
            tls=hdr.get('tools') or []
            if tls:
                sz=sum(len(json.dumps(x,ensure_ascii=False)) for x in tls)
                decl.append((preset, sz, len(tls)))
print("=== compaction failures by day ===")
for k,v in sorted(byday.items()): print(f"  {k}  {v}")
print("=== sessions with most compaction failures ===")
for k,v in sess.most_common(5): print(f"  {v:5d}  {k}")
print("\n=== tool schema block in request/header by preset (only when tools are separate) ===")
from collections import defaultdict
agg=defaultdict(list)
for p,sz,n in decl: agg[p].append((sz,n))
for p,v in sorted(agg.items(), key=lambda kv:-len(kv[1]))[:6]:
    z=sorted(x[0] for x in v); n=sorted(x[1] for x in v)
    print(f"  {str(p):12s} n={len(v):4d}  chars p50={z[len(z)//2]:6d} (~{z[len(z)//2]//3:5d} tok)  tools p50={n[len(n)//2]}")
