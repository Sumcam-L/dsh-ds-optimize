import json, os, sys, re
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

frust = re.compile(r'(不对|错了|不是这样|别这样|停一下|停下|重新来|你又|怎么还是|没有用|没用|不行|为什么还|再来一次|我说的是|你搞错|没听懂|不是我要的|傻了|智障|太蠢|重做|修复一下|还是不对|又错了|怎么又|别乱|别猜)')
stop_re = re.compile(r'^(/stop|stop|cancel|停下|停|别做了|取消)$', re.I)

empty_asst=[]; empty_with_usage=0; empty_usage=[]
aborts=0; abort_last_tool=Counter(); abort_turn_model=Counter()
errors_turn=0; err_reasons=Counter()
user_msgs=0; frust_msgs=0; frust_by_model=Counter(); frust_examples=[]
stop_msgs=0
per_model_user=Counter()
turn_in_tokens=defaultdict(list)
reasoning_tokens=0; out_tokens=0
this_cwd=Counter()
preset_ctr=Counter()

for path in files:
    recs=list(iter_records(path))
    if not recs: continue
    head=recs[0]
    preset_ctr[head.get('agentPreset')]+=1
    this_cwd[head.get('cwd')]+=1
    model=None; last_tool=None; cur_turn=None
    turn_has_user=Counter()
    turn_first_input=defaultdict(list)
    for r in recs:
        t=r.get('type'); d=r.get('data') or {}
        if t=='request/header':
            cfg=(d.get('header') or {}).get('config') or {}
            model=f"{cfg.get('provider')}/{cfg.get('model')}"
        elif t=='assistant/message':
            msg=d.get('message') or {}
            parts=msg.get('content') or []
            has_tool=any(p.get('type')=='tool-call' for p in parts)
            txt=''.join(p.get('text') or '' for p in parts if p.get('type')=='text')
            rsn=''.join(p.get('text') or '' for p in parts if p.get('type')=='reasoning')
            u=d.get('usage') or {}
            reasoning_tokens+=u.get('reasoningTokens') or 0
            out_tokens+=u.get('outputTokens') or 0
            if (not has_tool) and not txt.strip():
                empty_asst.append({'model':model,'turn':d.get('turn'),'step':d.get('step'),
                                   'reasoning_len':len(rsn),'usage':u})
            if u.get('inputTokens'): turn_first_input[d.get('turn')].append(u['inputTokens'])
        elif t=='tool/call':
            last_tool=d.get('name'); cur_turn=d.get('turn')
        elif t=='turn/end':
            reason=(d.get('reason') or {}).get('kind')
            if reason=='aborted':
                aborts+=1; abort_last_tool[last_tool]+=1; abort_turn_model[model]+=1
            elif reason=='error':
                errors_turn+=1; err_reasons[JSON_DUMP(d.get('reason')) if False else str((d.get('reason') or {}).get('error'))[:80]]+=1
        elif t=='user/message':
            src=d.get('source') or {}
            if src.get('kind')=='user':
                user_msgs+=1
                per_model_user[model]+=1
                c=' '.join(p.get('text') or '' for p in (d.get('content') or []) if p.get('type')=='text')
                if stop_re.match(c.strip()): stop_msgs+=1
                if frust.search(c):
                    frust_msgs+=1; frust_by_model[model]+=1
                    if len(frust_examples)<40: frust_examples.append((model,c[:120]))
    for turn,vals in turn_first_input.items():
        if vals: turn_in_tokens[model].append(vals[0])

print("presets:",preset_ctr.most_common())
print("empty assistant msgs:",len(empty_asst),"of which reasoning_text_len>0:",sum(1 for e in empty_asst if e['reasoning_len']>0))
print("reasoning tokens total:",reasoning_tokens,"output tokens:",out_tokens, "ratio", round(reasoning_tokens/max(out_tokens,1),2))
print("aborted turns:",aborts,"lastTool:",abort_last_tool.most_common(8))
print("abort by model:",abort_turn_model.most_common(8))
print("error turns:",errors_turn)
print("user msgs:",user_msgs,"frustration:",frust_msgs, round(100*frust_msgs/max(user_msgs,1),1),"%")
print("stop msgs:",stop_msgs)
print("\nfrustration by model:")
for m,v in frust_by_model.most_common(12): print(f"  {v:5d} / {per_model_user[m]:5d}  {100*v/max(per_model_user[m],1):5.1f}%  {m}")
print("\navg first-input-tokens per turn:")
for m,v in sorted(turn_in_tokens.items(), key=lambda kv:-len(kv[1]))[:12]:
    print(f"  {m:45s} n={len(v):5d} avg={sum(v)/len(v)/1000:7.1f}k max={max(v)/1000:7.1f}k")
print("\nfrust examples:")
for m,c in frust_examples[:25]: print("  ",m[:28],"|",c.replace('\n',' ')[:110])
