# -*- coding: utf-8 -*-
"""直接找"我只是问一下/没让你做"这类抱怨，看它上一轮发生了什么。"""
import os, json, re, zstandard, io, sys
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
# "我只是问/X而已/没让你做/不用做/谁说要做"
COMPLAIN = re.compile(r'(我只是(问|想|了解|要个)|我只是想(问|知道)|没让(你|我)|不用(做|改|实现)|谁说.{0,6}要做|我问的是|不要(动|改|做)|谁让你|我(又)?没(说|让)|只要.{0,4}(答案|答复|结论)|回答问题就|别(动手|做)的)')
MUT = {'write', 'edit', 'str_replace_editor', 'apply_patch'}
hits = []
for p in byid.values():
    recs = list(it(p))
    prev = None   # dict(tools, mut, text)
    cur = None
    for r in recs:
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start':
            cur = dict(tools=0, mut=0, q='', last='')
        elif ty == 'user/message' and cur is not None and cur['q'] == '':
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type') == 'text')
            cur['q'] = txt
            if COMPLAIN.search(txt) and prev is not None:
                hits.append((prev, txt.strip()[:110]))
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None:
            if ty == 'tool/call': cur['tools'] += 1
            if d.get('name') in MUT: cur['mut'] += 1
        elif ty == 'assistant/message' and cur is not None:
            parts = d['message'].get('content') or []
            t = ''.join((x.get('text') or '') for x in parts if x.get('type') == 'text').strip()
            if t: cur['last'] = t
        elif ty == 'turn/end':
            prev = cur
            cur = None
print(f'命中"我只是问/没让你做"类抱怨: {len(hits)} 次\n')
for prev, txt in hits[:16]:
    print(f"  上一轮: {prev['tools']:3d} 工具 / {prev['mut']} 次写 | 用户: {txt}")
