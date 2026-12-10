# -*- coding: utf-8 -*-
import json, os, sys, io, re
from collections import Counter
import zstandard
sys.stdout=io.TextIOWrapper(sys.stdout.buffer,encoding='utf8',errors='replace')
p=r"C:\Users\Sumcam\.dsh\sessions\--e-Sumcam-Desktop-AE-AssetEditor--\session-4b72cc6b-17c4-4a4f-90e4-f21b4fd2ffa5\session.v4.jsonl.zstd"
d=zstandard.ZstdDecompressor(); recs=[]
with open(p,'rb') as f:
    buf=b''
    r=d.stream_reader(f,read_across_frames=True)
    while True:
        c=r.read(1<<20)
        if not c: break
        buf+=c
        while True:
            i=buf.find(b'\n')
            if i<0: break
            line,buf=buf[:i],buf[i+1:]
            if line.strip():
                try: recs.append(json.loads(line))
                except: pass
ends=[r for r in recs if r.get('type')=='compaction/end' and r['data'].get('error')]
errs=Counter()
for e in ends:
    s=json.dumps(e['data']['error'],ensure_ascii=False)[:160]
    errs[s]+=1
for k,v in errs.most_common(8): print(v,k)
# timeline of a bad turn
tn=52
evs=[r for r in recs if r.get('data',{}).get('turn')==tn and r.get('type') in ('compaction/start','compaction/end','compaction/prune','assistant/message','tool/call','turn/start','turn/end')]
print(f"\nturn {tn}: {len(evs)} events")
for e in evs[:22]:
    t=e['type']; dd=e['data']
    extra=''
    if t=='tool/call': extra=dd.get('name')
    if t=='assistant/message':
        parts=dd['message'].get('content') or []
        extra=','.join(p.get('type') for p in parts)
    if t=='compaction/end': extra=str(dd.get('error'))[:80]
    print(f"  {t:20s} {extra}")
