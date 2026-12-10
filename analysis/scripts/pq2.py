# -*- coding: utf-8 -*-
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
TEMP_MARKS = ('/Temp/', chr(92) + 'Temp' + chr(92), '/tmp/', 'AppData/Local')
ext = Counter(); total = 0; tmpp = 0; existed = 0; fresh = 0
samples = []
for p in byid.values():
    read_paths = set(); cur = None
    for r in it(p):
        ty = r.get('type'); d = r.get('data') or {}
        if ty == 'turn/start':
            cur = dict(kind=None, q='')
        elif ty == 'user/message' and cur is not None and cur['kind'] is None:
            src = d.get('source') or {}
            if src.get('kind') != 'user': continue
            txt = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type') == 'text')
            q = bool(Q.search(txt)) or txt.rstrip().endswith(('?', '？'))
            cur['kind'] = 'pureQ' if (q and not REQ.search(txt)) else 'other'
            cur['q'] = txt.strip()[:90]
        elif ty == 'tool/call' and d.get('name') == 'read':
            a = d.get('arguments')
            if isinstance(a, str):
                try: a = json.loads(a)
                except: a = {}
            if isinstance(a, dict) and a.get('file_path'):
                read_paths.add(a['file_path'])
        elif ty in ('tool/call', 'tool/ptc-dispatch') and cur is not None and cur['kind'] == 'pureQ':
            nm = d.get('name')
            if nm in MUT:
                a = d.get('arguments')
                if isinstance(a, str):
                    try: a = json.loads(a)
                    except: a = {}
                if not isinstance(a, dict): a = {}
                fp = a.get('file_path') or a.get('path') or ''
                if fp:
                    total += 1
                    if any(m in fp for m in TEMP_MARKS): tmpp += 1
                    e = ('.' + fp.rsplit('.', 1)[-1]) if '.' in fp.rsplit('/', 1)[-1] else '(none)'
                    ext[e] += 1
                    if fp in read_paths: existed += 1
                    else: fresh += 1
                    if len(samples) < 10: samples.append((nm, fp[-72:]))
        elif ty == 'turn/end':
            cur = None
print(f"pureQ 轮里有路径的写操作: {total}")
print(f"  写到临时/AppData 目录: {tmpp} ({100*tmpp/max(total,1):.0f}%)")
print(f"  改的是本会话读过的文件: {existed}")
print(f"  写的是本会话没读过的路径（多为新建）: {fresh}")
print("  扩展名:", ext.most_common(12))
print()
for nm, fp in samples:
    print(f"   {nm:20s} {fp}")
