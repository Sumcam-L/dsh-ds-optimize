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
# dedup: keep only the largest file per session id
byid={}
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if not fn.endswith('.jsonl.zstd'): continue
        p=os.path.join(dp,fn)
        sid=os.path.basename(dp)
        if sid not in byid or os.path.getsize(p)>os.path.getsize(byid[sid]): byid[sid]=p
files=sorted(byid.values())
print("deduped sessions:",len(files))

req_total=0; req_with_pu=0; req_mention_pu=0; req_mention_no_tool=0
nudge_total=0; nudge_in_sessions_missing_tool=0
sysp_sizes=[]; decl_share=[]
for path in files:
    sysp=None
    for r in iter_records(path):
        t=r.get('type'); d=r.get('data') or {}
        if t=='system/message':
            sysp=''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
            sysp_sizes.append(len(sysp))
        elif t=='request/header':
            names={x.get('name') for x in (d.get('header',{}).get('tools') or [])}
            req_total+=1
            has='progress_update' in names
            mentions=bool(sysp and 'progress_update' in sysp)
            if has: req_with_pu+=1
            if mentions: req_mention_pu+=1
            if mentions and not has:
                req_mention_no_tool+=1
        elif t=='agent/inbox/spliced':
            for it in (d.get('inserted') or []):
                txt=' '.join(x.get('text') or '' for x in (it.get('content') or []) if isinstance(x,dict))
                if 'without reporting progress' in txt: nudge_total+=1
s=sorted(sysp_sizes)
print(f"requests: {req_total}")
print(f"  with progress_update tool registered : {req_with_pu}")
print(f"  system prompt names progress_update  : {req_mention_pu}")
print(f"  names it but tool NOT registered     : {req_mention_no_tool}  ({100*req_mention_no_tool/max(req_mention_pu,1):.0f}% of mentions)")
print(f"nudge injections total: {nudge_total}")
print(f"system prompt chars: p50={s[len(s)//2]} p90={s[int(len(s)*.9)]} max={s[-1]}")
