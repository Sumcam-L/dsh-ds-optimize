# -*- coding: utf-8 -*-
"""按 streak（一次沉默段）计数：每次沉默在多久之后才结束，以及按时间阈值会催多少次。"""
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

ends = []           # 每个 streak（>=1 tool step）结束时的时长
counts = {T: 0 for T in (60, 90, 120, 180, 300)}
turns_by_T = {T: 0 for T in (60, 90, 120, 180, 300)}
for p in byid.values():
    last_text = None; tool_steps = 0
    fired = set()
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            last_text = ts; tool_steps = 0; fired = set()
        elif ty == 'assistant/message' and ts:
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                if tool_steps >= 1 and last_text:
                    ends.append((ts - last_text) / 1000.0)
                last_text = ts; tool_steps = 0; fired = set()
            elif any(b.get('type') == 'tool-call' for b in parts):
                tool_steps += 1
                dur = (ts - last_text) / 1000.0 if last_text else 0
                for T in counts:
                    if dur > T and T not in fired:
                        fired.add(T); counts[T] += 1
        elif ty == 'turn/end':
            if tool_steps >= 0 and last_text:
                pass
            last_text = None; tool_steps = 0
ends.sort(); n = len(ends)
print(f"沉默段（>=1 tool step）总数: {n}")
for q in (0.5, 0.75, 0.9, 0.95):
    print(f"  时长 p{int(q*100)} = {ends[int(n*q)]:.0f}s")
print()
print(f"{'阈值':>6} {'触发次数':>8} {'占 streak %':>12}")
for T in sorted(counts):
    print(f"{T:6d} {counts[T]:8d} {100*counts[T]/max(n,1):11.1f}%")
