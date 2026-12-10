# -*- coding: utf-8 -*-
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

combos = [(120, 99), (120, 8), (120, 6), (90, 8), (150, 8), (180, 6)]
res = {c: 0 for c in combos}; turns = {c: set() for c in combos}
for pi, p in enumerate(byid.values()):
    last = None; steps = 0; fired = set()
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            last = ts; steps = 0; fired = set()
        elif ty == 'assistant/message' and ts:
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                last = ts; steps = 0; fired = set()
            elif any(b.get('type') == 'tool-call' for b in parts):
                steps += 1
                dur = (ts - last) / 1000.0 if last else 0
                for c in combos:
                    T, S = c
                    if c in fired: continue
                    if dur > T or steps >= S:
                        fired.add(c); res[c] += 1; turns[c].add(pi)
        elif ty == 'turn/end':
            last = None; steps = 0
print(f"{'阈值':>18} {'触发次数':>9} {'覆盖 turn':>9}")
for c in combos:
    T, S = c
    lbl = f"沉默>{T}s" + (f" 或 >={S}步" if S < 99 else "")
    print(f"{lbl:>18} {res[c]:9d} {len(turns[c]):9d}")
