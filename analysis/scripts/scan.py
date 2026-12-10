import json, os, sys, time, hashlib
from collections import Counter, defaultdict
import zstandard

ROOT = os.path.expanduser("~/.dsh/sessions")
out_sessions = []
tool_err = Counter(); tool_calls = Counter(); tool_err_examples = defaultdict(list)
retry_codes = Counter(); turn_reasons = Counter()
prov_models = Counter()
global_ctr = Counter()

def iter_records(path):
    d = zstandard.ZstdDecompressor()
    with open(path, 'rb') as f:
        r = d.stream_reader(f, read_across_frames=True)
        buf = b''
        while True:
            chunk = r.read(1 << 20)
            if not chunk:
                break
            buf += chunk
            while True:
                i = buf.find(b'\n')
                if i < 0: break
                line, buf = buf[:i], buf[i+1:]
                line = line.strip()
                if not line: continue
                try: yield json.loads(line)
                except Exception: global_ctr['bad_lines'] += 1
        if buf.strip():
            try: yield json.loads(buf)
            except Exception: global_ctr['bad_lines'] += 1

files = []
for dirpath, dirnames, filenames in os.walk(ROOT):
    for fn in filenames:
        if fn.endswith('.jsonl.zstd') or fn.endswith('.jsonl'):
            files.append(os.path.join(dirpath, fn))
files.sort()
print("session files:", len(files), file=sys.stderr)

for path in files:
    st = os.stat(path)
    sess = {'path': path, 'size': st.st_size, 'mtime': st.st_mtime}
    try:
        recs = list(iter_records(path))
    except Exception as e:
        print("FAIL", path, e, file=sys.stderr); continue
    if not recs: continue
    head = recs[0]
    sess['id'] = head.get('id'); sess['cwd'] = head.get('cwd')
    sess['createdAt'] = head.get('createdAt'); sess['preset'] = head.get('agentPreset')
    sess['parent'] = head.get('parentSession'); sess['seeded'] = head.get('isSeeded')
    sess['version'] = head.get('version')
    ctr = Counter(); reasons = Counter(); retries = Counter(); models = Counter()
    durations = []
    turn_start = {}
    last_tc_fp = None; loops = 0; repeat_same_fp = 0
    tool_call_seq = []
    tstart = None
    usage_in = usage_out = usage_cache = 0
    for r in recs:
        t = r.get('type'); d = r.get('data') or {}
        ctr[t] += 1
        if t == 'turn/start':
            turn_start[d.get('turn')] = r.get('time')
        elif t == 'turn/end':
            s = turn_start.get(d.get('turn'))
            if s and r.get('time'): durations.append((r['time']-s)/1000.0)
            reasons[(d.get('reason') or {}).get('kind')] += 1
            turn_reasons[(d.get('reason') or {}).get('kind')] += 1
        elif t == 'llm/retry':
            code = (d.get('failure') or {}).get('code')
            retries[code] += 1; retry_codes[code] += 1
        elif t == 'request/header':
            h = d.get('header') or {}
            cfg = h.get('config') or {}
            models[(cfg.get('provider'), cfg.get('model'))] += 1
            prov_models[(cfg.get('provider'), cfg.get('model'))] += 1
            if tstart is None: tstart = r.get('time')
        elif t == 'assistant/message':
            u = d.get('usage') or {}
            usage_in += u.get('inputTokens') or 0
            usage_out += u.get('outputTokens') or 0
            usage_cache += u.get('cacheReadTokens') or 0
        elif t == 'tool/call':
            nm = d.get('name'); tool_calls[nm] += 1
            args = d.get('arguments')
            fp = hashlib.md5((str(nm)+'|'+str(args)).encode('utf8','replace')).hexdigest()
            tool_call_seq.append((nm, fp))
            if fp == last_tc_fp: repeat_same_fp += 1
            last_tc_fp = fp
        elif t == 'tool/result':
            err = d.get('error')
            msg = d.get('message') or {}
            if err or msg.get('isError'):
                nm = None
                # find matching call name
                for nm2, fp2 in reversed(tool_call_seq):
                    nm = nm2; break
                tool_err[nm] += 1
                if len(tool_err_examples[nm]) < 3:
                    txt = json.dumps(err or msg, ensure_ascii=False)[:400]
                    tool_err_examples[nm].append(txt)
    sess.update({
        'records': len(recs),
        'counts': dict(ctr),
        'turn_reasons': dict(reasons),
        'retries': dict(retries),
        'models': {f"{k[0]}/{k[1]}": v for k, v in models.items()},
        'turns': ctr.get('turn/start'),
        'steps': ctr.get('step/start'),
        'tool_calls': ctr.get('tool/call'),
        'ptc_dispatch': ctr.get('tool/ptc-dispatch'),
        'compactions': ctr.get('compaction/start'),
        'usage_in': usage_in, 'usage_out': usage_out, 'usage_cache': usage_cache,
        'turn_durations_s': durations,
        'first_time': tstart, 'last_time': recs[-1].get('time'),
        'repeat_same_call': repeat_same_fp,
        'user_msgs': ctr.get('user/message'),
        'end_seeds': ctr.get('session/end-seed'),
    })
    out_sessions.append(sess)

json.dump({'sessions': out_sessions,
           'tool_err': dict(tool_err), 'tool_calls': dict(tool_calls),
           'retry_codes': dict(retry_codes), 'turn_reasons': dict(turn_reasons),
           'prov_models': {f"{k[0]}/{k[1]}": v for k, v in prov_models.items()},
           'tool_err_examples': {k: v for k, v in tool_err_examples.items()},
           'global': dict(global_ctr)},
          open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'corpus.json'), 'w', encoding='utf8'),
          ensure_ascii=False, indent=1)
print("sessions parsed:", len(out_sessions), file=sys.stderr)
print("tool calls:", sum(tool_calls.values()), "errors:", sum(tool_err.values()), file=sys.stderr)
print("retry codes:", retry_codes.most_common(), file=sys.stderr)
print("turn reasons:", turn_reasons.most_common(), file=sys.stderr)
print("models:", prov_models.most_common(), file=sys.stderr)
