# -*- coding: utf-8 -*-
import json, os, sys, io, hashlib
from collections import Counter, defaultdict
import zstandard
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

ROOT = os.path.expanduser("~/.dsh/sessions")
def iter_records(path):
    d = zstandard.ZstdDecompressor()
    with open(path,'rb') as f:
        r = d.stream_reader(f, read_across_frames=True); buf=b''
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

sysp=[]; toolsz=[]; tooln=[]; model_time=[]; tool_time=[]
long_tools=0; long_tool_abort=0
loop_cases=[]
comp_then_frust=0; comp_total=0; comp_turn_after=Counter()
deepseek_steps=0; deepseek_model_ms=0; deepseek_tool_ms=0
seen_sys=set()
per_session_sys=[]

for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    cur_model=None
    step_t0=None; msg_t=None
    last_calls=[]
    track={}
    within=[]
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='system/message':
            msg=d.get('message') or {}
            txt=''.join(p.get('text') or '' for p in (msg.get('content') or []) if p.get('type')=='text')
            h=hashlib.md5(txt.encode('utf8','replace')).hexdigest()
            per_session_sys.append(len(txt))
            if h not in seen_sys:
                seen_sys.add(h); sysp.append(len(txt))
        elif t=='request/header':
            hdr=d.get('header') or {}
            cfg=hdr.get('config') or {}
            cur_model=f"{cfg.get('provider')}/{cfg.get('model')}"
            tls=hdr.get('tools') or []
            toolsz.append(sum(len(json.dumps(x,ensure_ascii=False)) for x in tls))
            tooln.append(len(tls))
        elif t=='step/start':
            step_t0=ts; msg_t=None
        elif t=='assistant/message':
            msg_t=ts
            if step_t0 and ts:
                model_time.append((ts-step_t0)/1000.0)
                if cur_model and 'deepseek' in (cur_model or ''):
                    deepseek_model_ms+=(ts-step_t0)
                    deepseek_steps+=1
        elif t=='step/end':
            if msg_t and ts:
                tool_time.append((ts-msg_t)/1000.0)
                if cur_model and 'deepseek' in (cur_model or ''):
                    deepseek_tool_ms+=(ts-msg_t)
        elif t=='tool/call':
            key=str(d.get('name'))+'|'+str(d.get('arguments'))[:300]
            track.setdefault(d.get('turn'),[]).append((key,d.get('name'),ts))
        elif t=='turn/end':
            kind=(d.get('reason') or {}).get('kind')
            tn=d.get('turn')
            calls=track.get(tn) or []
            if kind=='aborted':
                for key,nm,st0 in calls:
                    if ts and st0 and (ts-st0)/1000.0>60: long_tool_abort+=1
            # loop: same key 3+ times in one turn
            c=Counter(k for k,_,_ in calls)
            for k,v in c.items():
                if v>=3:
                    loop_cases.append((cur_model,k[:120],v))
            track.pop(tn,None)
        elif t=='compaction/end':
            comp_total+=1; comp_turn_after[d.get('turn')]=1

print("=== system prompt (unique variants) ===")
sysp_sorted=sorted(sysp)
print(f"  unique system prompts: {len(sysp)}  sizes chars: min={sysp_sorted[0]} median={sysp_sorted[len(sysp_sorted)//2]} max={sysp_sorted[-1]}")
print(f"  ~tokens (chars/3.2): median≈{sysp_sorted[len(sysp_sorted)//2]//3} max≈{sysp_sorted[-1]//3}")
print("=== tool schema block in request/header ===")
ts_sorted=sorted(toolsz)
print(f"  samples {len(toolsz)}  chars: median={ts_sorted[len(ts_sorted)//2]} max={ts_sorted[-1]}  ~tokens median≈{ts_sorted[len(ts_sorted)//2]//3}")
tn_sorted=sorted(tooln)
print(f"  tool count: median={tn_sorted[len(tn_sorted)//2]} max={tn_sorted[-1]}")
print("=== per-step time (sec) ===")
mt=sorted(model_time); tt=sorted(tool_time)
print(f"  model/thinking: n={len(mt)} p50={mt[len(mt)//2]:.1f}s p90={mt[int(len(mt)*.9)]:.1f}s")
print(f"  tool exec     : n={len(tt)} p50={tt[len(tt)//2]:.1f}s p90={tt[int(len(tt)*.9)]:.1f}s")
print(f"  deepseek steps={deepseek_steps} model_s={deepseek_model_ms/1000:.0f} tool_s={deepseek_tool_ms/1000:.0f} model_share={100*deepseek_model_ms/max(deepseek_model_ms+deepseek_tool_ms,1):.1f}%")
print("=== loops (same call 3+ times within a turn) ===")
print("  turns with loops:", len(loop_cases))
for m,k,v in sorted(loop_cases,key=lambda x:-x[2])[:10]: print(f"   {v}x {(m or '?')[:26]} | {k}")
print("=== long tools >60s in aborted turns:", long_tool_abort)
