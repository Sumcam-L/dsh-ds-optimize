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

NUDGE='without reporting progress'
has_progress=0; no_progress=0
progress_sessions=Counter(); total_sessions=0
nudge_after={}      # per session: nudges, and whether model called progress_update afterwards
tool_names_when_no_progress=Counter()
pu_calls=0; pu_err=0; pu_ok=0
pu_preset=Counter()
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    total_sessions+=1
    preset=recs[0].get('agentPreset')
    names=None
    nudges=0
    for i,r in enumerate(recs):
        t=r.get('type'); d=r.get('data') or {}
        if t=='request/header':
            hdr=d.get('header') or {}
            tls=hdr.get('tools') or []
            names={x.get('name') for x in tls}
            if 'run_code' in names and 'progress_update' not in names: no_progress+=1
            elif 'progress_update' in names: has_progress+=1
        elif t=='agent/inbox/spliced':
            for it in (d.get('inserted') or []):
                txt=' '.join(x.get('text') or '' for x in (it.get('content') or []) if isinstance(x,dict))
                if NUDGE in txt: nudges+=1
        elif t=='tool/call' and d.get('name')=='progress_update':
            pu_calls+=1; pu_preset[preset]+=1
        elif t=='tool/result':
            msg=d.get('message') or {}
            if False:
                pass
    if nudges: nudge_after[preset]=nudge_after.get(preset,0)+0
print(f"requests with run_code but NO progress_update tool: {no_progress}")
print(f"requests WITH progress_update tool: {has_progress}")
print(f"progress_update calls total: {pu_calls}  by preset: {pu_preset.most_common()}")
