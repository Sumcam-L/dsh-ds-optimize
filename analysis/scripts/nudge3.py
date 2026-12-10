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
bydate=Counter(); nudge_sessions=Counter()
for path in byid.values():
    for r in iter_records(path):
        if r.get('type')!='agent/inbox/spliced': continue
        d=r.get('data') or {}
        for it in (d.get('inserted') or []):
            txt=' '.join(x.get('text') or '' for x in (it.get('content') or []) if isinstance(x,dict))
            if 'without reporting progress' in txt:
                bydate[time.strftime('%Y-%m-%d', time.localtime(r['time']/1000))]+=1
                nudge_sessions[os.path.basename(os.path.dirname(path))]+=1
print("nudge injections by date:")
for k,v in sorted(bydate.items()): print(f"  {k}  {v}")
print("\ntop sessions:", nudge_sessions.most_common(5))
