# -*- coding: utf-8 -*-
"""pureQ 轮之后的用户反应：按工具数分档，看下一轮用户的情绪/是否要停。"""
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
STOP = re.compile(r'(停下|停一下|停停|停止|别做了|不要做|先别|打住|你在干什么|你在干嘛|我让你停|怎么回事|为什么还|不用了|算了)')
def bucket(n):
    if n == 0: return '0'
    if n <= 2: return '1-2'
    if n <= 5: return '3-5'
    if n <= 10: return '6-10'
    return '11+'
agg = defaultdict(lambda: Counter())
for p in byid.values():
    prev = None  # (bucket, kind)
    cur = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start':
            cur = dict(kind=None, tools=0)
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type') == 'text')
            q = bool(Q.search(txt)) or txt.rstrip().endswith(('?', '？'))
            cur['kind'] = 'pureQ' if (q and not REQ.search(txt)) else 'other'
            # 记录：上一轮如果是 pureQ，这一轮的反应
            if prev is not None and prev[1] == 'pureQ':
                a = agg[prev[0]]
                a['n'] += 1
                if STOP.search(txt): a['stop'] += 1
                if txt.strip() in ('继续', '继续吧', '接着', '跑完了', '跑完了。', '好'): a['short'] += 1
                a['avg_len'] += len(txt)
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None:
            if ty == 'tool/call': cur['tools'] += 1
        elif ty == 'turn/end':
            prev = (bucket(cur['tools']), cur['kind']) if cur is not None else None
            cur = None
print("pureQ 轮 → 【下一轮】用户的反应")
print(f"{'工具数':8s} {'样本':>5} {'下一轮喊停%':>10} {'下一轮极短回复%':>14}")
for b in ('0', '1-2', '3-5', '6-10', '11+'):
    a = agg.get(b)
    if not a or not a['n']: continue
    n = a['n']
    print(f"{b:8s} {n:5d} {100*a['stop']/n:9.1f}% {100*a['short']/n:13.1f}%")
