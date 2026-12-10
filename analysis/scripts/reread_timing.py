# -*- coding: utf-8 -*-
"""重复读：同 turn 内 vs 跨 turn，以及中间隔了多少步。"""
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

same_turn = 0; cross_turn = 0; same_arg = 0; diff_arg = 0
gap_steps = []
compaction_after = 0
for p in byid.values():
    seen = {}       # path -> (step_index, offset, limit)
    step_no = 0
    last_compaction_step = -1
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'compaction/start':
            last_compaction_step = step_no
        elif ty == 'step/start':
            step_no += 1
        elif ty == 'tool/call' and d.get('name') == 'read':
            try:
                a = json.loads(d.get('arguments') or '{}')
            except Exception:
                continue
            path = a.get('file_path')
            if not path: continue
            key = (path, a.get('offset'), a.get('limit'))
            if path in seen:
                prev_step, poff, plim = seen[path]
                gap_steps.append(step_no - prev_step)
                if prev_step // 1 == step_no // 1 and False: pass
                # 用 turn 判定：call 的 turn 字段
                same_arg += 1 if (poff == a.get('offset') and plim == a.get('limit')) else 0
                diff_arg += 0 if (poff == a.get('offset') and plim == a.get('limit')) else 1
                if prev_step >= last_compaction_step: same_turn += 1
                else: cross_turn += 1
                if last_compaction_step > prev_step: compaction_after += 1
            seen[path] = (step_no, a.get('offset'), a.get('limit'))

tot = same_turn + cross_turn
print(f"重复读总次数: {tot}")
print(f"  上一次读发生在最近一次 compaction 之后（=仍在上下文里）: {same_turn} ({100*same_turn/max(tot,1):.1f}%)")
print(f"  上一次读已被 compaction 遮蔽（=上下文里可能已经没了）: {cross_turn} ({100*cross_turn/max(tot,1):.1f}%)")
print(f"  参数完全相同（path+offset+limit）: {same_arg}   参数不同: {diff_arg}")
gap_steps.sort()
n = len(gap_steps)
if n:
    print(f"  两次读之间隔的步数: p50={gap_steps[n//2]} p90={gap_steps[int(n*0.9)]} max={gap_steps[-1]}")
    for lim in (1, 3, 10):
        c = sum(1 for g in gap_steps if g <= lim)
        print(f"    隔 ≤{lim} 步的占比: {c} ({100*c/n:.1f}%)")
