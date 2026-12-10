# -*- coding: utf-8 -*-
"""定阈值：时间触发 vs 步数触发，各自的覆盖与代价。"""
import os, json, zstandard, io, sys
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

# 组合口径：N 步 且（或）时间
combos = [(3,0),(4,0),(5,0),(4,90),(4,120),(5,120),(5,180),(6,180)]
res = {c: 0 for c in combos}
for p in byid.values():
    last_text = None; steps = 0; fired = set()
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            last_text = ts; steps = 0; fired = set()
        elif ty == 'assistant/message' and ts:
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                last_text = ts; steps = 0; fired = set()
            elif any(b.get('type') == 'tool-call' for b in parts):
                steps += 1
                dur = (ts - last_text) / 1000.0 if last_text else 0
                for c in combos:
                    n, T = c
                    if c in fired: continue
                    if steps >= n or (T and dur > T):
                        fired.add(c); res[c] += 1
        elif ty == 'turn/end':
            last_text = None; steps = 0
print(f"{'组合(步数/秒)':>16} {'总触发次数':>10}")
for c in combos:
    n, T = c
    label = f"{n}步" + (f" 或 {T}s" if T else "（仅步数）")
    print(f"{label:>16} {res[c]:10d}")
