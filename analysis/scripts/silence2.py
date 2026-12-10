# -*- coding: utf-8 -*-
import json, os, sys, io, re
from collections import Counter, defaultdict
import zstandard
sys.stdout=io.TextIOWrapper(sys.stdout.buffer,encoding='utf8',errors='replace')
ROOT=os.path.expanduser("~/.dsh/sessions")
def iter_records(path):
    d=zstandard.ZstdDecompressor()
    with open(path,'rb') as f:
        r=d.stream_reader(f,read_across_frames=True); buf=b''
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

INTERRUPT=re.compile(r'(停下|停一下|停停|停止|别做了|不要做|先别|打住|你在干什么|你在干嘛|我让你停|怎么回事|为什么还)')
rows=[]   # (silence_s, tool_calls, last_bot_text_len, model, user_text)
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    model=None; last_text_ts=None; tools_since=0; last_text=''
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
        elif t=='assistant/message':
            parts=d['message'].get('content') or []
            txt=''.join(p.get('text') or '' for p in parts if p.get('type')=='text').strip()
            if txt:
                last_text_ts=ts; last_text=txt; tools_since=0
        elif t=='tool/call':
            tools_since+=1
        elif t=='user/message':
            src=d.get('source') or {}
            if src.get('kind')!='user': continue
            txt=' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type')=='text')
            if INTERRUPT.search(txt) and last_text_ts and ts:
                rows.append(((ts-last_text_ts)/1000.0, tools_since, len(last_text), model, txt.strip()[:110]))
print(f"interrupt-class user messages with measurable silence: {len(rows)}")
s=[r[0] for r in rows if 0<=r[0]<86400]; s.sort()
tc=[r[1] for r in rows if r[0]<86400]; tc.sort()
if s:
    n=len(s)
    print(f"  silence before interrupt: p50={s[n//2]/60:.1f}min p75={s[int(n*.75)]/60:.1f}min p90={s[int(n*.9)]/60:.1f}min max={s[-1]/3600:.1f}h")
    print(f"  tool calls made since last text: p50={tc[n//2]} p90={tc[int(n*.9)]} max={tc[-1]}")
    print(f"  interrupts after >5min silence: {len([x for x in s if x>300])} ({100*len([x for x in s if x>300])/n:.0f}%)")
    print(f"  interrupts after >20min silence: {len([x for x in s if x>1200])} ({100*len([x for x in s if x>1200])/n:.0f}%)")
print("\n  samples (silence_min | tools | user):")
for r in sorted(rows, reverse=True)[:18]:
    print(f"   {r[0]/60:7.1f}min | {r[1]:3d} tools | {r[4]}")
