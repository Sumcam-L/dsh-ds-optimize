# -*- coding: utf-8 -*-
import json, os, sys, io, statistics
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

pairs=[]   # (context_tokens, step_seconds)
cont_msgs=0; user_msgs=0
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    model=None; step_t0=None; ctx=None
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
        elif t=='step/start':
            step_t0=ts
        elif t=='assistant/message':
            u=d.get('usage') or {}
            ctx=(u.get('cacheReadTokens') or 0)+(u.get('inputTokens') or 0)
            if step_t0 and ts and 'deepseek' in (model or '').lower():
                pairs.append((ctx,(ts-step_t0)/1000.0))
        elif t=='user/message':
            src=d.get('source') or {}
            if src.get('kind')=='user':
                user_msgs+=1
                txt=' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type')=='text').strip()
                if txt in ('继续','继续吧','接着','go on','continue','继续。'): cont_msgs+=1
pairs=[p for p in pairs if p[0]>0]
pairs.sort()
n=len(pairs)
print(f"samples={n}")
for q0,q1,label in [(0,.25,'ctx<25%'),(.25,.5,'25-50%'),(.5,.75,'50-75%'),(.75,.9,'75-90%'),(.9,.99,'90-99%'),(.99,1,'top1%')]:
    seg=pairs[int(n*q0):int(n*q1)]
    if not seg: continue
    lat=sorted(x[1] for x in seg); ct=sorted(x[0] for x in seg)
    print(f"  {label:9s} n={len(seg):6d} ctx p50={ct[len(ct)//2]//1000:4d}k  step p50={lat[len(lat)//2]:5.1f}s p90={lat[int(len(lat)*.9)]:6.1f}s")
print(f"\n'继续' messages: {cont_msgs}/{user_msgs} ({100*cont_msgs/max(user_msgs,1):.1f}% of user messages)")
