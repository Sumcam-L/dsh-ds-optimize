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
inner=Counter(); top=Counter()
for path in byid.values():
    for r in iter_records(path):
        t=r.get('type'); d=r.get('data') or {}
        if t=='tool/ptc-dispatch' and d.get('isError'):
            txt=' '.join(x.get('text') or '' for x in (d.get('content') or []) if isinstance(x,dict))[:200]
            key=None
            for pat in ('missing required parameters','unexpected parameters','has not been read','changed since it was read','old_string was not found','not lossless JSON','Invalid params','EDITOR_BLOCKED','tool call aborted','unknown tool','not found'):
                if pat.lower() in txt.lower(): key=pat; break
            inner[(d.get('name'),key)]+=1
        elif t=='tool/result':
            msg=d.get('message') or {}
            if d.get('error') or msg.get('isError'):
                e=d.get('error') or {}
                top[(e.get('code'),e.get('name'))]+=1
print("=== nested dispatch error classes ===")
agg=Counter()
for (nm,key),v in inner.items(): agg[key]+=v
for k,v in agg.most_common(): print(f"  {v:5d}  {k}")
print("\n=== which tools produce them (top 12) ===")
for (nm,key),v in inner.most_common(12): print(f"  {v:5d}  {nm:38s} {key}")
print("\n=== outer tool/result error codes ===")
for k,v in top.most_common(8): print(f"  {v:5d}  {k}")
