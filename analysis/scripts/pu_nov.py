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
byid={}
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if not fn.endswith('.jsonl.zstd'): continue
        p=os.path.join(dp,fn); sid=os.path.basename(dp)
        if sid not in byid or os.path.getsize(p)>os.path.getsize(byid[sid]): byid[sid]=p
bydate=Counter(); nudge=Counter()
for path in byid.values():
    sysp=None
    for r in iter_records(path):
        t=r.get('type'); d=r.get('data') or {}
        day=time.strftime('%Y-%m-%d', time.localtime((r.get('time') or 0)/1000))
        if t=='system/message':
            sysp=''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
        elif t=='request/header' and sysp and 'progress_update' in sysp:
            bydate[day]+=1
        elif t=='agent/inbox/spliced':
            for it in (d.get('inserted') or []):
                if 'without reporting progress' in ' '.join(x.get('text') or '' for x in (it.get('content') or []) if isinstance(x,dict)):
                    nudge[day]+=1
print("days where system prompt still names progress_update:")
for k,v in sorted(bydate.items())[-12:]: print(f"  {k}  {v}")
print("\nnudge days (last 6):", sorted(nudge.items())[-6:])
