# -*- coding: utf-8 -*-
import json, os, sys, io, re, hashlib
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
byid={}
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if not fn.endswith('.jsonl.zstd'): continue
        p=os.path.join(dp,fn); sid=os.path.basename(dp)
        if sid not in byid or os.path.getsize(p)>os.path.getsize(byid[sid]): byid[sid]=p
files=sorted(byid.values())

S=defaultdict(float); turn_dur=[]; step_dur=[]; retry_models=Counter(); req_models=Counter()
tool_err=Counter(); tool_calls=Counter(); tool_dur=defaultdict(list)
ctx_tokens=[]; out_tokens=[]; reason_tokens=0; out_total=0
turn_reason=Counter(); asst=0; asst_text=0; no_text_turns=0; turns=0
silence_streaks=0; steps_turn=[]
loop_turns=0; dup_reads=0
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    model=None; t0=None; ns=0; had_text=False
    step_t0=None; last_text_ts=None; streak=0
    pending={}; seen_reads=Counter()
    calls_in_turn=[]
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
            req_models[model]+=1
        elif t=='llm/retry':
            retry_models[model]+=1
        elif t=='turn/start':
            turns+=1; t0=ts; ns=0; had_text=False; last_text_ts=ts; streak=0; calls_in_turn=[]
        elif t=='step/start':
            ns+=1; step_t0=ts
        elif t=='assistant/message':
            asst+=1
            parts=d['message'].get('content') or []
            txt=''.join(p.get('text') or '' for p in parts if p.get('type')=='text').strip()
            u=d.get('usage') or {}
            ctx_tokens.append((u.get('cacheReadTokens') or 0)+(u.get('inputTokens') or 0))
            out_tokens.append(u.get('outputTokens') or 0)
            reason_tokens+=u.get('reasoningTokens') or 0; out_total+=u.get('outputTokens') or 0
            if step_t0 and ts: step_dur.append((ts-step_t0)/1000.0)
            if txt:
                asst_text+=1; had_text=True
                if streak>=3: silence_streaks+=1
                streak=0; last_text_ts=ts
            elif any(p.get('type')=='tool-call' for p in parts):
                streak+=1
        elif t=='tool/call':
            tool_calls[d.get('name')]+=1
            pending[d.get('callId')]=(d.get('name'),ts)
            if d.get('name')=='read':
                try: pth=json.loads(d.get('arguments') or '{}').get('file_path')
                except: pth=None
                if pth:
                    seen_reads[pth]+=1
                    if seen_reads[pth]>1: dup_reads+=1
            calls_in_turn.append(str(d.get('name'))+'|'+str(d.get('arguments'))[:200])
        elif t=='tool/result':
            cid=(d.get('message') or {}).get('toolCallId')
            nm,st=pending.pop(cid,(None,None))
            if nm and ts and st: tool_dur[nm].append((ts-st)/1000.0)
            msg=d.get('message') or {}
            if d.get('error') or msg.get('isError'): tool_err[nm]+=1
        elif t=='turn/end':
            if t0 and ts:
                turn_dur.append((ts-t0)/1000.0); steps_turn.append(ns)
            turn_reason[(d.get('reason') or {}).get('kind')]+=1
            if not had_text: no_text_turns+=1
            c=Counter(calls_in_turn)
            if c and max(c.values())>=3: loop_turns+=1
def q(a,p):
    a=sorted(a); return a[int(len(a)*p)] if a else 0
print(f"sessions={len(files)} turns={turns} steps={len(step_dur)} toolCalls={sum(tool_calls.values())}")
print(f"assistant msgs={asst}  with-text={asst_text} ({100*asst_text/asst:.1f}%)  text-less={asst-asst_text} ({100*(asst-asst_text)/asst:.1f}%)")
print(f"turns ending with NO text={no_text_turns} ({100*no_text_turns/turns:.1f}%)")
print(f"silence streaks >=3 tool-only steps={silence_streaks}")
print(f"turns with a call repeated >=3x={loop_turns} ({100*loop_turns/turns:.1f}%)")
print(f"duplicate file reads (same path again in session)={dup_reads}")
print(f"steps/turn p50={q(steps_turn,.5)} p90={q(steps_turn,.9)}")
print(f"turn duration p50={q(turn_dur,.5):.0f}s p75={q(turn_dur,.75):.0f}s p90={q(turn_dur,.9):.0f}s p99={q(turn_dur,.99):.0f}s")
print(f"step duration p50={q(step_dur,.5):.1f}s p90={q(step_dur,.9):.1f}s")
print(f"turn end reasons={turn_reason.most_common()}  abort%={100*turn_reason['aborted']/turns:.1f}")
print(f"retries total={sum(retry_models.values())} requests={sum(req_models.values())} => {sum(retry_models.values())/max(sum(req_models.values()),1):.2f} per request")
print(f"context per request p50={q(ctx_tokens,.5)} p90={q(ctx_tokens,.9)}")
print(f"reasoning share of output={100*reason_tokens/max(out_total,1):.1f}%")
print(f"output tokens/msg p50={q(out_tokens,.5)} p90={q(out_tokens,.9)}")
print("\ntop tools by error count (with call count):")
for nm,v in tool_err.most_common(8):
    print(f"   {nm:24s} err={v:5d} / calls={tool_calls[nm]:6d}  ({100*v/max(tool_calls[nm],1):.1f}%)")
