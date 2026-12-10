# -*- coding: utf-8 -*-
import json, os, sys, io
from collections import Counter, defaultdict
import zstandard
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8', errors='replace')
ROOT=os.path.expanduser("~/.dsh/sessions")
def iter_records(path):
    d=zstandard.ZstdDecompressor()
    with open(path,'rb') as f:
        r=d.stream_reader(f, read_across_frames=True); buf=b''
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

text_msgs=0; toolonly_msgs=0; reason_only=0; total_asst=0
turn_dur=[]; turn_steps=[]
ds_turn_dur=[]; other_turn_dur=[]
cur_model=None; t0=None; ns=0; turn_model_at_start=None
turns_over=Counter()
tool_names_in_turn=defaultdict(set)
progress_calls=0; progress_err=0
ask_calls=0
first_step_readonly=0; first_step_write=0; total_turns=0
READONLY={'read','grep','glob','list','ls','web_search','web_fetch','read_page','find','search'}
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    cur_model=None
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            cur_model=f"{cfg.get('provider')}/{cfg.get('model')}"
        elif t=='turn/start':
            t0=ts; ns=0; turn_model_at_start=cur_model; total_turns+=1; tool_names_in_turn[d.get('turn')]=set()
        elif t=='step/start':
            ns+=1
        elif t=='assistant/message':
            total_asst+=1
            parts=d['message'].get('content') or []
            has_text=any(p.get('type')=='text' and (p.get('text') or '').strip() for p in parts)
            has_tool=any(p.get('type')=='tool-call' for p in parts)
            has_reason=any(p.get('type')=='reasoning' for p in parts)
            if has_text: text_msgs+=1
            elif has_tool: toolonly_msgs+=1
            elif has_reason: reason_only+=1
        elif t=='tool/call':
            tool_names_in_turn[d.get('turn')].add(d.get('name'))
            if d.get('name')=='progress_update': progress_calls+=1
            if d.get('name')=='ask_user_question': ask_calls+=1
            if ns==1:
                n=d.get('name') or ''
                if n in READONLY or n in ('run_code','bash','pwsh'): first_step_readonly+=1
                else: first_step_write+=1
        elif t=='tool/result':
            if progress_calls and (d.get('error') or (d.get('message') or {}).get('isError')): progress_err+=1
        elif t=='turn/end':
            if t0 and ts:
                dur=(ts-t0)/1000.0
                turn_dur.append(dur); turn_steps.append(ns)
                (ds_turn_dur if 'deepseek' in (turn_model_at_start or '') else other_turn_dur).append(dur)
                for lim in (60,180,300,600,1200):
                    if dur>lim: turns_over[lim]+=1
            t0=None
turn_dur.sort()
n=len(turn_dur)
print(f"assistant msgs total={total_asst}  with text={text_msgs} ({100*text_msgs/total_asst:.1f}%)  tool-only={toolonly_msgs} ({100*toolonly_msgs/total_asst:.1f}%)  reasoning-only={reason_only}")
print(f"\nturns={n} steps/turn median={sorted(turn_steps)[n//2]}")
print(f"turn duration p50={turn_dur[n//2]:.0f}s p75={turn_dur[int(n*.75)]:.0f}s p90={turn_dur[int(n*.9)]:.0f}s p99={turn_dur[int(n*.99)]:.0f}s")
for lim in (60,180,300,600,1200):
    print(f"  turns > {lim:5d}s: {turns_over[lim]:5d} ({100*turns_over[lim]/n:5.1f}%)")
d2=sorted(ds_turn_dur); o2=sorted(other_turn_dur)
print(f"\ndeepseek turns n={len(d2)} p50={d2[len(d2)//2]:.0f}s p90={d2[int(len(d2)*.9)]:.0f}s")
print(f"other    turns n={len(o2)} p50={o2[len(o2)//2]:.0f}s p90={o2[int(len(o2)*.9)]:.0f}s")
print(f"\nprogress_update calls={progress_calls} errors={progress_err}")
print(f"ask_user_question calls={ask_calls}")
print(f"first-step exploration (read/search/bash-ish)={first_step_readonly} vs other={first_step_write}")
