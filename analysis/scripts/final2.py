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

pu_calls=0; pu_err=0; turns_with_pu=0; turns=0
ttft=[]        # turn start -> first assistant TEXT
ttst=[]        # turn start -> first assistant msg (any)
preset_stat=defaultdict(lambda: defaultdict(float))
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    preset=recs[0].get('agentPreset')
    t0=None; first_txt=None; first_any=None; pu=0
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='turn/start':
            t0=ts; first_txt=None; first_any=None; pu=0; turns+=1
        elif t=='assistant/message':
            parts=d['message'].get('content') or []
            if first_any is None and ts: first_any=ts
            txt=''.join(p.get('text') or '' for p in parts if p.get('type')=='text').strip()
            if txt and first_txt is None and ts: first_txt=ts
        elif t=='tool/call' and d.get('name')=='progress_update':
            pu+=1; pu_calls+=1
        elif t=='turn/end':
            if t0:
                if first_any: ttst.append((first_any-t0)/1000.0)
                if first_txt: ttft.append((first_txt-t0)/1000.0)
            if pu: turns_with_pu+=1
            preset_stat[preset]['turns']+=1
            preset_stat[preset]['pu']+=pu
        elif t=='step/start':
            preset_stat[preset]['steps']+=1
        elif t=='tool/call':
            preset_stat[preset]['tc']+=1
def q(a,p):
    a=sorted(a); return a[int(len(a)*p)] if a else 0
print(f"progress_update: calls={pu_calls}  turns with >=1 = {turns_with_pu}/{turns} ({100*turns_with_pu/max(turns,1):.1f}%)")
print(f"time to FIRST assistant message: p50={q(ttst,.5):.0f}s p90={q(ttst,.9):.0f}s n={len(ttst)}")
print(f"time to FIRST assistant TEXT    : p50={q(ttft,.5):.0f}s p90={q(ttft,.9):.0f}s n={len(ttft)}")
print(f"turns with no text: {turns-len(ttft)} ({100*(turns-len(ttft))/max(turns,1):.1f}%)")
print("\npreset         turns  steps/turn  tools/turn")
for p,a in sorted(preset_stat.items(), key=lambda kv:-kv[1]['turns'])[:8]:
    print(f"  {str(p):12s} {int(a['turns']):5d} {a['steps']/max(a['turns'],1):10.2f} {a['tc']/max(a['turns'],1):11.2f}")
