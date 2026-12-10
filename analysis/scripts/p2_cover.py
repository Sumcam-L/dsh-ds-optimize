# -*- coding: utf-8 -*-
"""N 步触发时：能覆盖多少"长沉默"，以及长沉默段最终是完成还是被中断。"""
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

streaks = []   # (len, end_kind)
for p in byid.values():
    streak = 0
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start':
            streak = 0
        elif ty == 'assistant/message':
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                if streak: streaks.append((streak, 'text'))
                streak = 0
            elif any(b.get('type') == 'tool-call' for b in parts):
                streak += 1
        elif ty == 'turn/end':
            k = (d.get('reason') or {}).get('kind')
            if streak: streaks.append((streak, k))
            streak = 0
lens = sorted(x[0] for x in streaks)
n = len(lens)
print(f"沉默段总数: {n}")
for L in (2, 3, 4, 5, 6, 8, 10):
    over = sum(1 for x in lens if x >= L)
    print(f"  >= {L:2d} 步: {over:5d} ({100*over/n:4.1f}%)")
print()
print("按结束方式看『长沉默(>=6步)』:")
for k, v in Counter(k for L, k in streaks if L >= 6).most_common():
    print(f"  {str(k):12s} {v}")
print()
print("按结束方式看『中等沉默(>=4步)』:")
for k, v in Counter(k for L, k in streaks if L >= 4).most_common():
    print(f"  {str(k):12s} {v}")
