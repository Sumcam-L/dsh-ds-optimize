# -*- coding: utf-8 -*-
"""硬循环闸：把口径彻底讲清楚，一次算完。"""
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

# 完整参数（不截断）的 md5
def fp_full(name, args):
    if not isinstance(args, str): args = json.dumps(args, sort_keys=True, ensure_ascii=False)
    return name + '\x00' + hashlib.md5(args.encode('utf8', 'replace')).hexdigest()

# 归一化：剔除 description / timeoutMs 后
def fp_norm(name, args):
    if isinstance(args, str):
        try: a = json.loads(args)
        except: return fp_full(name, args)
    else:
        a = dict(args or {})
    if isinstance(a, dict):
        a.pop('description', None); a.pop('timeoutMs', None)
    return name + '\x00' + hashlib.md5(json.dumps(a, sort_keys=True, ensure_ascii=False).encode('utf8','replace')).hexdigest()

for label, fp in (('完整参数(不截断)', fp_full), ('归一化(去description)', fp_norm)):
    for thr in (2, 3, 5):
        loop = 0; turns = 0; calls_excess = 0; worst = (0, '')
        for p in byid.values():
            cs = []
            for r in it(p):
                ty = r.get('type'); d = r.get('data') or {}
                if ty == 'turn/start': cs = []
                elif ty == 'tool/call': cs.append(fp(d.get('name'), d.get('arguments')))
                elif ty == 'turn/end':
                    turns += 1
                    if cs:
                        c = Counter(cs); m = c.most_common(1)[0]
                        if m[1] >= thr:
                            loop += 1
                            calls_excess += m[1] - (thr - 1)   # 超过阈值的可省调用数
                            if m[1] > worst[0]: worst = (m[1], m[0].split('\x00')[0])
        print(f"{label:22s} 阈值{thr}: {loop:5d}/{turns} turn = {100*loop/max(turns,1):5.2f}%  "
              f"可省调用 {calls_excess:6d}  最严重 {worst[0]:3d}次({worst[1]})")
    print()
