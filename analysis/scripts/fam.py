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
files.sort()

fam=lambda m: 'deepseek' if (m and 'deepseek' in m.lower()) else ('minimax' if m and 'minimax' in m.lower() else ('gemini' if m and 'gemini' in m.lower() else 'other'))

A=defaultdict(lambda: defaultdict(float))
err_after_err=defaultdict(lambda:[0,0]); last_err=None
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    model=None
    streak=0; silent_steps=0; steps=0; asst=0; with_text=0
    turn_t0=None; dur=[]
    last_was_err=False
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
        elif t=='turn/start': turn_t0=ts
        elif t=='turn/end':
            kind=(d.get('reason') or {}).get('kind')
            if turn_t0 and ts: dur.append((ts-turn_t0)/1000.0)
            f=fam(model); A[f]['turns']+=1
            if kind=='aborted': A[f]['aborted']+=1
            elif kind=='error': A[f]['error']+=1
        elif t=='assistant/message':
            asst+=1
            parts=d['message'].get('content') or []
            txt=''.join(p.get('text') or '' for p in parts if p.get('type')=='text').strip()
            if txt: with_text+=1; silent_steps+=streak; streak=0
            else: streak+=1
            f=fam(model); A[f]['asst']+=1
            if not txt and any(p.get('type')=='tool-call' for p in parts): A[f]['toolonly']+=1
            u=d.get('usage') or {}
            A[f]['in']+=u.get('inputTokens') or 0
            A[f]['cache']+=u.get('cacheReadTokens') or 0
            A[f]['out']+=u.get('outputTokens') or 0
            A[f]['reason']+=u.get('reasoningTokens') or 0
        elif t=='tool/result':
            msg=d.get('message') or {}; err=d.get('error') or msg.get('isError')
            c=msg.get('content') or []
            A[fam(model)]['toolchars']+=sum(len(x.get('text') or '') for x in c if isinstance(x,dict))
            f=fam(model)
            if last_was_err: err_after_err[f][1]+=1
            if err:
                err_after_err[f][0]+=1; A[f]['toolerr']+=1
            last_was_err=bool(err)
        elif t=='compaction/start':
            A[fam(model)]['comp']+=1
    A[fam(model)]['_dur']+=sum(dur); A[fam(model)]['_durn']+=len(dur)
    A[fam(model)]['silent_streak']+=silent_steps

print(f"{'family':10} {'turns':>6} {'abort%':>7} {'err%':>6} {'toolonly%':>10} {'p50turn':>8} {'inTok/msg':>10} {'cacheTok/msg':>13} {'reason%out':>11} {'toolerr%':>9} {'err→err%':>9} {'comp':>6}")
for f,a in A.items():
    durs=[]  # per-family median approximated by mean
    print(f"{f:10} {int(a['turns']):6d} {100*a['aborted']/max(a['turns'],1):7.1f} {100*a['error']/max(a['turns'],1):6.1f} "
          f"{100*a['toolonly']/max(a['asst'],1):10.1f} {a['_dur']/max(a['_durn'],1):8.0f} "
          f"{a['in']/max(a['asst'],1):10.0f} {a['cache']/max(a['asst'],1):13.0f} "
          f"{100*a['reason']/max(a['out'],1):11.1f} {100*a['toolerr']/max(a['asst'],1):9.2f} "
          f"{100*err_after_err[f][0]/max(err_after_err[f][1],1):9.1f} {int(a['comp']):6d}")
print("\n(total turns across corpus:", int(sum(a['turns'] for a in A.values())), ")")
