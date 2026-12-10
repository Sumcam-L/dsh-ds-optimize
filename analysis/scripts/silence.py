# -*- coding: utf-8 -*-
import json, os, sys, io, hashlib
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

streaks=[]           # (streak_len, duration_s, model)
turn_silent_turns=0; turns=0
result_sizes=[]      # chars of tool results
dup_read=0; read_paths=Counter()
turn_text_chars=0; turn_tool_chars=0
end_no_text=0
for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    model=None
    streak=0; streak_t0=None; turn_t0=None; turn_had_text=False
    tchars=0; toolchars=0
    seen_reads=Counter()
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}; ts=r.get('time')
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
        elif t=='turn/start':
            turns+=1; turn_t0=ts; streak=0; streak_t0=None; turn_had_text=False; tchars=0; toolchars=0; seen_reads=Counter()
        elif t=='assistant/message':
            parts=d['message'].get('content') or []
            txt=''.join(p.get('text') or '' for p in parts if p.get('type')=='text').strip()
            has_tool=any(p.get('type')=='tool-call' for p in parts)
            if txt:
                if streak>=3:
                    streaks.append((streak, round(((ts-streak_t0)/1000.0)) if (streak_t0 and ts) else -1, model))
                streak=0; streak_t0=None
                turn_had_text=True; tchars+=len(txt)
            elif has_tool:
                if streak==0: streak_t0=ts
                streak+=1
        elif t=='tool/result':
            msg=d.get('message') or {}
            c=msg.get('content') or []
            sz=sum(len(x.get('text') or '') for x in c if isinstance(x,dict))
            result_sizes.append(sz); toolchars+=sz
        elif t=='tool/call':
            if d.get('name')=='read':
                a=d.get('arguments') or '{}'
                try: pth=json.loads(a).get('file_path') or json.loads(a).get('path')
                except: pth=None
                if pth:
                    seen_reads[pth]+=1
                    if seen_reads[pth]>1: dup_read+=1
        elif t=='turn/end':
            if streak>=3:
                streaks.append((streak, round(((ts-streak_t0)/1000.0)) if (streak_t0 and ts) else -1, model))
            if not turn_had_text: end_no_text+=1
            streak=0; streak_t0=None
            turn_text_chars+=tchars; turn_tool_chars+=toolchars
streaks.sort(key=lambda x:-x[0])
rs=sorted(result_sizes); n=len(rs)
print(f"tool results n={n} chars: p50={rs[n//2]} p75={rs[int(n*.75)]} p90={rs[int(n*.9)]} p99={rs[int(n*.99)]} max={rs[-1]}")
print(f"total tool-result chars={sum(rs)/1e6:.1f}M  (~{sum(rs)/3.2/1e6:.2f}M tokens)")
print(f"assistant text chars total={turn_text_chars/1e6:.2f}M  tool chars={turn_tool_chars/1e6:.1f}M  ratio tool/text={turn_tool_chars/max(turn_text_chars,1):.1f}x")
print(f"\nturns={turns} ended with NO assistant text at all: {end_no_text} ({100*end_no_text/max(turns,1):.1f}%)")
print(f"duplicate reads within a session: {dup_read}")
print(f"\nsilence streaks (>=3 consecutive tool-only steps): {len(streaks)}")
print("  longest:")
for s,dur,m in streaks[:15]:
    print(f"   {s:3d} steps silent, ~{dur:5d}s  {m}")
durs=[x[1] for x in streaks if x[1]>0]
durs.sort()
if durs: print(f"  streak durations: n={len(durs)} p50={durs[len(durs)//2]}s p90={durs[int(len(durs)*.9)]}s max={durs[-1]}s")
