# -*- coding: utf-8 -*-
"""硬信号：问句轮里发生了写操作 = 把提问当需求做了。"""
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

Q_CN  = re.compile(r'(为什么|为啥|是什么|什么是|怎么(回事|样|办)|如何|哪(个|些|里|儿)|是不是|能不能|可不可以|有没有|会不会|对不对|是否|多少|几个|请问|想问|请教|吗[？?]?$|呢[？?]?$)')
CMD   = re.compile(r'(帮我|给我|去做|实现|修改|修复|写一(个|下)|创建|删除|安装|部署|跑一下|执行|重构|优化一下|加上|生成|导出|提交|推送|替换|迁移|补上|搞定|搞一下|弄一下|开始|继续|动手)')
# 内层 run_code 里的写操作（ptc 模式下真正的写入途径）
MUT_TOOLS = {'write', 'edit', 'str_replace_editor', 'apply_patch', 'ops_write', 'ops_edit',
             'notebook_edit', 'write_file', 'create_file', 'delete_file'}
MUT_CMD = re.compile(r'\b(cat\s*>|tee\s|>\s*[A-Za-z]:[\/]|sed\s+-i|rm\s|mv\s|cp\s|mkdir|touch\s|npm\s+i|pip\s+install|git\s+(commit|push|checkout|reset))')

stat = defaultdict(lambda: dict(n=0, mut=0, mutturn=Counter(), tools=0))
examples = []
for path in byid.values():
    cur = None
    for r in iter_records(path):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start':
            cur = dict(kind=None, q='', mut=False, mutwhat=Counter(), tools=0)
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type') == 'text')
            q = bool(Q_CN.search(txt)) or txt.rstrip().endswith(('?', '？'))
            c = bool(CMD.search(txt))
            cur['kind'] = 'question' if (q and not c) else ('mixed' if (q and c) else ('task' if c else 'other'))
            cur['q'] = txt[:110]
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None:
            if ty == 'tool/call': cur['tools'] += 1
            nm = d.get('name')
            hit = None
            if nm in MUT_TOOLS or nm in ('write', 'edit'): hit = nm
            elif nm in ('bash', 'pwsh', 'ops_bash'):
                try: a = json.loads(d.get('arguments') or '{}')
                except: a = {}
                cmd = a.get('command') or ''
                if MUT_CMD.search(cmd): hit = 'shell-write'
            if hit:
                cur['mut'] = True; cur['mutwhat'][hit] += 1
        elif ty == 'turn/end' and cur is not None:
            if cur['kind']:
                s = stat[cur['kind']]; s['n'] += 1; s['tools'] += cur['tools']
                if cur['mut']:
                    s['mut'] += 1
                    for k, v in cur['mutwhat'].items(): s['mutturn'][k] += v
                    if cur['kind'] == 'question' and len(examples) < 20:
                        examples.append((cur['mutwhat'].most_common(), cur['q']))
            cur = None

print("=== 每个意图类别里发生[写操作]的 turn 比例 ===")
for k in ('question', 'mixed', 'task', 'other'):
    s = stat.get(k)
    if not s or not s['n']: continue
    print(f"  {k:10s} turns={s['n']:5d}  写操作={s['mut']:5d} ({100*s['mut']/s['n']:5.1f}%)  "
          f"工具/轮={s['tools']/s['n']:6.2f}")
print("\n=== 纯问句轮里真的改了东西的案例 ===")
for what, q in examples[:14]:
    print(f"  {str(what):50s} | {q[:70]}")
