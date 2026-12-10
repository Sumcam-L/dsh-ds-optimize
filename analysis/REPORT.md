# DSH 会话日志分析：DeepSeek 为什么"不好用"，以及优化插件该怎么写

数据来源：`~/.dsh/sessions` 全部 290 个 `session*.jsonl.zstd`（52 万条事件，按 session id 去重后 282 个会话、5040 个 turn、65314 个 step、63919 次工具调用）。
解压器：`zstandard` 多帧流式读取（文件是**多帧拼接**的，`zstdDecompressSync` / `-d` 只解第一帧，会以为文件只有 271 字节）。
复现脚本见 `analysis/scripts/`。

---

## 0. 一句话结论

**不是 DeepSeek 推理不行，是 harness 给它喂了一个 4 万 token 的说明书、里面 95% 是它这辈子不会用的工具；然后它闷头调 30 步工具一声不吭，用户在 11 分钟后打字"你在干什么"。**

三类问题按影响排序：

| # | 问题 | 硬数据 | 归属 |
|---|---|---|---|
| 1 | 工具声明把 prompt 撑爆 | system prompt p50 = 123K 字符（≈41K tok），其中工具声明 164K 字符 / 指令只有 1.6K | 插件可治 |
| 2 | 长时间零播报（silence） | 75% 的 assistant 消息**一个字都没有**；13.8% 的 turn 结束时也没输出文字 | 插件可治 |
| 3 | 机械性参数错误 | 662 次"缺参数/多参数"，`edit` 协议失败 260 次，18.5% 的 turn 有 ≥3 次完全相同的重复调用 | 插件可治 |

---

## 1. 上下文账本：钱不是问题，注意力才是

### 1.1 prompt 的构成

`ptc` preset（239/282 会话在用）的 system prompt：

```
system prompt 总计      p50 = 123,164 字符   p90 = 147,510   最大 = 177,078
├─ 指令部分（"## Writing code for run_code" 正文）   1,643 字符（ ≈ 550 tok， 1.0%）
└─ 工具声明块（SDK 类型定义）                    164,481 字符（≈ 54,800 tok， 99.0%）
     ├─ mcp__ida__*      125 个工具   55,995 字符   34.1%
     ├─ blender_*         14 个工具   17,351 字符   10.6%
     └─ 其余 native/插件 110 个工具  ~91,000 字符  ~55.3%
```

对比其它 preset：`liangshen` 1.7K 字符、`academic` 70K、`standard` 88K、`cordis` 139K。

按月的漂移（每个请求平均）：

| 月份 | 请求数 | 声明的工具数/请求 | 其中 IDA 工具 |
|---|---|---|---|
| 2026-09 | 97 | 6 | 6 |
| 2026-10 | 803 | 88 | 53 |
| 2026-11 | 290 | 89 | **83** |

**工具数是逐月堆上去的，不是一开始就这样。**

### 1.2 声明了但从来没用过

- 每会话声明工具数：p50 = **142**，p90 = 198
- 每会话实际用过（去重）：p50 = **8**，p90 = 26
- **利用率 p50 = 6.2%**，p90 = 17.5%
- 全语料 281 个不同工具里，**131 个一次都没被调用过**

声明次数最多、调用次数为 0 的（即每 200 多个会话都带上但从未使用）：

```
221 个会话  exit_plan_mode
212        schedule_create
207        codex_image_generate
207        kimi_attach_video
198        x_search
191        learn_meme
190        schedule_delete / schedule_update
188        blender_rt_perf / blender_rt_watch / blender_rt_opt
188        antigravity_image_generate
```

### 1.3 为什么"tokens 很多"却没烧钱，但依然致命

每条 assistant 消息的 usage：`cacheReadTokens` p50 = **195K**，而 `inputTokens` p50 只有 706。

也就是说这部分 prompt **基本都命中了 KV cache，钱上并不疼**。真正的代价是：

1. **工具选择精度**：235 个候选里选 1 个，且有 `mcp__ida__get` / `get_bytes` / `get_int` / `get_global_value` 这种一字之差的三胞胎。
2. **每次 cache 失效的惩罚**：换 preset、改工具集、compaction 之后重算。
3. **首个 turn 的 TTFT**。

所以优化目标不是"省钱"，是**缩短候选表**。

---

## 2. 沉默：用户最直接的痛点

| 指标 | 值 |
|---|---|
| assistant 消息总数 | 65,314 |
| 其中有文字（非纯工具调用） | 16,349（**25.0%**）|
| **纯工具调用、零文字** | 48,965（**75.0%**）|
| turn 结束时没有任何文字 | 698 / 5040（**13.8%**）|
| ≥3 步连续无文字的次数 | **3,288** 次 |
| 这些持续时长 | p50 = 105s，p90 = 634s，最长 **12,541s（3.5 小时）** |
| 首个文字出现的时刻 | p50 = **46s**，p90 = **369s** |
| turn 时长 | p50 91s，p75 260s，p90 **690s**，p99 3603s |
| turn 被用户中断（aborted） | 768 / 5040（**15.2%**）|
| 中断时正在跑的工具 | `bash` 占多数，中断时该次调用已耗时中位数 694s |

用户的真实反应（从日志里抓的原话）：

```
"你在干什么？"
"你在干嘛，不就写个工具吗，这么久"
"停下，我问你，我的需求是什么"
"为什么还要执行代码，你不清楚自己卡在哪里吗？？？？"
"我让你停下了吗"
```

按时间窗统计可测量的中断（36 例）：**42% 发生在超过 5 分钟没有任何文字之后**，14% 在 20 分钟之后。

### 2.1 已经有人在做这件事，但做错了

`@eddyskywalker/dsh-chatgpt-subscription` 里有 `progress_update` 工具 + 催促注入（nudge），日志里 nudge 注入了 **1,389 次**。问题是：

1. **催促文案是原生模式写的**：

   ```
   "If you are still in the middle of multi-step work, send one progress update now
    with the progress_update tool: ..."
   ```

   但在 `ptc` preset 下**只有 `run_code` 能直接调用**。日志里模型照着文案直接调了 5 次，**5 次全部失败**：

   ```
   Error: unknown tool "progress_update": only `run_code` is callable directly —
   call `progress_update` from inside a `run_code` program instead
   ```

2. **合规率低**：5 次 nudge 之后模型照办，8 次没有（且那 5 次还全报错了）。
3. **配置关了但 prompt 还留着**：`cordis.patch.yml` 里 `progressUpdates: false`，但 467 个请求的 system prompt 里仍然写着 `## 进展更新` 段和 `progress_update` 绑定（10 月下旬到 11-03），属于开关语义不一致。

**结论：现有实现在 PTC 模式下是坏的，而且它是唯一在管沉默的东西。**

---

## 3. 机械性错误税

### 3.1 错误分布（按内层 dispatch，即 `run_code` 里的 `tools.x()` 调用）

| 次数 | 错误类 | 典型 |
|---|---|---|
| 662 | `Invalid params: missing / unexpected parameters` | 全在 IDA MCP |
| 113 | `bash :: tool call aborted` | 用户中断 |
| 70 | `edit :: old_string was not found` | |
| 66 | `write :: file has not been read` | |
| 61 | `edit :: file changed since it was read` | |
| 48 | `EDITOR_BLOCKED`（Unreal 忙） | |
| 20 | `returned invalid output: value is not lossless JSON` | `uea_asset` |

**662 次参数错误里，前几名全是同一个模式：模型把 `addr` 当成参数名传，而 schema 要 `regions` / `addrs` / `queries`。**

```
137  mcp__ida__get_bytes     missing required parameters: ['regions']
126  mcp__ida__entity_query  SQLite 缓存查询失败
116  mcp__ida__xrefs_to      missing required parameters: ['addrs']
 82  mcp__ida__find_bytes    missing required parameters: ['patterns']
 75  mcp__ida__lookup_funcs  missing required parameters: ['queries']
 73  mcp__ida__func_query    missing required parameters: ['queries']
 64  mcp__ida__type_inspect  missing required parameters: ['queries']
 30  mcp__ida__type_query    missing required parameters: ['queries']
 22  mcp__ida__get_int       missing required parameters: ['queries']
 22  mcp__ida__search_structs unexpected parameters: ['limit']
 21  mcp__ida__func_query    unexpected parameters: ['limit']
```

`mcp__ida__*` 系列里 `get_bytes(regions)` / `xrefs_to(addrs)` / `func_query(queries)` 三个的顶层参数是**数组容器名**，而模型天然会写 `{addr: "0x401000"}`。这是 schema 人体工学问题，不是模型推理问题。

### 3.2 编辑协议税

`read → edit` 的观测状态机导致 129 次"文件还没读过"、61 次"读完之后文件变了"、70 次"old_string 找不到"，合计 **260 次纯浪费的往返**（每次 = 1 步 + 1 个错误结果 + 1 次重试）。

### 3.3 重试

| 指标 | 值 |
|---|---|
| `llm/retry` 事件 | 1,888 |
| 请求数 | 1,232 |
| **每请求重试** | **1.53** |

按失败码：`TRANSPORT` 1132、`SERVER` 993、`RATE_LIMIT` 80、`TIMEOUT` 57。
但**这个集中在少数几个代理路由上**（`od/` 873 retries / 171 请求、`token-rhythm/` 656/50、`magpie/qoder-cn` 213/41），`deepseek-account/deepseek-flash` 只有 6/83。

**所以这不是 DeepSeek 的问题，是 channel 的问题** —— 优化插件应该做的是"坏路由熔断/降级"，不是改模型。

### 3.4 重复调用

- **18.5% 的 turn（932 个）**里存在"完全相同的调用连续 ≥3 次"
- 最狠的一条：单 turn 内 **80 次完全相同的 `bash` 调用**（相同 command 字符串），另一个 turn 37 次
- `dsh-repeat-tool-reminder` 已经挂载了，但它只是"advisory reminder"，没有硬拦

### 3.5 工具耗时分布（决定该不该把长任务丢后台）

| 工具 | 调用数 | p50 | p90 | max |
|---|---|---|---|---|
| `run_code` | 47,796 | 1.4s | 7.8s | 600s |
| `pwsh` | 6,199 | 1.2s | 13.6s | 600s |
| `bash` | 810 | 1.4s | 7.0s | 120s |
| `blender_rt_headless` | 115 | 5.8s | 28.7s | 102s |
| `read` / `write` / `edit` / `grep` | ~3,200 | 0.0s | 0.1s | — |

**模型侧耗时远大于工具侧**：deepseek 系列的模型时间 1,041,979s vs 工具时间 489,189s，**模型占 68%**。p50 单步 10.7s / p90 32.8s。所以"慢"主要是每步重新思考，而不是工具慢 —— **每一步都在重新读 4 万 token 的工具表，这本身就慢。**

---

## 4. 顺带发现的两个 bug

### 4.1 compaction 空转 2204 次

一个 `liangshen` preset 的会话（2026-10-01，MiniMax 主力）里，`compaction/start` 出现 **2,211 次，其中 2,204 次以同一个错误结束**：

```
"next(...) is not a function or its return value is not async iterable"
```

且集中在单 turn（第 38 轮 221 次）。这是某个 `llm/stream` 或 `compaction` waterfall 监听器返回值类型不对导致的。全语料其余日期加总只有 15 次，属于那天的插件组合问题（该 profile 后来装了 `billion-context`，它会 wrap `llm/stream`）。现在没复现，但如果再装同类插件需要回归。

### 4.2 会话文件多帧 + 重复文件

- `.jsonl.zstd` 是**多帧拼接**，常规单帧解码器只能拿到第一条记录（271 字节），会误判"日志是空的"。
- 8 个 session id 有 2 个版本的落盘文件（`session.jsonl` / `.v3` / `.v4`），分析时必须按 id 去重取最大，否则统计会重复计数（我第一版脚本就踩了，虚高 7%）。

---

## 5. 优化插件设计

按 ROI 排序。每条包含：机制（用哪个 Cordis 扩展点）、预期收益、数据依据、风险。

### P0 — 工具瘦身（收益最大，风险最低）

**机制**：`ctx.tools.restrict()`（只能减不能加）+ 一个自注册的 meta-tool 实现按需加载。

- 在 `agent/created` 里按 preset / 首条用户消息给每个 agent 装一个 restrict，只留"核心集"（约 12–15 个：`bash`/`read`/`write`/`edit`/`grep`/`glob`/`todo_write`/`ask_user_question`/`job_*`）。
- MCP 家族（`mcp__ida__*` 125 个、`blender_*` 14 个、`mcp__unreal_editor`、`uea_*`）**默认全隐藏**，由一个 meta-tool `load_toolset({name})` 在需要时解禁对应家族（保留 disposer，调用时 dispose）。
- 自动启发式：首条用户消息命中关键词（`ida`/`反编译`/`unreal`/`blender`/`c4d`/`贴图`…）→ 直接预加载对应家族，省掉一次往返。

**预期**：system prompt 从 ~41K tok 降到 ~8–12K tok（MCP 家族占 44.7%，其余 never-used 的 native 工具再占 15–20%）。

**依据**：利用率 6.2%、131/281 工具从未调用、IDA 单家族 34.1%。

**风险**：模型可能"不知道有这工具"。缓解 —— meta-tool 的描述里列出所有家族名 + 一行说明，成本 ~200 tok。

---

### P1 — 播报闸门（用户体感收益最大）

**机制**：`agent/pre-step` waterfall（能改进入 step 的消息）或 `agent.inject()`。

状态用 `ctx.sessionProjections` 存一个 per-session 的 `silentSteps` 计数：

```
tools/post-execute 或 tool/result 里：无文字 step → silentSteps++
assistant/message 有 text     → silentSteps = 0
```

阈值触发（建议：`silentSteps >= 6` **或** 距上次文字 > 180s，取先到）时，注入一条**模式自适应**的短提醒：

- **ptc 模式**（只有 `run_code` 可调）：`"这一轮你先在回复正文里写 2–3 行：已完成什么、卡在哪、下一步做什么。不要调用任何工具来汇报。"`
- **native 模式**才允许提 `progress_update`。

**关键点**：现有插件的 bug 就是写了 native 模式的文案却跑在 ptc 下，导致 5/5 调用失败。这个必须按 `agent` 的 tool set 判断模式再选文案。

另外加一条 **`turn/end` 无文字兜底**：`turn/end` 时若整个 turn 无 text，注入一条 `"这一步没有给用户任何结论，下一步先用一句话收口"`。

**依据**：75% 消息无文字、3288 次沉默段、p90 634s、42% 的中断发生在 5 分钟沉默后。

---

### P2 — 参数自愈（把 662 次错误变成 0）

**机制**：`tools/execute` waterfall（dispatch 前包一层，改 `exec.arguments`）。

对 `mcp__ida__*` 做**别名归一化**，只改形状不改语义：

```
regions/addr      → {addr}
addrs/addr        → {addrs}
queries/addr      → {queries}
string 形态的 regions / addrs / queries → 数组
多余的 limit / count (server 不认) → 剥掉
instance_id 缺失 → 单实例自动补（先调一次 instance_list 缓存）
```

同样的机制顺手治 `uea_asset :: value is not lossless JSON`（20 次）。

**依据**：662 次参数错误，前 10 名全部落在这个模式里；每次错误 = 2 步（失败 + 重试），约等于白烧 1300 步。

**风险**：低。都是宽进严出的 coercion，不改业务语义。

---

### P3 — 编辑协议预检（把 260 次失败变成 1 步）

**机制**：`tools/execute` 包 `edit` / `write`，catch `FS_NOT_OBSERVED` / `FS_STALE_VERSION` / `FS_EDIT_NOT_FOUND`：

```
catch FS_NOT_OBSERVED  → 内部 read 一次 → 重放 edit   （1 步完成，模型无感）
catch FS_STALE_VERSION → 内部 read 一次 → 重放 edit
catch FS_EDIT_NOT_FOUND → 不重试，但把"最相近的 3 处文本 + 行号"放进错误里
```

**依据**：129 + 61 + 70 = 260 次往返。

---

### P4 — 硬循环闸（18.5% 的 turn）

**机制**：`ctx.tools.guard()`（同步、必定生效，不受监听器顺序影响）。

同一个 turn 内，同一个 `(tool, 规范化后的 arguments)` 第 3 次出现 → 直接 deny，错误体写成可执行指令：

```
"同一调用本 turn 已连续 3 次（内容完全一致）。停止重试。改为：(a) 说明你期望什么、
 (b) 换一个参数/工具，(c) 向我提问。"
```

参数规范化要去掉 `description`、换行、空白、时间戳这类噪声，否则拦不住。

**依据**：932 个 turn 有 ≥3 次完全相同的调用，最长 80 次。

---

### P5 — 工具结果预算（把 13.5 倍压到 3 倍）

现状：工具结果总计 **115.0M 字符**，模型输出文字只有 **8.5M 字符**，**13.5 倍**。p50 522、p90 4.1K、p99 15K、**max 166K**。

`dsh-compaction-tool-result-pruner` 已挂载，但配置是 `thresholdChars: 8192` 且**只在 compaction 压力触发**时才裁 —— 也就是说大部分时候不生效。

**机制**：`tools/post-execute` 里无条件调用 `ctx.toolResultPruner.pruneContent()`，用**按工具区分的预算**：

```
bash / pwsh            6,000 字符（保留首 4K + 尾 1K + 中间标记）
read                   8,000（read 本身支持 offset/limit，超了提示模型分段）
mcp__ida__disasm       3,000（反汇编可以再要）
mcp__ida__decompile    6,000
其它                    4,000
```

**依据**：`spill` 服务已在（`maxInlineTokens: 12500`），pruner 服务已在，只是策略太保守。

**风险**：裁掉的内容模型可能真需要。缓解 —— 保留"完整版在日志里 + 用 `offset` 再取"的提示语。

---

### P6 — 坏路由熔断

**机制**：`agent/request-error` waterfall。

现状每请求 1.53 次重试，但集中在 `od/`、`token-rhythm/`、`magpie/qoder-cn` 三个路由；`deepseek-account` 几乎不重试。

**不做**通用 backoff 调参（DSH 已有 `RATE_LIMIT/SERVER/TIMEOUT/TRANSPORT` 策略），而是做**per-provider 熔断**：同 provider 连续 N 次 `TRANSPORT` → 本 turn 内降级到备用 provider，并给用户一行提示。

**依据**：od 873/171 = 5.1 次/请求，token-rhythm 656/50 = 13.1 次/请求。

---

## 6. 建议的落地顺序

| 阶段 | 内容 | 预期 | 工作量 |
|---|---|---|---|
| 1 | P2 参数自愈 + P3 编辑预检 | 立竿见影，几乎零风险，直接减少 ~1900 步 | 小 |
| 2 | P1 播报闸门（含 ptc 文案） | 用户体感，直击"不好用" | 小 |
| 3 | P0 工具瘦身 | prompt 从 41K 降到 ~10K，工具选择精度 | 中（要设计核心集和家族表） |
| 4 | P4 硬循环闸 | 18.5% 的 turn | 小 |
| 5 | P5 结果预算 | 上下文压力、compaction 频率 | 小 |
| 6 | P6 路由熔断 | 稳定性 | 中 |

打包成一个 bundle（`dsh-ds-optimize`），每个 P 是一个可单独开关的子插件，配置全部走 `cordis.patch.yml` 的 `Config`，这样升级不丢。

---

## 7. 动手前需要你确认的

1. **P0 的核心集**：默认留哪些工具？（我倾向 `bash`/`read`/`write`/`edit`/`grep`/`glob`/`todo_write`/`ask_user_question`，其余全按家族懒加载）
2. **主题名**：`dsh-ds-optimize` 这个 workspace 已经建好了，bundle 名字沿用？
3. **先做哪一段**：我建议从 **P2+P3**（无风险、数据最硬）开始，一次到位验证管线，再上 P1。
4. **P5 会不会误伤**：你的 IDA 反汇编/反编译结果动辄上万行，3K 预算可能太狠，需要你定一个可接受的值。

---

## 附：分析脚本

`analysis/scripts/` 下 31 个脚本，都只读 `~/.dsh/sessions`，可重复执行：

| 脚本 | 作用 |
|---|---|
| `scan.py` | 全语料扫描 → `corpus.json`（会话级指标） |
| `summary.py` | 去重后的总账（本文大部分数字来自这里） |
| `deep4.py` / `sysp.py` | system prompt 体量拆分 |
| `used.py` | 声明 vs 实际使用的工具 |
| `final2.py` / `silence.py` / `silence2.py` | 沉默段与中断归因 |
| `errtax.py` / `editerr.py` | 错误分类 |
| `mismatch.py` / `nudge2.py` / `pu.py` | `progress_update` 契约错位 |
| `verify.py` | 去重 + 跨会话校验 |
| `z1.py` / `comp2.py` | compaction 失败归因 |
| `timeline.py` | 按月漂移 |
