# -*- coding: utf-8 -*-
"""收紧口径：纯问句(无任何请求动词) 里发生写操作 / 首答太晚 的比例。"""
import json, os, re, sys, io
from collections import Counter, defaultdict
import zstandard
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf8', errors='replace')
ROOT = os.path.expanduser("~/.dsh/sessions")

def iter_records(path):
    d = zstandard.ZstdDecompressor()
    with open(path, 'rb') as f:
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

Q_CN = re.compile(r'(为什么|为啥|是什么|什么是|怎么(回事|样|办)|如何|哪(个|些|里|儿)|是不是|能不能|可不可以|有没有|会不会|对不对|是否|多少|几个|请问|想问|请教|吗[？?]?$|呢[？?]?$)')
# 任何形式的"请求动词"都算需求，一律排除
REQ = re.compile(r'(帮我|给我|去做|做(一)?个|写(一)?(个|下)?|实现|修改|修复|创建|删除|安装|部署|跑一下|执行|重构|优化(一下)?|加上|添加|生成|导出|提交|推送|替换|迁移|补上|搞定|搞一下|弄一下|搞个|看看|看下|看一下|开始|继续|动手|检查|查一下|核对|试试|试一下|测试|清理|整理|改成|换成)')
MUT_TOOLS = {'write', 'edit', 'str_replace_editor', 'apply_patch', 'ops_write', 'ops_edit'}
MUT_CMD = re.compile(r'\b(cat\s*>|tee\s|sed\s+-i|rm\s|mv\s|mkdir|touch\s|npm\s+i|pip\s+install|git\s+(commit|push|checkout|reset))')

stat = defaultdict(lambda: dict(n=0, mut=0, late5=0, late10=0, notext=0, tools=0))
ex = []
for path in byid.values():
    cur = None; t0 = None
    for r in iter_records(path):
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            cur = dict(kind=None, q='', mut=False, first_text=None, tools=0, dur=0); t0 = ts
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type') == 'text')
            q = bool(Q_CN.search(txt)) or txt.rstrip().endswith(('?', '？'))
            req = bool(REQ.search(txt))
            cur['kind'] = 'pureQ' if (q and not req) else ('Q+req' if (q and req) else ('req' if req else 'other'))
            cur['q'] = txt.strip()[:100]
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None:
            if ty == 'tool/call': cur['tools'] += 1
            nm = d.get('name')
            if nm in MUT_TOOLS: cur['mut'] = True
            elif nm in ('bash', 'pwsh', 'ops_bash'):
                try: a = json.loads(d.get('arguments') or '{}')
                except: a = {}
                if MUT_CMD.search(a.get('command') or ''): cur['mut'] = True
        elif ty == 'assistant/message' and cur is not None:
            parts = d['message'].get('content') or []
            if any((p.get('text') or '').strip() for p in parts if p.get('type') == 'text') and cur['first_text'] is None:
                cur['first_text'] = cur['tools']
        elif ty == 'turn/end' and cur is not None:
            if cur['kind']:
                cur['dur'] = (ts - t0) / 1000.0 if t0 else 0
                s = stat[cur['kind']]; s['n'] += 1; s['tools'] += cur['tools']
                if cur['mut']:
                    s['mut'] += 1
                    if cur['kind'] == 'pureQ' and len(ex) < 18: ex.append((cur['tools'], round(cur['dur']), cur['q']))
                ft = cur['first_text']
                if ft is None: s['notext'] += 1
                elif ft >= 5: s['late5'] += 1
                elif ft >= 10: s['late10'] += 1
            cur = None

print("=== 意图 × 行为（收紧口径）===")
print(f"{'kind':8s} {'turns':>6} {'写操作%':>8} {'首答前≥5工具%':>13} {'无文字%':>8} {'工具/轮':>8}")
for k in ('pureQ', 'Q+req', 'req', 'other'):
    s = stat.get(k)
    if not s or not s['n']: continue
    print(f"{k:8s} {s['n']:6d} {100*s['mut']/s['n']:7.1f}% {100*s['late5']/s['n']:12.1f}% "
          f"{100*s['notext']/s['n']:7.1f}% {s['tools']/s['n']:8.2f}")
print("=== pure-Q turns that mutated first ===")

for t, dur, q in ex[:14]:
    print(f"  {t:3d}工具 {dur:5d}s | {q}")
