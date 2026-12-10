# -*- coding: utf-8 -*-
"""最终口径：只看 completed 的 turn，沉默有多严重；以及 turn 收尾兜底还剩多少价值。"""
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

comp = 0; comp_notext = 0; comp_long_silence = 0
streaks = []
for p in byid.values():
    t0 = None; had = False; last = None; streak = 0
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            t0 = ts; had = False; last = ts; streak = 0
        elif ty == 'assistant/message' and ts:
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                if streak > 0: streaks.append(streak)
                had = True; last = ts; streak = 0
            elif any(b.get('type') == 'tool-call' for b in parts):
                streak += 1
        elif ty == 'turn/end':
            if (d.get('reason') or {}).get('kind') == 'completed':
                comp += 1
                if not had: comp_notext += 1
                elif last and ts and (ts - last) / 1000.0 > 300: comp_long_silence += 1
            if streak > 0: streaks.append(streak)
            streak = 0; t0 = None
print(f"completed turn: {comp}")
print(f"  其中全程无文字: {comp_notext} ({100*comp_notext/max(comp,1):.2f}%)")
print(f"  有文字但最后一次文字距结束 > 5min: {comp_long_silence}")
print()
streaks.sort(); n = len(streaks)
print(f"正常完成的完成过程中，沉默段（tool-only steps）: n={n}")
if n:
    print(f"  长度 p50={streaks[n//2]} p75={streaks[n*3//4]} p90={streaks[int(n*.9)]} max={streaks[-1]}")
    print(f"  >=4 步的: {sum(1 for x in streaks if x>=4)} ({100*sum(1 for x in streaks if x>=4)/n:.0f}%)")
