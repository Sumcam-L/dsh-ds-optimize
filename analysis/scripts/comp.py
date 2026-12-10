# -*- coding: utf-8 -*-
import json, os, sys, io
from collections import Counter
import zstandard
sys.stdout=io.TextIOWrapper(sys.stdout.buffer,encoding='utf8',errors='replace')
p=r"C:\Users\Sumcam\.dsh\sessions\--e-Sumcam-Desktop-AE-AssetEditor--\session-4b72cc6b-17c4-4a4f-90e4-f21b4fd2ffa5\session.v4.jsonl.zstd"
d=zstandard.ZstdDecompressor()
recs=[]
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
print("records",len(recs))
c=Counter(r.get('type') for r in recs)
print(c.most_common(12))
# look at compaction/summary sizes and turns
cs=[r for r in recs if r.get('type')=='compaction/start']
print("compaction/start turns:", Counter(r['data'].get('turn') for r in cs).most_common(10))
sums=[r for r in recs if r.get('type')=='compaction/summary']
print("summaries",len(sums))
for s in sums[:3]:
    dd=s['data']
    txt=' '.join(x.get('text') or '' for x in (dd.get('summary') or []) if isinstance(x,dict))
    print("  turn",dd.get('turn'),"shadowedTokens",dd.get('shadowedTokenCount'),"summaryChars",len(txt),"usage",dd.get('usage'))
# find error field in compaction/end
ends=[r for r in recs if r.get('type')=='compaction/end']
print("compaction/end with error:", sum(1 for e in ends if e['data'].get('error')))
for e in ends[:3]:
    print("  ", json.dumps(e['data'],ensure_ascii=False)[:300])
