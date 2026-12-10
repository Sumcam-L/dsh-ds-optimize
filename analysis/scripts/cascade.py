# -*- coding: utf-8 -*-
import json, os, sys, io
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

# per step: did run_code fail? how many steps until success? does it change strategy?
run_code_steps=0; run_code_fail=0
streak=0; fail_streaks=[]; retried_same=0; changed=0
size_hist=Counter(); argchars=[]
dur_fail=[]
turn_t=defaultdict(list)
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    prev_code=None
    pending={}
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}
        if t=='tool/call' and d.get('name')=='run_code':
            try: code=json.loads(d.get('arguments') or '{}').get('code') or ''
            except: code=''
            pending[d.get('callId')]=(code, None, r.get('time'))
            argchars.append(len(code)); size_hist[len(code)//2000]+=1
        elif t=='tool/result':
            cid=(d.get('message') or {}).get('toolCallId')
            if cid in pending:
                code,_,t0=pending.pop(cid)
                e=d.get('error'); msg=d.get('message') or {}
                iserr=bool(e) or bool(msg.get('isError'))
                run_code_steps+=1
                if iserr:
                    run_code_fail+=1
                    streak+=1
                    if prev_code is not None:
                        if code==prev_code: retried_same+=1
                        else: changed+=1
                    if t0 and r.get('time'): dur_fail.append((r['time']-t0)/1000.0)
                else:
                    if streak>=2: fail_streaks.append(streak)
                    streak=0
                prev_code=code
argchars.sort(); n=len(argchars)
print(f"run_code steps={run_code_steps} failed={run_code_fail} ({100*run_code_fail/max(run_code_steps,1):.1f}%)")
print(f"run_code argument size: p50={argchars[n//2]} p90={argchars[int(n*.9)]} max={argchars[-1]} chars")
print(f"after a failed run_code: identical retry={retried_same}, changed code={changed}")
print(f"failed-streak lengths (>=2): n={len(fail_streaks)} {Counter(fail_streaks).most_common(8)}")
if dur_fail:
    dur_fail.sort(); print(f"failed run_code duration p50={dur_fail[len(dur_fail)//2]:.1f}s p90={dur_fail[int(len(dur_fail)*.9)]:.1f}s max={dur_fail[-1]:.0f}s")
