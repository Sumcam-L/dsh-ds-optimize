# -*- coding: utf-8 -*-
"""按【时间】而不是步数来定触发阈值。"""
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

# 沉默时长：上一次"有文字"（或 turn 开始）到当前 step 结束
gaps = []
for p in byid.values():
    last_text = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            last_text = ts
        elif ty == 'assistant/message' and ts:
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                last_text = ts
            elif any(b.get('type') == 'tool-call' for b in parts) and last_text:
                gaps.append((ts - last_text) / 1000.0)
gaps.sort(); n = len(gaps)
print(f"每次 tool-only step 时的『已沉默时长』样本: {n}")
for q in (0.25, 0.5, 0.75, 0.9, 0.95, 0.99):
    print(f"  p{int(q*100):<2d} = {gaps[int(n*q)]:8.0f}s")
print()
for T in (60, 90, 120, 180, 300):
    over = sum(1 for g in gaps if g > T)
    print(f"  沉默 > {T:3d}s 的 tool step: {over:5d} ({100*over/n:4.1f}%)")
