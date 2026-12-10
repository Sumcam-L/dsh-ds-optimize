# -*- coding: utf-8 -*-
"""缓存命中率的真实分布：看大 prompt 到底有没有吃到缓存。"""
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
rows = []
for p in byid.values():
    for r in it(p):
        if r.get('type') != 'assistant/message': continue
        u = (r.get('data') or {}).get('usage') or {}
        inp = u.get('inputTokens') or 0; cache = u.get('cacheReadTokens') or 0
        tot = inp + cache
        if tot > 0: rows.append((tot, cache, cache / tot))
rows.sort()
n = len(rows)
print(f"样本 {n}")
for q in (.5, .75, .9):
    t, c, ratio = rows[int(n*q)]
    print(f"  p{int(q*100)}: 上下文 {t:7d} tok, 其中命中缓存 {c:7d} ({ratio*100:.1f}%)")
hi = [r for r in rows if r[0] > 150000]
print(f"\n上下文 >150k 的 {len(hi)} 条里，缓存命中率 p50 = {sorted(x[2] for x in hi)[len(hi)//2]*100:.1f}%")
lo = [r for r in rows if r[0] < 20000]
if lo:
    print(f"上下文 <20k 的 {len(lo)} 条里，缓存命中率 p50 = {sorted(x[2] for x in lo)[len(lo)//2]*100:.1f}%")
