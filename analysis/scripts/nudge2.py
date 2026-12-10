# -*- coding: utf-8 -*-
import json, os, sys, io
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
byid={}
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if not fn.endswith('.jsonl.zstd'): continue
        p=os.path.join(dp,fn); sid=os.path.basename(dp)
        if sid not in byid or os.path.getsize(p)>os.path.getsize(byid[sid]): byid[sid]=p
files=sorted(byid.values())
import re
complied=0; not_complied=0
pu_in_decl=0; reqs=0
nudge_after_text=0; nudge_after_tool=0
for path in files:
    recs=list(iter_records(path))
    sysp=None
    pending_nudge=False; responded=False
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}
        if t=='system/message':
            sysp=''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
        elif t=='request/header':
            reqs+=1
            if sysp and re.search(r'\n  progress_update\s*:\s*\{', sysp): pu_in_decl+=1
        elif t=='agent/inbox/spliced':
            for it in (d.get('inserted') or []):
                txt=' '.join(x.get('text') or '' for x in (it.get('content') or []) if isinstance(x,dict))
                if 'without reporting progress' in txt:
                    if pending_nudge and not responded: not_complied+=1
                    pending_nudge=True; responded=False
        elif t=='tool/call':
            if d.get('name')=='progress_update':
                if pending_nudge: complied+=1
                pending_nudge=False; responded=True
            elif pending_nudge and not responded:
                responded=True
    if pending_nudge and not responded: not_complied+=1
print(f"requests analysed: {reqs}")
print(f"  requests whose system prompt declares progress_update binding: {pu_in_decl}")
print(f"nudges followed by a progress_update call: {complied}")
print(f"nudges with NO progress_update call        : {not_complied}")
