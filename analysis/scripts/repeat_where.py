# -*- coding: utf-8 -*-
"""那 46 个循环 turn 在哪个会话、哪几轮。会不会全是同一个病态会话。"""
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
    if isinstance(args, str):
        try: a = json.loads(args)
        except: a = {'raw': args}
    else: a = dict(args or {})
    if isinstance(a, dict):
        a.pop('description', None); a.pop('timeoutMs', None)
    return name + '\x00' + hashlib.md5(json.dumps(a, sort_keys=True, ensure_ascii=False).encode('utf8','replace')).hexdigest()
hits = []
for sid, p in byid.items():
    cs = []; turn = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start': cs = []; turn = d.get('turn')
        elif ty == 'tool/call': cs.append((fp(d.get('name'), d.get('arguments')), d.get('name')))
        elif ty == 'turn/end':
            if cs:
                c = Counter(x[0] for x in cs)
                m = c.most_common(1)[0]
                if m[1] >= 3:
                    name = next(n for f, n in cs if f == m[0])
                    hits.append((m[1], sid[:20], turn, name))
hits.sort(reverse=True)
print(f"命中 >=3 次的 turn: {len(hits)}")
print(f"涉及会话数: {len(set(h[1] for h in hits))}")
print(f"可省调用（超标部分）: {sum(max(0, h[0]-2) for h in hits)}")
print()
print("最严重的 12 个:")
for n, sid, turn, name in hits[:12]:
    print(f"  {n:3d} 次  {name:18s}  turn {turn:3d}  {sid}")
print()
by_name = Counter(h[3] for h in hits)
print("按工具:", by_name.most_common())
