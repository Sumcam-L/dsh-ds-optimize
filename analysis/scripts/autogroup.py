# -*- coding: utf-8 -*-
"""验证自动分组算法：不用硬编码家族表，从工具名推导。"""
import io, re, sys
from collections import defaultdict
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf8', errors='replace')
t = open('../sysprompt_sample.txt', encoding='utf8').read()
names = sorted(set(re.findall(r'\n  ([A-Za-z_][\w]*): \{', t)))

# 英文动词前缀：这些不是"插件名"，是普通工具
VERBS = {'read','write','edit','create','generate','list','find','send','update','ask',
         'interrupt','working','get','set','add','remove','delete','run','start','stop',
         'search','fetch','open','close','load','save','apply','show','check','test'}

def group_of(n):
    if n.startswith('mcp__'):
        parts = n.split('__')
        return parts[1] if len(parts) > 2 else 'mcp'
    if '_' in n:
        p = n.split('_')[0]
        if p.lower() not in VERBS and len(p) >= 3:
            return p
    return 'core'

g = defaultdict(list)
for n in names: g[group_of(n)].append(n)

print(f"工具总数 {len(names)}，自动分出 {len(g)} 组：\n")
for k, v in sorted(g.items(), key=lambda kv: (-len(kv[1]), kv[0])):
    flag = '  ← 核心' if k == 'core' else ''
    print(f"  {k:16s} {len(v):3d} 个{flag}   {', '.join(v[:3])}{' …' if len(v) > 3 else ''}")
