# -*- coding: utf-8 -*-
"""pureQ 轮：先答还是先干？以及"先干"的那些最后有没有给出答案。"""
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
stats = Counter()
early = []   # 先干后答
for p in byid.values():
    cur = None; t0 = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            cur = dict(kind=None, q='', tools=0, ft=None, last_text='', ntools_before_first_text=0)
            t0 = ts
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type') == 'text')
            q = bool(Q.search(txt)) or txt.rstrip().endswith(('?', '？'))
            cur['kind'] = 'pureQ' if (q and not REQ.search(txt)) else 'other'
            cur['q'] = txt.strip()[:90]
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None:
            if ty == 'tool/call': cur['tools'] += 1
        elif ty == 'assistant/message' and cur is not None:
            parts = d['message'].get('content') or []
            txt = ''.join((x.get('text') or '') for x in parts if x.get('type') == 'text').strip()
            if txt:
                if cur['ft'] is None:
                    cur['ft'] = cur['tools']
                cur['last_text'] = txt
        elif ty == 'turn/end' and cur is not None:
            if cur['kind'] == 'pureQ':
                dur = (ts - t0) / 1000.0 if t0 else 0
                if cur['ft'] == 0:
                    stats['先答(0工具就给文字)'] += 1
                elif cur['ft'] is not None:
                    stats['中间答(先调了工具)'] += 1
                    if cur['ft'] >= 5: stats['  其中首答前已 ≥5 工具'] += 1
                else:
                    stats['全程没文字'] += 1
                stats['合计'] += 1
                if cur['ft'] is not None and cur['ft'] >= 5:
                    early.append((cur['ft'], cur['tools'], round(dur), cur['q'], cur['last_text'][:60]))
            cur = None
for k, v in stats.items():
    print(f"  {k:28s} {v}")
print()
print("首答拖到 ≥5 次工具之后的案例（首答前工具 | 总工具 | 秒 | 问句 | 最终答案开头）:")
for r in sorted(early, key=lambda x: -x[0])[:10]:
    print(f"  {r[0]:3d} | {r[1]:3d} | {r[2]:5d}s | {r[3][:52]}")
    print(f"        答: {r[4][:70]}")
