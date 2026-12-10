# -*- coding: utf-8 -*-
"""P2 口径复核：沉默段在不同 preset/模型下的分布，以及"没有文字但最终有答案"的比例。"""
import os, json, zstandard, io, sys
from collections import Counter, defaultdict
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

streak_hist = Counter()
turn_no_text = 0; turn_total = 0
no_text_but_answer = 0
nudge_gap = []      # 从 turn 开始到"该催"的时刻
by_steps = Counter()  # 第几步开始催（工具步计）
first_text_step = []
for p in byid.values():
    recs = list(it(p))
    if not recs: continue
    t0 = None; step_tools = 0; had_text = False; streak = 0
    for r in recs:
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            t0 = ts; step_tools = 0; had_text = False; streak = 0; turn_total += 1
        elif ty == 'assistant/message':
            parts = d['message'].get('content') or []
            has_text = any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text')
            has_tool = any(b.get('type') == 'tool-call' for b in parts)
            if has_text:
                if streak >= 3: streak_hist[streak] += 1
                if not had_text: first_text_step.append(step_tools)
                streak = 0; had_text = True
            elif has_tool:
                streak += 1; step_tools += 1
        elif ty == 'turn/end':
            if streak >= 3: streak_hist[streak] += 1
            if not had_text:
                turn_no_text += 1
                # 该轮是否有工具动作（= 干了活但没说话）
                if step_tools > 0: no_text_but_answer += 1
            streak = 0
print(f"turn 总数: {turn_total}")
print(f"  全程无文字: {turn_no_text} ({100*turn_no_text/max(turn_total,1):.1f}%)")
print(f"    其中至少调了一次工具（=干了活没汇报）: {no_text_but_answer}")
print()
print("沉默段长度分布（连续多少个 tool-only step 之后才出文字）:")
for k in sorted(streak_hist):
    if k <= 30: print(f"   {k:3d} 步: {streak_hist[k]}")
print(f"   >30 步合计: {sum(v for k,v in streak_hist.items() if k>30)}")
fs = sorted(first_text_step)
if fs:
    n = len(fs)
    print(f"\n首字出现在第几个工具步之后: p50={fs[n//2]} p75={fs[n*3//4]} p90={fs[int(n*0.9)]} max={fs[-1]}")
    print(f"  第 0 步就出字（直接回答）: {sum(1 for x in fs if x==0)} ({100*sum(1 for x in fs if x==0)/n:.1f}%)")
