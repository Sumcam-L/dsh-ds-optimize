# -*- coding: utf-8 -*-
"""P5 三条的依据复核（去重后）。"""
import os, json, zstandard, io, sys, hashlib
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

# ① 重复调用
loop_turns = 0; turns = 0; worst = (0, None)
for p in byid.values():
    cur = None; calls = []
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start':
            calls = []; cur = d.get('turn')
        elif ty == 'tool/call':
            calls.append((d.get('name'), hashlib.md5(str(d.get('arguments')).encode('utf8','replace')).hexdigest()))
        elif ty == 'turn/end':
            turns += 1
            if calls:
                c = Counter(calls)
                m = max(c.values())
                if m >= 3:
                    loop_turns += 1
                    if m > worst[0]: worst = (m, c.most_common(1)[0][0][0])
print(f"① 重复调用: {loop_turns}/{turns} turn 有 >=3 次完全相同调用 ({100*loop_turns/max(turns,1):.1f}%)")
print(f"   最严重: 单 turn {worst[0]} 次相同调用, 工具={worst[1]}")

# ② 结果体积
sizes = []; 
for p in byid.values():
    for r in it(p):
        if r.get('type') != 'tool/result': continue
        msg = r.get('data', {}).get('message') or {}
        c = msg.get('content') or []
        sizes.append(sum(len(x.get('text') or '') for x in c if isinstance(x, dict)))
sizes.sort(); n = len(sizes)
print(f"② 工具结果 n={n}: p50={sizes[n//2]} p90={sizes[int(n*.9)]} p99={sizes[int(n*.99)]} max={sizes[-1]}")
print(f"   总计 {sum(sizes)/1e6:.1f}M 字符")
big = sum(1 for x in sizes if x > 8192)
print(f"   超过现有 pruner 阈值 8192 字符的: {big} ({100*big/n:.1f}%)")

# ③ 重试
rt = Counter(); rq = Counter()
for p in byid.values():
    model = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'request/header':
            cfg = (d.get('header') or {}).get('config') or {}
            model = f"{cfg.get('provider')}/{cfg.get('model')}"
            rq[model] += 1
        elif ty == 'llm/retry':
            rt[model] += 1
print(f"③ 重试 {sum(rt.values())} 次 / {sum(rq.values())} 请求 = {sum(rt.values())/max(sum(rq.values()),1):.2f}/请求")
for m, v in rt.most_common(6):
    print(f"   {v:5d}/{rq[m]:4d} = {v/max(rq[m],1):5.1f}  {m}")
