# -*- coding: utf-8 -*-
import json, os, sys, io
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
files.sort()

sys_by_preset=defaultdict(list)
comp_by_session=[]; comp_window=Counter()
win=None; ctxw=None
ctx_by_preset=Counter()
comp_per_session=[]
inp=[]; cache=[]; outp=[]
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    preset=recs[0].get('agentPreset')
    c=0
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}
        if t=='system/message':
            txt=''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
            sys_by_preset[preset].append(len(txt))
        elif t=='request/context':
            ctxw=d.get('contextWindow'); ctx_by_preset[(preset,ctxw)]+=1
        elif t=='compaction/start': c+=1
        elif t=='assistant/message':
            u=d.get('usage') or {}
            if u.get('inputTokens'): inp.append(u['inputTokens'])
            if u.get('cacheReadTokens'): cache.append(u['cacheReadTokens'])
            if u.get('outputTokens'): outp.append(u['outputTokens'])
    comp_per_session.append((c, preset, os.path.basename(os.path.dirname(path))))
print("=== system prompt size by preset (chars / ~tokens) ===")
for pr,v in sorted(sys_by_preset.items(), key=lambda kv:-len(kv[1])):
    v=sorted(v); n=len(v)
    print(f"  {str(pr):12s} n={n:4d} p50={v[n//2]:7d}ch(~{v[n//2]//3:6d}tok) max={v[-1]:7d}ch(~{v[-1]//3:6d}tok)")
print("\n=== compaction per session (top 10) ===")
for c,pr,name in sorted(comp_per_session, reverse=True)[:10]:
    print(f"  {c:5d} compactions  preset={pr}  {name}")
tot=sum(c for c,_,_ in comp_per_session)
print(f"  total compaction/start events: {tot}")
print("\n=== context windows seen ===")
for (pr,w),n in ctx_by_preset.most_common(10): print(f"  {pr} ctxWindow={w}  n={n}")
inp.sort(); cache.sort(); outp.sort()
def q(a,p): return a[int(len(a)*p)] if a else 0
print("\n=== usage distribution (per assistant message) ===")
print(f"  inputTokens p50={q(inp,.5)} p90={q(inp,.9)} p99={q(inp,.99)}")
print(f"  cacheRead  p50={q(cache,.5)} p90={q(cache,.9)}")
print(f"  output     p50={q(outp,.5)} p90={q(outp,.9)} p99={q(outp,.99)}")
big=[x for x in inp if x>200000]
print(f"  messages with input>200k: {len(big)} ({100*len(big)/max(len(inp),1):.2f}%)  >500k: {len([x for x in inp if x>500000])}")
