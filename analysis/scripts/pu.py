# -*- coding: utf-8 -*-
import json, os, sys, io, re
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
showed=0
for path in files:
    recs=list(iter_records(path))
    sysp=None; has_tool=False; calls=[]
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}
        if t=='system/message':
            sysp=''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
        elif t=='request/header':
            names={x.get('name') for x in (d.get('header',{}).get('tools') or [])}
            has_tool = 'progress_update' in names
        elif t=='tool/call' and d.get('name')=='progress_update':
            calls.append(d.get('arguments'))
    if sysp and 'progress_update' in sysp and showed<2:
        showed+=1
        i=sysp.find('progress_update')
        print("### session",os.path.basename(os.path.dirname(path)), "has_tool_schema:",has_tool, "calls:",len(calls))
        print("   context:", sysp[max(0,i-260):i+260].replace('\n','\n')[:700])
        print("   in declaration block (': {' form):", bool(re.search(r'\n  progress_update\s*:\s*\{', sysp)))
        print()
    if calls:
        print("CALLS in",os.path.basename(os.path.dirname(path)), len(calls), calls[:2])
