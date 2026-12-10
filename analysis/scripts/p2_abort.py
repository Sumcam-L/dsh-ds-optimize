# -*- coding: utf-8 -*-
"""P2 真正要治的到底是什么：用户在沉默多久后放弃？以及 13.9% 无文字 turn 的构成。"""
import os, json, zstandard, io, sys
from collections import Counter
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf8', errors='replace')
ROOT = os.path.expanduser("~/.dsh/sessions")
def it(p):
    d = zstandard.ZstdDecompressor()
    with open(p, 'rb') as f:
        r = d.stream_reader(f, read_across_frames=True); buf = b''
        while True:
            c = r.read(1 << 20)
            if not c: break
            buf += c
            while True:
                i = buf.find(b'\n')
                if i < 0: break
                line, buf = buf[:i], buf[i+1:]
                if line.strip():
                    try: yield json.loads(line)
                    except: pass
byid = {}
for dp, _, fns in os.walk(ROOT):
    for fn in fns:
        if not fn.endswith('.jsonl.zstd'): continue
        p = os.path.join(dp, fn); sid = os.path.basename(dp)
        if sid not in byid or os.path.getsize(p) > os.path.getsize(byid[sid]): byid[sid] = p

reason_by_text = Counter()
for p in byid.values():
    last_text = None; had_text = False; t0 = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            last_text = ts; had_text = False; t0 = ts
        elif ty == 'assistant/message' and ts:
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                last_text = ts; had_text = True
        elif ty == 'turn/end':
            kind = (d.get('reason') or {}).get('kind')
            silent = (ts - last_text) / 1000.0 if (last_text and ts) else 0
            bucket = '0-30s' if silent < 30 else '30-120s' if silent < 120 else '2-10min' if silent < 600 else '>10min'
            reason_by_text[(kind, '有文字' if had_text else '无文字', bucket)] += 1
            last_text = None
print("turn 结束方式 × 是否有文字 × 最后一次文字距结束的时长")
rows = sorted(reason_by_text.items(), key=lambda kv: -kv[1])
for (kind, txt, bucket), v in rows[:20]:
    print(f"  {str(kind):12s} {txt:6s} 沉默{bucket:8s} {v:5d}")
print()
ab = [(k, v) for k, v in reason_by_text.items() if k[0] == 'aborted']
print("aborted 的构成:", sum(v for _, v in ab), "总计")
for k, v in sorted(ab, key=lambda kv: -kv[1]):
    print(f"  {k[1]} 沉默{k[2]:8s} {v:5d}")
