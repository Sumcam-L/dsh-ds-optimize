# -*- coding: utf-8 -*-
"""P2 第三节：native(非 ptc) 模式下 progress_update 的可行性。"""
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
mode = Counter(); silent_by_mode = Counter(); turns_by_mode = Counter()
for p in byid.values():
    cur_mode = None; had = False; mode_at_turn = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'request/header':
            names = {x.get('name') for x in (d.get('header', {}).get('tools') or [])}
            cur_mode = 'ptc' if ('run_code' in names) else ('native' if names else 'unknown')
        elif ty == 'turn/start':
            had = False; mode_at_turn = cur_mode
        elif ty == 'assistant/message':
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                had = True
        elif ty == 'turn/end':
            if mode_at_turn:
                turns_by_mode[mode_at_turn] += 1
                if not had: silent_by_mode[mode_at_turn] += 1
            had = False
print("按执行器模式统计 turn 与『全程无文字』:")
for m in turns_by_mode:
    t = turns_by_mode[m]; s = silent_by_mode[m]
    print(f"  {m:8s} turns={t:5d}  无文字={s:4d} ({100*s/t:.1f}%)")
