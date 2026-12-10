# -*- coding: utf-8 -*-
"""aborted 且无文字的 464 次：断在什么工具上、跑了多久。"""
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
tool = Counter(); dur = []; inflight = []
for p in byid.values():
    t0 = None; had_text = False; pending = {}
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            t0 = ts; had_text = False; pending = {}
        elif ty == 'assistant/message' and ts:
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                had_text = True
        elif ty == 'tool/call':
            pending[d.get('callId')] = (d.get('name'), ts)
        elif ty == 'tool/result':
            cid = (d.get('message') or {}).get('toolCallId')
            pending.pop(cid, None)
        elif ty == 'turn/end':
            kind = (d.get('reason') or {}).get('kind')
            if kind == 'aborted' and not had_text:
                if pending:
                    nm, st = list(pending.values())[-1]
                    tool[nm] += 1
                    if st and ts: inflight.append((ts - st) / 1000.0)
                if t0 and ts: dur.append((ts - t0) / 1000.0)
            pending = {}
inflight.sort(); dur.sort()
print("aborted 且全程无文字 —— 中断时正在跑的工具:")
for nm, v in tool.most_common(10): print(f"  {v:5d}  {nm}")
if inflight:
    n = len(inflight)
    print(f"\n那个工具已运行: p50={inflight[n//2]:.0f}s p90={inflight[int(n*0.9)]:.0f}s max={inflight[-1]:.0f}s")
if dur:
    n = len(dur)
    print(f"整个 turn 已跑: p50={dur[n//2]:.0f}s p90={dur[int(n*0.9)]:.0f}s")
