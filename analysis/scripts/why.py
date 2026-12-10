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

STOP=re.compile(r'(停下|停一下|停停|停止|别做了|不要做|先别|打住|你在干什么|你在干嘛|我让你停)')
retry_by_req=defaultdict(lambda:[0,0])
turn_reason_by_model=defaultdict(Counter)
stop_ctx=[]      # (elapsed_since_turn_start, last_text_to_user, tools_since_text)
dup_reads=0; reads=0
edit_fail=0

for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    model=None; t0=None; last_text=''; tools_since_text=0; last_step_t0=None
    pending_tool=None
    last_sig=None; repeat_in_turn=0
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
            retry_by_req[model][1]+=1
        elif t=='llm/retry':
            retry_by_req[model][0]+=1
        elif t=='turn/start':
            t0=ts; last_text=''; tools_since_text=0; last_sig=None; repeat_in_turn=0
        elif t=='assistant/message':
            parts=d['message'].get('content') or []
            txt=''.join(p.get('text') or '' for p in parts if p.get('type')=='text').strip()
            if txt:
                last_text=txt[:200]; tools_since_text=0
        elif t=='tool/call':
            tools_since_text+=1
            sig=str(d.get('name'))+'|'+str(d.get('arguments'))[:180]
            if sig==last_sig: repeat_in_turn+=1
            else: repeat_in_turn=0
            last_sig=sig
            if d.get('name') in ('read',):
                reads+=1
        elif t=='turn/end':
            turn_reason_by_model[model][(d.get('reason') or {}).get('kind')]+=1
        elif t=='user/message':
            src=d.get('source') or {}
            if src.get('kind')!='user': continue
            txt=' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type')=='text')
            if STOP.search(txt):
                stop_ctx.append((round(((ts-t0)/1000.0) if (ts and t0) else -1), tools_since_text, last_text.replace('\n',' ')[:140], txt.replace('\n',' ')[:80]))
print("=== retries per request by model (top) ===")
for m,(rt,rq) in sorted(retry_by_req.items(), key=lambda kv:-kv[1][0])[:12]:
    print(f"  {m:45s} retries={rt:5d} requests={rq:4d} => {rt/max(rq,1):5.2f}/req")
print("\n=== stop-message context (elapsed s | tool calls since last text | last bot text | user) ===")
seen=set()
for row in stop_ctx[:40]:
    k=row[3]
    if k in seen: continue
    seen.add(k)
    print(f"  {row[0]:6d}s | tc_since_text={row[1]:3d} | BOT: {row[2]}")
    print(f"          USER: {row[3]}")
