# -*- coding: utf-8 -*-
"""227 个 error 且无文字的 turn：错误是什么？用户看得到吗？"""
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
errs = Counter(); examples = []
for p in byid.values():
    had = False; pend = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start':
            had = False; pend = None
        elif ty == 'assistant/message':
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                had = True
        elif ty == 'agent/error':
            pend = d.get('error')
        elif ty == 'turn/end':
            if (d.get('reason') or {}).get('kind') == 'error':
                reason = d.get('reason') or {}
                blob = json.dumps(reason, ensure_ascii=False)[:200]
                errs[blob] += 1
                if not had and len(examples) < 5: examples.append(blob)
                if not had and pend: pass
            had = False
print("error turn 的 reason（前 10）:")
for k, v in errs.most_common(10):
    print(f"  {v:4d}  {k[:130]}")
