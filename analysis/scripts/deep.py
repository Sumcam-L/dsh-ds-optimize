import json, os, sys, hashlib, re
from collections import Counter, defaultdict
import zstandard

ROOT = os.path.expanduser("~/.dsh/sessions")

def iter_records(path):
    d = zstandard.ZstdDecompressor()
    with open(path, 'rb') as f:
        r = d.stream_reader(f, read_across_frames=True)
        buf = b''
        while True:
            chunk = r.read(1 << 20)
            if not chunk: break
            buf += chunk
            while True:
                i = buf.find(b'\n')
                if i < 0: break
                line, buf = buf[:i], buf[i+1:]
                line = line.strip()
                if not line: continue
                try: yield json.loads(line)
                except Exception: pass
        if buf.strip():
            try: yield json.loads(buf)
            except Exception: pass

files=[]
for dp,_,fns in os.walk(ROOT):
    for fn in fns:
        if fn.endswith('.jsonl.zstd'): files.append(os.path.join(dp,fn))
files.sort()

ptc_err=Counter(); ptc_err_sample=defaultdict(list)
empty_asst=0; asst_total=0
turn_step_counts=defaultdict(int)
turn_model={}
multi_call_steps=Counter()
retry_by_model=Counter(); requests_by_model=Counter()
step_has_tool=Counter()
long_steps=0
prefix_counts=Counter()
loop_turns=0; loop_examples=[]
truncated=0

for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    model=None
    prev_fp=None; same_run=0; turn_of_prev=None
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
            requests_by_model[model]+=1
        elif t=='llm/retry':
            retry_by_model[model]+=1
        elif t=='assistant/message':
            asst_total+=1
            msg=d.get('message') or {}
            parts=msg.get('content') or []
            txt=''.join(p.get('text') or '' for p in parts if p.get('type') in ('text','reasoning'))
            if not txt.strip(): empty_asst+=1
            turn=d.get('turn')
            n=sum(1 for p in parts if p.get('type')=='tool-call')
        elif t=='tool/ptc-dispatch':
            if d.get('isError'):
                c=d.get('content') or []
                s=' '.join(x.get('text') or '' for x in c if isinstance(x,dict))[:600]
                key=None
                for pat in ['CODE_RUN_FAILED','timed out','timeout','ENOENT','not found','EACCES','no such file','Exit code','Permission denied','sandbox','Cannot find module','SyntaxError','TypeError','RangeError','ZodError','invalid','blocked','denied']:
                    if pat.lower() in s.lower(): key=pat; break
                name=d.get('name')
                ptc_err[(name,key)]+=1
                if len(ptc_err_sample[(name,key)])<2: ptc_err_sample[(name,key)].append(s[:300])
        elif t=='tool/call':
            turn=d.get('turn'); step=d.get('step')
            turn_step_counts[(turn,step)]+=1
            fp=hashlib.md5((str(d.get('name'))+'|'+str(d.get('arguments'))).encode('utf8','replace')).hexdigest()
            if fp==prev_fp and turn==turn_of_prev:
                same_run+=1
                if same_run>=3:
                    loop_turns+=1
                    if len(loop_examples)<10: loop_examples.append((model,d.get('name'),str(d.get('arguments'))[:200]))
                    same_run=0
            else:
                same_run=0
            prev_fp=fp; turn_of_prev=turn

print("assistant msgs",asst_total,"empty-content",empty_asst)
print("PTC errors:",sum(ptc_err.values()))
for (name,key),v in ptc_err.most_common(25): print(f"  {v:6d}  {name:20s} {key}")
print("\nretry by model:")
for m,v in retry_by_model.most_common(15):
    print(f"  {v:6d}  {m}   (requests {requests_by_model[m]})")
print("\nrepeat-call runs>=3:",loop_turns)
for e in loop_examples[:8]: print("  ",e)
json.dump({'ptc_err':{f"{k[0]}|{k[1]}":v for k,v in ptc_err.items()},
           'samples':{f"{k[0]}|{k[1]}":v for k,v in ptc_err_sample.items()}},
          open('deep.json','w',encoding='utf8'),ensure_ascii=False,indent=1)
