# -*- coding: utf-8 -*-
"""按步计数的阈值：连续 M 步只有工具没有文字，触发多少次、覆盖多少 turn。"""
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

# 只统计 completed 的 turn（正常完成），避免把中断/报错算进去
print(f"{'连续步数阈值':>12} {'触发次数':>9} {'覆盖turn':>9} {'占completed%':>13}")
res = {}
for M in (3, 4, 5, 6, 8, 10, 12):
    fired = 0; turns_hit = 0; completed = 0
    for p in byid.values():
        cur = None; steps = 0; hit = False; kind = None
        for r in it(p):
            ty = r.get('type'); d = r.get('data') or {}
            if ty == 'turn/start':
                cur = d.get('turn'); steps = 0; hit = False; kind = None
            elif ty == 'assistant/message':
                parts = d['message'].get('content') or []
                if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                    steps = 0
                elif any(b.get('type') == 'tool-call' for b in parts):
                    steps += 1
                    if steps == M:
                        fired += 1
                        if not hit: hit = True; turns_hit += 1
            elif ty == 'turn/end':
                kind = (d.get('reason') or {}).get('kind')
                if kind == 'completed': completed += 1
                cur = None
    res[M] = (fired, turns_hit, completed)
    print(f"{M:12d} {fired:9d} {turns_hit:9d} {100*turns_hit/max(completed,1):12.1f}%")
