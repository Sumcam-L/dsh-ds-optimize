# -*- coding: utf-8 -*-
"""707 个无文字 turn：它们是"干了活没说"还是"什么都没干"？结束后用户什么反应？"""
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
BOTHERED = re.compile(r'(继续|跑完了|然后呢|结果呢|怎么样了|你在干什么|说话|没反应|卡住|怎么不说话|？\?|？？)')
cat = Counter(); follow = Counter()
examples = []
for p in byid.values():
    cur = None; prev = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            cur = dict(tools=0, wrote=0, text=False, t0=ts, err=False)
        elif ty == 'assistant/message':
            parts = d['message'].get('content') or []
            if any((b.get('text') or '').strip() for b in parts if b.get('type') == 'text'):
                cur['text'] = True
        elif ty in ('tool/call', 'tool/ptc-dispatch'):
            if ty == 'tool/call': cur['tools'] += 1
            if d.get('name') in ('write', 'edit'): cur['wrote'] += 1
        elif ty == 'user/message' and cur is not None and prev is not None and prev['notext']:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type') == 'text')
            follow['喊/催' if BOTHERED.search(txt) else '正常继续'] += 1
        elif ty == 'turn/end':
            kind = (d.get('reason') or {}).get('kind')
            cur['notext'] = not cur['text']
            if cur['notext']:
                if kind != 'completed': cat[f'{kind} · 有工具动作' if cur['tools'] else f'{kind} · 无任何动作'] += 1
                else: cat[f'completed · 有工具动作({cur["tools"]}次, 写{cur["wrote"]})' if cur['tools'] else 'completed · 无任何动作'] += 1
                if len(examples) < 6 and cur['tools'] >= 3:
                    examples.append((cur['tools'], cur['wrote'], round(((ts - cur['t0']) / 1000.0) if cur['t0'] else 0)))
            prev = cur; cur = None
print("707 个『全程无文字』turn 的构成:")
for k, v in cat.most_common(12): print(f"  {v:5d}  {k}")
print()
print("用户看到后的下一句:", follow.most_common())
print()
print("(工具数, 写次数, 秒) 样例:", examples)
