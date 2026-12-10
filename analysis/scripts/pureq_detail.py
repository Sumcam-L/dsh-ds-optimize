# -*- coding: utf-8 -*-
"""P4 复核：pureQ 轮里到底做了什么写操作、写前问没问过、以及"首答前工具数"的分布。"""
import os, json, re, zstandard, io, sys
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

Q = re.compile(r'(为什么|为啥|是什么|什么是|怎么(回事|样|办)|如何|哪(个|些|里|儿)|是不是|能不能|可不可以|有没有|会不会|对不对|是否|多少|几个|请问|想问|请教|吗[？?]?$|呢[？?]?$)')
REQ = re.compile(r'(帮我|给我|去做|做(一)?个|写(一)?(个|下)?|实现|修改|修复|创建|删除|安装|部署|跑一下|执行|重构|优化(一下)?|加上|添加|生成|导出|提交|推送|替换|迁移|补上|搞定|搞一下|弄一下|搞个|看看|看下|看一下|开始|继续|动手|检查|查一下|核对|试试|试一下|测试|清理|整理|改成|换成)')
MUT = {'write', 'edit', 'str_replace_editor', 'apply_patch', 'ops_write', 'ops_edit',
       'notebook_edit', 'write_file', 'create_file', 'delete_file'}
MUT_SHELL = re.compile(r'\b(cat\s*>|tee\s|sed\s+-i|rm\s|mv\s|mkdir|touch\s|npm\s+i|pip\s+install|git\s+(commit|push|checkout|reset))')

rows = []
for p in byid.values():
    cur = None; t0 = None
    asked = False
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            cur = dict(kind=None, q='', mut=None, asked=False, tools=0, ft=None,
                       dur=0, mut_before_ask=False, first_tool=None, paths=[])
            t0 = ts; asked = False
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type') == 'text')
            q = bool(Q.search(txt)) or txt.rstrip().endswith(('?', '？'))
            req = bool(REQ.search(txt))
            cur['kind'] = 'pureQ' if (q and not req) else ('Q+req' if q else ('req' if req else 'other'))
            cur['q'] = txt.strip()[:110]
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None:
            if ty == 'tool/call': cur['tools'] += 1
            nm = d.get('name')
            if cur['first_tool'] is None: cur['first_tool'] = nm
            if nm == 'ask_user_question':
                cur['asked'] = True
            hit = None
            if nm in MUT: hit = nm
            elif nm in ('bash', 'pwsh', 'ops_bash'):
                try: a = json.loads(d.get('arguments') or '{}')
                except: a = {}
                if MUT_SHELL.search(a.get('command') or ''): hit = 'shell'
            if hit and cur['mut'] is None:
                cur['mut'] = hit
                cur['mut_before_ask'] = not cur['asked']
                try:
                    a = json.loads(d.get('arguments') or '{}')
                    cur['paths'].append(a.get('file_path') or a.get('path') or '')
                except: pass
        elif ty == 'assistant/message' and cur is not None:
            parts = d['message'].get('content') or []
            if any((x.get('text') or '').strip() for x in parts if x.get('type') == 'text') and cur['ft'] is None:
                cur['ft'] = cur['tools']
        elif ty == 'turn/end' and cur is not None:
            cur['dur'] = (ts - t0) / 1000.0 if t0 else 0
            rows.append(cur)
            cur = None

pq = [r for r in rows if r['kind'] == 'pureQ']
print(f"pureQ 轮: {len(pq)}")
mut = [r for r in pq if r['mut']]
print(f"  发生了写操作: {len(mut)} ({100*len(mut)/max(len(pq),1):.1f}%)")
print(f"    其中【写之前没问过用户】: {len([r for r in mut if r['mut_before_ask']])}")
print(f"    其中【先 ask_user_question 再写】: {len([r for r in mut if not r['mut_before_ask']])}")
print()
print("写操作类型:", Counter(r['mut'] for r in mut).most_common())
print("第一个工具是写工具的比例:", sum(1 for r in mut if r['ft'] is None or r['ft'] == 0))
print()
ft = [r['ft'] for r in pq if r['ft'] is not None]
ft.sort()
def q(a, p): return a[int(len(a)*p)] if a else 0
print(f"首答前工具数: p50={q(ft,.5)} p90={q(ft,.9)} max={max(ft) if ft else 0}")
print(f"  首答前 0 工具: {sum(1 for x in ft if x==0)} ({100*sum(1 for x in ft if x==0)/max(len(ft),1):.0f}%)")
print()
# 这些写操作落在什么文件上
print("被写文件 top10:")
for path, n in Counter(p for r in mut for p in r['paths'] if p).most_common(10):
    print(f"  {n:3d}  {path[-80:]}")
