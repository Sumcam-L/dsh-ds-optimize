# -*- coding: utf-8 -*-
"""找还没覆盖的优化点：重复声明、声明但从不用的工具、shell 启动开销。"""
import os, json, zstandard, io, sys, re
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

# ① 重复的工具声明（从 system prompt 的 SDK 块里数）
dup_sessions = 0
dup_names = Counter()
for p in byid.values():
    sysp = None
    for r in it(p):
        if r.get('type') == 'system/message':
            sysp = ''.join(x.get('text') or '' for x in (r['data']['message'].get('content') or []) if x.get('type')=='text')
            break
    if not sysp or '## Writing code for run_code' not in sysp: continue
    names = re.findall(r'\n  ([A-Za-z_][\w]*): \{', sysp)
    c = Counter(names)
    d = {k: v for k, v in c.items() if v > 1}
    if d:
        dup_sessions += 1
        for k, v in d.items(): dup_names[k] += 1

print("=== ① 重复声明的工具 ===")
print(f"有重复声明的会话: {dup_sessions}")
for k, v in dup_names.most_common(12):
    print(f"   {k:24s} 在 {v} 个会话里重复")

# ② 声明但从未调用的工具（按会话聚合）
declared = Counter(); used = set()
for p in byid.values():
    sysp = None
    for r in it(p):
        t = r.get('type'); d = r.get('data') or {}
        if t == 'system/message':
            sysp = ''.join(x.get('text') or '' for x in (d['message'].get('content') or []) if x.get('type')=='text')
        elif t in ('tool/call','tool/ptc-dispatch'):
            used.add(d.get('name'))
        elif t == 'request/header':
            pass
    if sysp and '## Writing code for run_code' in sysp:
        for n in set(re.findall(r'\n  ([A-Za-z_][\w]*): \{', sysp)):
            declared[n] += 1

print("\n=== ② 声明次数最多的 15 个『零调用』工具 ===")
never = [(n, c) for n, c in declared.items() if n not in used]
for n, c in sorted(never, key=lambda x: -x[1])[:15]:
    print(f"   {c:4d} 个会话声明  {n}")
print(f"   总共 {len(never)} 个工具从未被调用")
