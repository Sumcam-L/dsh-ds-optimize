# -*- coding: utf-8 -*-
import json, os, sys, io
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
        if buf.strip():
            try: yield json.loads(buf)
            except: pass

files=[]
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if fn.endswith('.jsonl.zstd'): files.append(os.path.join(dp,fn))
files.sort()

# Focus: sessions whose main model is a deepseek variant
DS = ('deepseek','DeepSeek')
turn_tool_time=defaultdict(list)   # model -> [turn duration secs]
abort_cases=[]
tool_dur=defaultdict(list)         # tool name -> durations
tool_dur_abort=defaultdict(list)
step_gap=defaultdict(list)         # model -> per-step seconds
thin_turns=0
total_turns=0
ctx_first=[]
aborted_models=Counter(); ok_models=Counter()

for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    model=None
    # per turn timeline
    ev=[]
    pending_tool={}   # callId -> (name, start)
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}
        ts=r.get('time')
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
        elif t=='tool/call':
            pending_tool[d.get('callId')]=(d.get('name'),ts,d.get('turn'))
        elif t=='tool/result':
            cid=d.get('message',{}).get('toolCallId') or d.get('toolCallId')
            if cid in pending_tool:
                nm,st0,tn=pending_tool.pop(cid)
                if ts and st0: tool_dur[nm].append((ts-st0)/1000.0)
        elif t=='step/start':
            ev.append((ts,'s',d))
        elif t=='step/end':
            ev.append((ts,'e',d))
        elif t=='turn/end':
            kind=(d.get('reason') or {}).get('kind')
            total_turns+=1
            if kind=='aborted':
                aborted_models[model]+=1
                # what tool was in flight?
                for cid,(nm,st0,tn) in list(pending_tool.items()):
                    if ts and st0: abort_cases.append((model,nm,(ts-st0)/1000.0))
                    tool_dur_abort[nm].append((ts-st0)/1000.0 if ts and st0 else 0)
            else:
                ok_models[model]+=1
            pending_tool.clear()
        if ev and len(ev)>=2 and ts:
            if ev[-1][1]=='e' and ev[-2][1]=='s' and ev[-1][2].get('turn')==ev[-2][2].get('turn'):
                step_gap[model].append((ev[-1][0]-ev[-2][0])/1000.0)

print("=== tool duration (p50/p90/max seconds, n) — all tools ===")
for nm,v in sorted(tool_dur.items(), key=lambda kv:-len(kv[1]))[:14]:
    v2=sorted(v); n=len(v2)
    print(f"  {nm:22s} n={n:6d} p50={v2[n//2]:7.1f}s p90={v2[int(n*0.9)]:8.1f}s max={v2[-1]:9.1f}s")
print()
print("=== abort rate by model ===")
for m in sorted(set(list(aborted_models)+list(ok_models)), key=lambda m:-(aborted_models[m]+ok_models[m]))[:14]:
    a=aborted_models[m]; o=ok_models[m]
    print(f"  {m:45s} aborted={a:5d} other={o:5d} abort%={100*a/max(a+o,1):5.1f}")
print()
print("=== in-flight tool when user aborted (top) ===")
c=Counter(x[1] for x in abort_cases)
for nm,v in c.most_common(10):
    dur=[x[2] for x in abort_cases if x[1]==nm]
    print(f"  {nm:22s} n={v:5d}  median elapsed={sorted(dur)[len(dur)//2]:.0f}s")
print()
print("=== per-step latency by model (p50/p90) ===")
for m,v in sorted(step_gap.items(), key=lambda kv:-len(kv[1]))[:12]:
    v2=sorted(v); n=len(v2)
    print(f"  {m:45s} n={n:6d} p50={v2[n//2]:6.1f}s p90={v2[int(n*0.9)]:6.1f}s")
