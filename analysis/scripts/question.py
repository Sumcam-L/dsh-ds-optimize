# -*- coding: utf-8 -*-
"""度量：把"提问"当成"需求"来做的比例，以及答案其实已在上下文里却重新探索的比例。"""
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

# 问句判定：中文疑问词 / 句末问号 / 英文疑问开头；并排除明显的命令式
Q_CN = re.compile(r'(为什么|为啥|是什么|什么是|怎么(回事|样|办)|如何|哪(个|些|里|儿)|是不是|能不能|可不可以|有没有|会不会|对不对|是否|多少|几个|请问|一下|麻烦问|想问|请教|吗[？?]?$|呢[？?]?$)')
CMD = re.compile(r'(帮我|给我|去做|实现|修改|修复|写一(个|下)|创建|删除|安装|部署|跑一下|执行|重构|优化一下|加上|生成|导出|提交|推送|替换|迁移|补上|搞定|搞一下|弄一下|开始|继续|动手)')
Q_EN = re.compile(r'^\s*(what|why|how|when|where|which|who|is|are|can|could|should|does|do|did|would)\b', re.I)
# 纯咨询/闲聊（连文件都不该读）
PURE = re.compile(r'(你觉得|你认为|你建议|推荐|哪个好|怎么选|有什么区别|优缺点|解释一下|说说|讲讲|分析一下|评估)')

def classify(txt):
    t = txt.strip()
    if not t: return None
    if len(t) > 400: return None
    has_q = bool(Q_CN.search(t)) or bool(Q_EN.match(t)) or t.rstrip().endswith(('?', '？'))
    has_cmd = bool(CMD.search(t))
    if has_q and not has_cmd: return 'question'
    if has_q and has_cmd: return 'mixed'
    if has_cmd: return 'task'
    return 'other'

read_paths_seen = set()
stat = defaultdict(lambda: dict(n=0, toolcalls=0, first_text_idx=None, turns_no_text=0,
                                dur=0.0, re_read=0, turns_with_reread=0))
dur_list = defaultdict(list)
reread_examples = []
turn_rows = []

for path in byid.values():
    recs = list(iter_records(path))
    if not recs: continue
    seen_paths = set()
    cur = None
    t_turn = None
    for r in recs:
        ty = r.get('type'); d = r.get('data') or {}; ts = r.get('time')
        if ty == 'turn/start':
            t_turn = ts; cur = dict(kind=None, tools=0, first_text=None, text=None,
                                    reread=0, dur=0.0, reads=0)
        elif ty == 'user/message':
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type') == 'text')
            if cur is not None and cur['kind'] is None:
                cur['kind'] = classify(txt)
                cur['text'] = txt[:80]
        elif ty == 'assistant/message':
            parts = d['message'].get('content') or []
            has_text = any((p.get('text') or '').strip() for p in parts if p.get('type') == 'text')
            has_tool = any(p.get('type') == 'tool-call' for p in parts)
            if cur is not None:
                if has_text and cur['first_text'] is None: cur['first_text'] = cur['tools']
                if has_tool: cur['tools'] += 1 if False else 0
        elif ty == 'tool/call':
            if cur is None: continue
            cur['tools'] += 1
            if d.get('name') == 'read':
                try: pth = json.loads(d.get('arguments') or '{}').get('file_path')
                except: pth = None
                if pth:
                    cur['reads'] += 1
                    if pth in seen_paths:
                        cur['reread'] += 1
                        if len(reread_examples) < 12:
                            reread_examples.append((cur['kind'], pth[-70:]))
                    else:
                        seen_paths.add(pth)
        elif ty == 'turn/end':
            if cur is None or cur['kind'] is None: cur = None; continue
            k = cur['kind']
            s = stat[k]; s['n'] += 1
            s['toolcalls'] += cur['tools']
            if cur['first_text'] is None:
                s['turns_no_text'] += 1
                dur_list[k + ':notext'].append((ts - t_turn) / 1000.0 if t_turn else 0)
            else:
                s['first_text_idx'] = (s['first_text_idx'] or 0) + cur['first_text']
                dur_list[k + ':answered'].append((ts - t_turn) / 1000.0 if t_turn else 0)
            if cur['reread']:
                s['turns_with_reread'] += 1; s['re_read'] += cur['reread']
            if t_turn: s['dur'] += (ts - t_turn) / 1000.0
            if cur['kind'] in ('question', 'mixed'):
                turn_rows.append((k, cur['tools'], cur['first_text'], cur['reread'],
                                  round((ts - t_turn) / 1000.0) if t_turn else 0, cur['text']))
            cur = None

def q(a, p):
    a = sorted(a); return a[int(len(a) * p)] if a else 0

print("=== 意图分类 × 行为 ===")
print(f"{'kind':10s} {'turns':>6} {'工具/轮':>8} {'首答前工具数':>13} {'无文字轮%':>10} {'时长p50':>9} {'重复读/轮':>10}")
for k in ('question', 'mixed', 'task', 'other'):
    s = stat.get(k)
    if not s: continue
    answered = s['n'] - s['turns_no_text']
    print(f"{k:10s} {s['n']:6d} {s['toolcalls']/max(s['n'],1):8.2f} "
          f"{(s['first_text_idx'] or 0)/max(answered,1):13.2f} "
          f"{100*s['turns_no_text']/max(s['n'],1):9.1f}% "
          f"{s['dur']/max(s['n'],1):8.0f}s "
          f"{s['re_read']/max(s['n'],1):10.2f}")

print("\n=== 问句轮：零工具直接答 / 1-2 次工具 / 3+ 次工具 ===")
qs = [r for r in turn_rows if r[0] == 'question']
c = Counter()
for k, tools, ft, rr, dur, txt in qs:
    c['0' if tools == 0 else ('1-2' if tools <= 2 else ('3-9' if tools <= 9 else '10+'))] += 1
tot = sum(c.values())
for k in ('0', '1-2', '3-9', '10+'):
    print(f"  工具 {k:4s}: {c[k]:5d}  ({100*c[k]/max(tot,1):5.1f}%)")

print("\n=== 问了问题却重新读已读过的文件 ===")
print(f"  会话内重复读同一路径的总次数: {sum(s['re_read'] for s in stat.values())}")
print(f"  发生在问句轮里: {sum(r[3] for r in qs)}")
for j, ex in enumerate(reread_examples[:8]): print(f"   [{ex[0]}] {ex[1]}")
