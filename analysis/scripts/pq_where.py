# -*- coding: utf-8 -*-
"""pureQ 里写出来的文件到底落在哪：工作目录内(污染) 还是 临时目录(一次性)？"""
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
MUT = {'write', 'edit', 'str_replace_editor', 'apply_patch'}
TEMP = ('/Temp/', '/tmp/', 'AppData/Local', 'AppData/Roaming')
inside = outside = 0
ext_inside = Counter()
samples = []
for p in byid.values():
    recs = list(it(p))
    cwd = (recs[0].get('cwd') or '') if recs else ''
    cwd_n = (cwd.replace(chr(92), '/').rstrip('/') + '/') if cwd else ''
    cur = None
    for r in recs:
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start': cur = dict(kind=None)
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type') == 'text')
            q = bool(Q.search(txt)) or txt.rstrip().endswith(('?', '？'))
            cur['kind'] = 'pureQ' if (q and not REQ.search(txt)) else 'other'
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None and cur['kind'] == 'pureQ':
            if d.get('name') not in MUT: continue
            a = d.get('arguments')
            if isinstance(a, str):
                try: a = json.loads(a)
                except: a = {}
            if not isinstance(a, dict): a = {}
            fp = (a.get('file_path') or a.get('path') or '')
            if not fp: continue
            norm = fp.replace(chr(92), '/')
            if any(t.replace(chr(92), '/') in norm for t in TEMP):
                outside += 1; continue
            if cwd_n and norm.startswith(cwd_n):
                inside += 1
                e = ('.' + norm.rsplit('.', 1)[-1]) if '.' in norm.rsplit('/', 1)[-1] else '(none)'
                ext_inside[e] += 1
                if len(samples) < 12: samples.append(fp[-78:])
            else:
                outside += 1
        elif ty == 'turn/end':
            cur = None
tot = inside + outside
print(f"pureQ 写操作有路径的: {tot}")
print(f"  落在【工作目录内】: {inside} ({100*inside/max(tot,1):.0f}%)  ← 这些是往工程里塞文件")
print(f"  落在【临时目录/其他】: {outside} ({100*outside/max(tot,1):.0f}%)")
print(f"  工作目录内扩展名: {ext_inside.most_common(8)}")
print()
for s in samples: print("   ", s)
