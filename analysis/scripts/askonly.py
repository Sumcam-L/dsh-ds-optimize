# -*- coding: utf-8 -*-
"""度量：问句轮里，(a) 提问提到的实体是否已在上下文，(b) 前几步是否在重复探索已有内容。"""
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
CMD  = re.compile(r'(帮我|给我|去做|实现|修改|修复|写一(个|下)|创建|删除|安装|部署|跑一下|执行|重构|优化一下|加上|生成|导出|提交|推送|替换|迁移|补上|搞定|搞一下|弄一下|开始|继续|动手)')
IDENT = re.compile(r'([A-Za-z_][\w./\-]{3,}\.(?:cs|py|cpp|h|hpp|lua|ts|js|json|yml|yaml|xml|md|txt|ini)|[A-Za-z_][\w]{4,}(?:::[A-Za-z_]\w+)?|\b0x[0-9a-fA-F]{4,}\b)')

rows = []
for path in byid.values():
    recs = list(iter_records(path))
    if not recs: continue
    ctx_ids = set()        # 本会话已"见过"的实体（来自此前 tool/result 文本）
    ctx_text = []
    cur = None
    t0 = None
    for r in recs:
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            cur = dict(kind=None, q='', tools=0, first_text=None, first_tool=None,
                       hit=0, miss=0, dur=0.0, repeated=0)
            t0 = ts
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type') == 'text')
            q = bool(Q_CN.search(txt)) or txt.rstrip().endswith(('?', '？'))
            c = bool(CMD.search(txt))
            cur['kind'] = 'question' if (q and not c) else ('mixed' if (q and c) else ('task' if c else 'other'))
            cur['q'] = txt[:100]
            if cur['kind'] in ('question', 'mixed'):
                for ent in set(IDENT.findall(txt)):
                    if ent in ctx_ids: cur['hit'] += 1
                    else: cur['miss'] += 1
        elif ty == 'tool/call' and cur is not None:
            cur['tools'] += 1
            if cur['first_tool'] is None: cur['first_tool'] = d.get('name')
            nm = d.get('name')
            if nm in ('read', 'grep', 'glob'):
                try: a = json.loads(d.get('arguments') or '{}')
                except: a = {}
                key = a.get('file_path') or a.get('pattern')
                if key and key in ctx_ids: cur['repeated'] += 1
        elif ty == 'tool/result':
            msg = d.get('message') or {}
            txt = ' '.join(x.get('text') or '' for x in (msg.get('content') or []) if isinstance(x, dict))
            if txt:
                for ent in IDENT.findall(txt[:4000]): ctx_ids.add(ent)
        elif ty == 'assistant/message' and cur is not None:
            parts = d['message'].get('content') or []
            if any((p.get('text') or '').strip() for p in parts if p.get('type') == 'text') and cur['first_text'] is None:
                cur['first_text'] = cur['tools']
        elif ty == 'turn/end' and cur is not None:
            if cur['kind'] in ('question', 'mixed'):
                cur['dur'] = (ts - t0) / 1000.0 if t0 else 0
                rows.append(cur)
            cur = None

def q(a, p):
    a = sorted(a); return a[int(len(a) * p)] if a else 0

qs = [r for r in rows if r['kind'] == 'question']
print(f"问句轮: {len(qs)}")
withhit = [r for r in qs if r['hit'] > 0]
print(f"  提问里提到的实体中，有 ≥1 个已在上下文见过: {len(withhit)} ({100*len(withhit)/max(len(qs),1):.1f}%)")
solo = [r for r in qs if r['hit'] > 0 and r['miss'] <= r['hit']]
print(f"  全部实体都已在上下文（纯回忆型）: {len(solo)} ({100*len(solo)/max(len(qs),1):.1f}%)")
print(f"  纯回忆型里仍然调用工具 ≥3 次: {len([r for r in solo if r['tools']>=3])} "
      f"({100*len([r for r in solo if r['tools']>=3])/max(len(solo),1):.0f}%)")
print(f"  纯回忆型里调用 ≥10 次            : {len([r for r in solo if r['tools']>=10])}")
print()
for label, seg in (('纯回忆型', solo), ('问句全部', qs)):
    if not seg: continue
    print(f"{label}: 工具数 p50={q([r['tools'] for r in seg],.5)} p90={q([r['tools'] for r in seg],.9)}  "
          f"首答前工具 p50={q([r['first_text'] or 0 for r in seg],.5)}  "
          f"时长 p50={q([r['dur'] for r in seg],.5):.0f}s")
print(f"\n问句轮里重复读已读过的路径: {sum(r['repeated'] for r in qs)} 次")
print("\n典型案例（纯回忆型却深挖）:")
for r in sorted([r for r in solo if r['tools'] >= 8], key=lambda x: -x['tools'])[:8]:
    print(f"  tools={r['tools']:3d} 首答在#{r['first_text']} {r['dur']:.0f}s | {r['q'][:88]}")
