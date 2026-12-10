# -*- coding: utf-8 -*-
import json, os, sys, io, re
from collections import Counter
import zstandard
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
ROOT=os.path.expanduser("~/.dsh/sessions")
def iter_records(path):
    d=zstandard.ZstdDecompressor()
    with open(path,'rb') as f:
        r=d.stream_reader(f, read_across_frames=True); buf=b''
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
best=None; bestlen=0
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if not fn.endswith('.jsonl.zstd'): continue
        p=os.path.join(dp,fn)
        if os.path.getsize(p)<5_000_000: continue
        for r in iter_records(p):
            if r.get('type')=='system/message':
                txt=''.join(x.get('text') or '' for x in (r['data']['message'].get('content') or []) if x.get('type')=='text')
                if len(txt)>bestlen:
                    bestlen=len(txt); best=(p,txt)
                break
p,txt=best
print("session",os.path.basename(os.path.dirname(p)),"chars",len(txt),"~tokens",len(txt)//3)
# split by markdown headings
parts=re.split(r'\n(?=#{1,3} )', txt)
print("sections:",len(parts))
rows=[(len(x), x.split('\n')[0][:90]) for x in parts]
rows.sort(reverse=True)
for n,h in rows[:30]: print(f"  {n:7d} chars (~{n//3:6d} tok)  {h}")
open('sysprompt_sample.txt','w',encoding='utf8').write(txt)
