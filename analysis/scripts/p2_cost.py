# -*- coding: utf-8 -*-
"""如果按 N 步触发催一句，会催多少次？以及催出来的文字有多长（值不值当）。"""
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

for N in (3, 4, 5, 6, 8):
    fired = 0           # 需要催的 streak 数
    turns_fired = 0
    for p in byid.values():
        streak = 0; fired_this_turn = False
        for r in it(p):
            ty = r.get('type'); d = r.get('data') or {}
            if ty == 'turn/start':
                streak = 0; fired_this_turn = False
            elif ty == 'assistant/message':
                parts = d['message'].get('content') or []
                has_text = any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text')
                has_tool = any(b.get('type') == 'tool-call' for b in parts)
                if has_text:
                    streak = 0
                elif has_tool:
                    streak += 1
                    if streak == N:
                        fired += 1
                        if not fired_this_turn:
                            fired_this_turn = True
                            turns_fired += 1
            elif ty == 'turn/end':
                streak = 0
    print(f"阈值 {N} 步: 触发 {fired} 次，覆盖 {turns_fired} 个 turn")

# 模型在 pace 之后写的那段文字有多长
lens = []
for p in byid.values():
    streak = 0; pending = False
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start': streak = 0; pending = False
        elif ty == 'assistant/message':
            parts = d['message'].get('content') or []
            txt = ''.join((b.get('text') or '') for b in parts if b.get('type') == 'text').strip()
            if txt:
                if pending: lens.append(len(txt))
                pending = False; streak = 0
            elif any(b.get('type') == 'tool-call' for b in parts):
                streak += 1
                if streak >= 4: pending = True
lens.sort()
n = len(lens)
if n:
    print(f"\n沉默之后第一段文字的长度: n={n} p25={lens[n//4]} p50={lens[n//2]} p75={lens[n*3//4]}")
    print(f"  极短 (<40 字，等于敷衍): {sum(1 for x in lens if x<40)} ({100*sum(1 for x in lens if x<40)/n:.0f}%)")
