# -*- coding: utf-8 -*-
import json, os, re, sys, io
from collections import Counter, defaultdict
import zstandard
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')

ROOT = os.path.expanduser("~/.dsh/sessions")
def iter_records(path):
    d = zstandard.ZstdDecompressor()
    with open(path,'rb') as f:
        r = d.stream_reader(f, read_across_frames=True); buf=b''
        while True:
            c=r.read(1<<20)
            if not c: break
            buf+=c
            while True:
                i=buf.find(b'\n')
                if i<0: break
                line,buf=buf[:i],buf[i+1:]
                if line.strip():
                    try: yield json.loads(line)
                    except: pass

files=[]
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if fn.endswith('.jsonl.zstd'): files.append(os.path.join(dp,fn))

PATS = {
 'stop':       r'(停一下|停下|停止|别做了|不要做|先别|等等|等一下|打住|够了)',
 'wrong':      r'(不对|错了|不是这样|搞错|没听懂|理解错|不是我要|你又|怎么又|还是不对|又错|重来|重新做|重做)',
 'no_effect':  r'(没用|没有用|不行|无效|没变化|没生效|还是没|没有生效|一点变化都没有)',
 'why':        r'(为什么还|为什么你|怎么回事|搞什么|什么鬼|离谱)',
 'anger':      r'(傻了|智障|太蠢|笨|废物|垃圾)',
 'repeat':     r'(我都说了|说了多少|第[二三]次|又一次|again)',
}
comp = {k: re.compile(v) for k,v in PATS.items()}
hits = Counter(); ex = defaultdict(list); per_model = Counter(); user_total = Counter()
seq_after_abort = Counter()
for path in files:
    model=None; last_abort=False
    for r in iter_records(path):
        t=r.get('type'); d=r.get('data') or {}
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
        elif t=='turn/end':
            last_abort = ((d.get('reason') or {}).get('kind')=='aborted')
        elif t=='user/message':
            src=d.get('source') or {}
            if src.get('kind')!='user': continue
            txt=' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type')=='text')
            if not txt.strip(): continue
            user_total[model]+=1
            if last_abort: seq_after_abort[model]+=1
            last_abort=False
            for k,rx in comp.items():
                if rx.search(txt):
                    hits[k]+=1
                    if len(ex[k])<60: ex[k].append((model, txt.replace('\n',' ')[:150]))
for k in PATS:
    print(f"--- {k}: {hits[k]}")
    for m,c in ex[k][:12]: print("   ", (m or '?')[:26], "|", c)
    print()
print("=== user msgs per model ===")
for m,v in user_total.most_common(14): print(f"  {v:5d}  {m}  (msgs right after abort: {seq_after_abort[m]})")
json.dump({k:[list(x) for x in v] for k,v in ex.items()}, open('frust.json','w',encoding='utf8'), ensure_ascii=False, indent=1)
