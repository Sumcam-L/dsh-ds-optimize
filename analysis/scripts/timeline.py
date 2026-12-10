# -*- coding: utf-8 -*-
import json, os, sys, io, time, re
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
byid={}
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if not fn.endswith('.jsonl.zstd'): continue
        p=os.path.join(dp,fn); sid=os.path.basename(dp)
        if sid not in byid or os.path.getsize(p)>os.path.getsize(byid[sid]): byid[sid]=p

bydate=defaultdict(lambda: dict(reqs=0, sysp_mb=0, pu_mention=0, ida_tools=0, decltok=0, tools_used=0, decl=0, calls=0))
for path in byid.values():
    sysp=None; used=set()
    for r in iter_records(path):
        t=r.get('type'); d=r.get('data') or {}
        day=time.strftime('%Y-%m', time.localtime((r.get('time') or 0)/1000))
        if t=='system/message':
            sysp=''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
        elif t=='request/header':
            b=bydate[day]; b['reqs']+=1
            if sysp:
                b['sysp_mb']+=len(sysp)/1e6
                if 'progress_update' in sysp: b['pu_mention']+=1
                names=re.findall(r'\n  (mcp__\w+|blender_\w+): \{', sysp)
                b['ida_tools']+=len([n for n in names if n.startswith('mcp__ida')])
                b['decl']+=len(names)
        elif t=='tool/call':
            b=bydate[day]; b['calls']+=1
            used.add(d.get('name'))
print(f"{'month':9s} {'reqs':>5} {'sysPromptMB':>12} {'declaredTools/req':>18} {'idaTools/req':>12} {'puMention':>10}")
for k,b in sorted(bydate.items()):
    if b['reqs']<5: continue
    print(f"{k:9s} {b['reqs']:5d} {b['sysp_mb']:12.1f} {b['decl']/max(b['reqs'],1):18.0f} {b['ida_tools']/max(b['reqs'],1):12.0f} {b['pu_mention']:10d}")
