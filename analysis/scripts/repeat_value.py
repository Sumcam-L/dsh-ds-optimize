# -*- coding: utf-8 -*-
"""这些重复调用，返回结果是不是也一样？一样=纯浪费，不一样=在等状态变化。"""
import os, json, zstandard, io, sys, hashlib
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
    if isinstance(a, dict): a.pop('description', None); a.pop('timeoutMs', None)
    return name + '\x00' + hashlib.md5(json.dumps(a, sort_keys=True, ensure_ascii=False).encode('utf8','replace')).hexdigest()

same_result = 0; diff_result = 0; examples = []
for sid, p in byid.items():
    cs = []; turn = None; pending = {}; results = {}
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start': cs = []; turn = d.get('turn'); results = {}
        elif ty == 'tool/call':
            k = fp(d.get('name'), d.get('arguments'))
            cs.append((k, d.get('name'), d.get('callId')))
        elif ty == 'tool/result':
            cid = (d.get('message') or {}).get('toolCallId')
            txt = ' '.join(x.get('text') or '' for x in ((d.get('message') or {}).get('content') or []) if isinstance(x, dict))
            results[cid] = hashlib.md5(txt.encode('utf8','replace')).hexdigest()
        elif ty == 'turn/end':
            from collections import Counter
            c = Counter(k for k, _, _ in cs)
            for k, n in c.items():
                if n >= 3:
                    hs = [results.get(cid) for kk, _, cid in cs if kk == k and results.get(cid)]
                    if len(hs) >= 2:
                        if len(set(hs)) == 1: same_result += 1
                        else:
                            diff_result += 1
                            if len(examples) < 5:
                                examples.append((n, next(nm for kk, nm, _ in cs if kk == k)))
print(f"重复 >=3 次的调用组: 结果完全相同 {same_result}, 结果有变化 {diff_result}")
for e in examples: print("   变化:", e)
