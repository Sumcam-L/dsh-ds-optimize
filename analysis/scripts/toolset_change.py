# -*- coding: utf-8 -*-
"""会话内工具集是否会变？变了就说明缓存被破坏过。"""
import os, json, hashlib, zstandard, io, sys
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

changed_sessions = 0; total = 0
change_counts = Counter()
for sid, p in byid.items():
    hashes = []
    for r in it(p):
        if r.get('type') != 'request/header': continue
        tls = (r.get('data') or {}).get('header', {}).get('tools') or []
        sig = hashlib.md5(json.dumps([t.get('name') for t in tls], sort_keys=True).encode()).hexdigest()
        hashes.append(sig)
    if len(hashes) < 2: continue
    total += 1
    uniq = len(set(hashes))
    change_counts[uniq] += 1
    if uniq > 1: changed_sessions += 1
print(f"有 >=2 次请求的会话: {total}")
print(f"  工具集中途变过的会话: {changed_sessions} ({100*changed_sessions/max(total,1):.1f}%)")
print(f"  每个会话内出现过的不同工具集数量分布: {change_counts.most_common()}")
