# -*- coding: utf-8 -*-
import json, os, sys, io, re, statistics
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

declared=[]; usedn=[]; ratios=[]; unused_chars=[]
used_all=Counter(); decl_all=Counter()
for path in byid.values():
    sysp=None; used=Counter(); decl=set(); declchars=0
    for r in iter_records(path):
        t=r.get('type'); d=r.get('data') or {}
        if t=='system/message':
            sysp=''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
            if sysp:
                for m in re.finditer(r'\n  ([A-Za-z_][\w]*): \{', sysp): decl.add(m.group(1))
        elif t=='tool/call':
            used[d.get('name')]+=1; used_all[d.get('name')]+=1
        elif t=='tool/ptc-dispatch':
            used[d.get('name')]+=1; used_all[d.get('name')]+=1
    if decl:
        declared.append(len(decl)); usedn.append(len(used))
        ratios.append(len(used)/max(len(decl),1))
        decl_all.update(decl)
d=sorted(declared); u=sorted(usedn); r=sorted(ratios)
print(f"sessions with a declaration block: {len(declared)}")
print(f"  declared tools per session: p50={d[len(d)//2]} p90={d[int(len(d)*.9)]}")
print(f"  distinct tools actually used: p50={u[len(u)//2]} p90={u[int(len(u)*.9)]}")
print(f"  used/declared ratio: p50={r[len(r)//2]*100:.1f}% p90={r[int(len(r)*.9)]*100:.1f}%")
print(f"  declared-but-never-used across corpus: {len([k for k in decl_all if k not in used_all])}/{len(decl_all)}")
print("\ntop used tools:")
for k,v in used_all.most_common(15): print(f"   {v:6d} {k}")
print("\ntool families declared but never called (top 12 by declaration count):")
never=[(k,v) for k,v in decl_all.items() if k not in used_all]
for k,v in sorted(never,key=lambda x:-x[1])[:12]: print(f"   {v:4d} {k}")
