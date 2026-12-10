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
files=[]
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if fn.endswith('.jsonl.zstd'): files.append(os.path.join(dp,fn))
pairs=0; mismatch=0; match=0
prompt_mentions=0; decl_mentions=0
for path in files:
    sysp=None
    for r in iter_records(path):
        t=r.get('type'); d=r.get('data') or {}
        if t=='system/message':
            sysp=''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
        elif t=='request/header':
            hdr=d.get('header') or {}
            tls=hdr.get('tools') or []
            names={x.get('name') for x in tls}
            blob=sysp or ''
            m1='progress_update' in blob
            m2='progress_update' in names or 'progress_update' in json.dumps(hdr,ensure_ascii=False)
            pairs+=1
            if m1: prompt_mentions+=1
            if m1 and not m2: mismatch+=1
            elif m1 and m2: match+=1
print(f"system/header pairs analysed: {pairs}")
print(f"  system prompt mentions progress_update: {prompt_mentions}")
print(f"  mentions BUT tool not in schema list : {mismatch}  <-- 幻觉工具")
print(f"  mentions and tool present            : {match}")
