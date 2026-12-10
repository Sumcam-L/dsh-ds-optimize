# -*- coding: utf-8 -*-
"""pureQ 长尾（11+ 工具）到底是什么问题？以及"答案已在上下文"的可验证性。"""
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
Q = re.compile(r'(为什么|为啥|是什么|什么是|怎么(回事|样|办)|如何|哪(个|些|里|儿)|是不是|能不能|可不可以|有没有|会不会|对不对|是否|多少|几个|请问|想问|请教|吗[？?]?$|呢[？?]?$)')
REQ = re.compile(r'(帮我|给我|去做|做(一)?个|写(一)?(个|下)?|实现|修改|修复|创建|删除|安装|部署|跑一下|执行|重构|优化(一下)?|加上|添加|生成|导出|提交|推送|替换|迁移|补上|搞定|搞一下|弄一下|搞个|看看|看下|看一下|开始|继续|动手|检查|查一下|核对|试试|试一下|测试|清理|整理|改成|换成)')
tail = []; mid = []
for p in byid.values():
    cur = None; t0 = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            cur = dict(kind=None, q='', tools=0, ft=None) ; t0 = ts
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type') == 'text')
            q = bool(Q.search(txt)) or txt.rstrip().endswith(('?', '？'))
            cur['kind'] = 'pureQ' if (q and not REQ.search(txt)) else 'other'
            cur['q'] = txt.strip()[:120]
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None:
            if ty == 'tool/call': cur['tools'] += 1
        elif ty == 'assistant/message' and cur is not None:
            parts = d['message'].get('content') or []
            if any((x.get('text') or '').strip() for x in parts if x.get('type') == 'text') and cur['ft'] is None:
                cur['ft'] = cur['tools']
        elif ty == 'turn/end' and cur is not None:
            if cur['kind'] == 'pureQ':
                dur = (ts - t0) / 1000.0 if t0 else 0
                row = (cur['tools'], round(dur), cur['ft'], cur['q'])
                (tail if cur['tools'] >= 11 else mid).append(row)
            cur = None
print(f"pureQ 长尾 (>=11 工具): {len(tail)} 轮")
print("  其中首答前就已调 >=5 工具的:", sum(1 for r in tail if r[2] is not None and r[2] >= 5))
print("  首答在 0-2 工具内的（先答后查）:", sum(1 for r in tail if r[2] is not None and r[2] <= 2))
print()
print("最长的 12 个（工具数 | 秒 | 首答前工具数 | 原话）:")
for r in sorted(tail, key=lambda x: -x[0])[:12]:
    print(f"  {r[0]:3d} | {r[1]:5d}s | #{r[2]} | {r[3][:78]}")
