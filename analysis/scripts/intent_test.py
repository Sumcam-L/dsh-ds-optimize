# -*- coding: utf-8 -*-
"""把判据的实际行为摊开：哪些被漏、哪些被误判。"""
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

Q = re.compile(r'(为什么|为啥|是什么|什么是|怎么(回事|样|办)|如何|哪(个|些|里|儿)|是不是|能不能|可不可以|有没有|会不会|对不对|是否|多少|几个|请问|想问|请教|吗[？?]?$|呢[？?]?$)')
REQ = re.compile(r'(帮我|给我|去做|做(一)?个|写(一)?(个|下)?|实现|修改|修复|创建|删除|安装|部署|跑一下|执行|重构|优化(一下)?|加上|添加|生成|导出|提交|推送|替换|迁移|补上|搞定|搞一下|弄一下|搞个|看看|看下|看一下|开始|继续|动手|检查|查一下|核对|试试|试一下|测试|清理|整理|改成|换成)')

msgs = []
byid = {}
for dp, _, fns in os.walk(ROOT):
    for fn in fns:
        if not fn.endswith('.jsonl.zstd'): continue
        p = os.path.join(dp, fn); sid = os.path.basename(dp)
        if sid not in byid or os.path.getsize(p) > os.path.getsize(byid[sid]): byid[sid] = p
for p in byid.values():
    for r in it(p):
        if r.get('type') != 'user/message': continue
        d = r.get('data') or {}
        if (d.get('source') or {}).get('kind') != 'user': continue
        t = ' '.join(x.get('text') or '' for x in (d.get('content') or []) if x.get('type')=='text').strip()
        if t: msgs.append(t)

cat = Counter()
samples = {'问号但无疑问词': [], '有疑问词但被判req': [], '无问号无疑问词': []}
for t in msgs:
    if len(t) > 400: cat['太长(跳过)'] += 1; continue
    q = bool(Q.search(t)) or t.rstrip().endswith(('?','？'))
    r_ = bool(REQ.search(t))
    if q and not r_: cat['pureQ'] += 1
    elif q and r_:
        cat['Q+req'] += 1
        if len(samples['有疑问词但被判req']) < 12: samples['有疑问词但被判req'].append(t[:76])
    else:
        cat['other'] += 1
        if t.rstrip().endswith(('?','？')) and len(samples['问号但无疑问词']) < 6:
            samples['问号但无疑问词'].append(t[:76])
print("总计:", len(msgs), dict(cat))
print()
for k, v in samples.items():
    print(f"=== {k} ===")
    for s in v: print("   ", s)
    print()
