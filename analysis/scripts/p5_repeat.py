# -*- coding: utf-8 -*-
"""重复调用复核：口径差异在哪。"""
import os, json, zstandard, io, sys, hashlib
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

def fp(name, args):
    return name + '|' + hashlib.md5(str(args).encode('utf8','replace')).hexdigest()

for thr in (2, 3):
    loop_turns = 0; turns = 0
    for p in byid.values():
        calls = []
        for r in it(p):
            ty = r.get('type'); d = r.get('data') or {}
            if ty == 'turn/start': calls = []
            elif ty == 'tool/call': calls.append(fp(d.get('name'), d.get('arguments')))
            elif ty == 'turn/end':
                turns += 1
                if calls and max(Counter(calls).values()) >= thr: loop_turns += 1
    print(f"单 turn 内完全相同调用 >= {thr} 次: {loop_turns}/{turns} = {100*loop_turns/max(turns,1):.2f}%")

# 累计型：同 turn 内任意一个调用出现 >=3 次（不看是否连续）
loop = 0; turns = 0; samples = []
for p in byid.values():
    calls = []
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start': calls = []
        elif ty == 'tool/call': calls.append((d.get('name'), str(d.get('arguments'))[:120]))
        elif ty == 'turn/end':
            turns += 1
            if calls:
                c = Counter(calls)
                top = c.most_common(1)[0]
                if top[1] >= 3:
                    loop += 1
                    if top[1] >= 20 and len(samples) < 5: samples.append((top[1], top[0][0]))
print(f"\n累计口径(参数截断120字符) >=3 次: {loop}/{turns} = {100*loop/max(turns,1):.2f}%")
for s in samples: print("  极端:", s)
