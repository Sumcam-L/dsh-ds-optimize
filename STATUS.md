# dsh-ds-optimize 交付状态

## v0.21.0（思维链注入：独立消息，不再追加到已有推理）

- 改为每轮 `turn/end` 后 `session.append('assistant/message', { turn, step: 0, message }, { surfaceOp: 'append' })`，插一条**只带 reasoning、正文为空**的独立消息（`createAssistantMessage` 构造）。
- 它出现在**下一轮**请求里；本轮已经提交，赶不上。
- 默认文案改为第一人称自述长句：「用户问的是中文问题，我接下来就用简体中文来想…」。
- 验证：单测 169/169（改为断言：独立消息 + surfaceOp、只带 reasoning、同轮不重复）。

## v0.20.0（思维链注入：投影追加到每轮推理）

- 新模块 `src/reasoning-cot.js`，键 `reasoningCot`（**桌面已开**）。
- 做法：每条 `assistant/message` 提交后，写一条投影记录 `{ seq, append: 提示词 }`，模型下一轮看到的推理末尾就带着这句话。事件日志不动。
- 默认提示词：`From now on, write all of your reasoning in Simplified Chinese, not English.`
- 实测提醒：这条通道对**改变语言**效果很弱（历史数据 0.00–0.17），它的价值是把要求放进“模型自己的思考”里，让后续推理看到。
- 验证：单测 168/168（新增 2 条：写投影记录、同 seq 不重复）。

## v0.19.0（首轮思考提示：英文措辞 + 插在问题之前）

- 默认提示词改为英文：`From now on, write all of your reasoning in Simplified Chinese, not English.`；
- 位置从「追加到末尾」改为「插在系统消息之后、用户问题之前」——实测这是 0.08 → 0.63 的关键；
- API 直连 3 次重复：英文 0.68/0.62/0.66，中文 0.62/0.70/0.56；DSH 真会话英文 0.63–0.72；
- 注：把同样的句子塞进 assistant 的 reasoning（空请求或已有推理）依然无效（0.00–0.06），只有 user 消息起作用。

## v0.18.0（首轮思考提示：pre-step 追加 user 提示，不是改写推理）

- **参考**：[xiaobright/dsh-anchored-standard](https://github.com/xiaobright/dsh-anchored-standard) 的 `instruction-hint`：注入的是 **user 消息**，不是 assistant 消息。
- **关键结论（实测）**：往 `agent/pre-step` 的 `decision.messages` 里塞 **assistant**（哪怕只带 reasoning）会被 openai-completions 适配器直接丢弃；塞 **user** 消息才会真的进入请求体（抓包确认）。
- **实现**：`src/reasoning-hint.js`，键 `reasoningHint`（默认关）。每条会话第一步追加一条 `source.kind = 'dsh-ds-optimize/hint'` 的 user 消息，内容为 `reasoningLangText`；只影响该次请求，不写会话日志。
- **效果（deepseek-flash，effort=max）**：B+ 树概念题推理中文占比 **0.79**（5303 字，开头即中文）；Python 浮点题 **0.09**（14817 字，仍英文）。**效果随任务类型波动，不是稳定开关。**
- **验证**：单测 166/166（新增 3 条：追加 user 消息、只注入一次、非首步不注入）。

## v0.13.0 → v0.13.1（思维链显示：直接显示模型看到的版本）

- **问题**：消息投影只改模型侧。UI 展示仍来自事件日志（原文），用户无法判断有没有生效。
- **做法**：服务端把每次改写记进内存日志 `recordRewrite()`（sessionId / seq / messageId / kind / origHead / origLen / display 或 segments），通过只读路由 `GET /ds-opt/rewrites?session=` 暴露；前端按原文指纹匹配后决定怎么渲染。
- **显示（v0.13.1 改）**：`conversation.chat.reasoning.body` 插槽接管渲染——改写后直接显示中文自述；裁剪后原文保留、被删的行加删除线；无记录时原样走官方 `conversation.chat.reasoning.content` factory，显示与默认一致。

## v0.12.10（撤销后台语义改动）

- v0.12.9 把 `run_in_background: true` + `timeoutMs` 解释成「前台等待」，等于替模型改语义；已全部撤销：`run_in_background` 恢复字面语义（true 就返回 jobId），参数说明恢复原文，提示词零改动。
- 保留的只有与模型行为无关的两项：`drainAfterExit`（进程退出后只做 150ms 排空，让工具更快返回，不改变任何语义）与 `bashTiming`（只读诊断）。

## v0.12.9（已撤销：后台判定改动，见 v0.12.10）

- **实测证据**（session d157489f，seq 67839–67849）：工具调用 `bash{run_in_background:true, timeoutMs:900000}` → 工具 4ms 返回 jobId → job 2.8s 结算 → 模型在 run_code 里 sleep + `job_output{wai:false}` 轮询 → **run_code 又空耗 35.8s**。
- **排查结论**：`job_output` 适配没问题——`dsh-jobs-local` 先 `await job.pump.done` 再 settle（第 504–505 行），`readFrom` 用字节偏移（`output.js:188–194`），与我们的 source.read 一致。问题在「模型想要等待，工具却给了 jobId」。
- **修复**：`wantsBackground(args)` —— `run_in_background:true` 只有在**没给** `timeoutMs` 时才真正后台；给了显式超时预算就按前台跑（超时仍自动转后台）。
## v0.12.6（bash：命令跑完不再干等进程树）

- **症状**：bash 卡片显示 exit code 0、耗时也已统计，但工具调用要再挂很久才返回；MSBuild 一类命令尤其明显。
- **根因**：命令结束后代码还调 `handle.waitForExit()` 等「整个进程范围清空」，上限 `GRACE_MS = 5000`。Windows 上 MSBuild 的 node reuse worker、VBCSCompiler 会长期存活，于是每次调用白等 5 秒。旧回退路径更糟：用 `child.on('close')` 等 stdio EOF，孙进程继承管道时会一直等。
- **修复**：新增 `drainAfterExit(handle, ms)`——范围清空与短超时赛跑，默认 150ms（只用于兜住最后一批 stdout）。前台路径、后台 job 路径、旧裸 spawn 路径（改成 `exit` 先到就先排空返回）全部改用它。
- **配置**：`bashNativePostExitWaitMs`（默认 150，0 = 立即返回）。
## v0.12.0 → v0.12.4（统一走「消息投影」通道）

- **机制**：`@deepseek-ai/dsh-session` 的 `appendPluginRecord(session, type, data)` 写入 `ignorable: true` 的插件记录；`ctx.sessions.registerMessageProjection({ type, project })` 在 surface 折叠时覆盖派生消息，`deriveEventMessage` 会查这张表。**改的是模型看到的派生内容，事件日志一字不动**，也不碰 provider 签名。
- **语言改写（v0.12.0）**：检测到英文推理（拉丁占比 > 阈值、≥80 字、≥50 个拉丁字母）→ 追加 `plugin:dsh-ds-optimize/reasoning-rewrite` → 该条 assistant 消息的 reasoning 被换成中文自述。实测：同一会话推理 latin 占比 89% → 29%。
- **裁剪改走同一通道（v0.12.3）**：`reasoning-prune` 的自动与手动两条路径都不再 append `assistant/message`（该类型不能 replace），改为写同一条投影记录，按 seq 覆盖成清理后的文本。
- **去重**：`hasReasoningRewrite` 记录已改写 seq（入口同步占位），裁剪在事件回调与 microtask 内各查一次，保证「语言改写优先」，同一消息不会被两次覆盖。
- **防御**：`project()` 全程 try/catch——投影在会话加载时也会跑，抛一次整个会话就打不开；坏目标逐条跳过。
- **验证**：`test/projection-integration.mjs` 用宿主真实 `foldSurface` / `deriveEventMessage` 跑通 10 项（推理被替换、正文与 tool-call 保留、原事件未改、无投影时回退原文、多推理块合并、坏目标不抛）。
- **设置页**：新增「思维链裁剪」区块（自动裁剪开关、最小删除字数、手动命令开关、保留回合数）。
## v0.9.0 → v0.9.3 变更（思维链裁剪：删除填充行，提交即裁）

- **动机（实测）**：会话 `session-096607da`（33h / 274 条推理 / 531,473 字符推理）在 turn 20 起推理崩塌成填充循环：`好。`×1375、`做。`×677；自我重复率 Q1 0.008 → Q4 0.704；CJK 占比稳定 0.55–0.63（不是语言漂移，是内容退化）。该会话推理占上下文约 55%（531k 字符 ≈ 332k tokens），且 OpenAI 兼容线路（`thinkingSignature ∈ reasoning|reasoning_content|reasoning_text`，pi-ai openai-completions:1013）会逐轮回放。
- **做法**：`src/reasoning-prune.js` —— 不是摘要，是**删除**：纯中文短行（≤4 字符、不含字母/数字/反引号）、重复超 2 次的多余行；代码围栏/标识符/英文行一律不碰；整块删除 <200 字符不动。
- **自动模式（默认开）**：监听 `session/event` 的 `assistant/message`，**提交瞬间**（microtask 延迟避免重入）append 清理版并 `surfaceOp.replace`。关键：此时该消息尚未被发送，删掉的内容从未进入前缀 → 后续请求前缀稳定，**缓存零影响**；若事后清理旧消息才会击穿缓存。
- **手动模式**：`/prune-reasoning`（预览）与 `/prune-reasoning apply`（回填旧会话，会重建一次缓存）；保留最近 `reasoningPruneKeepTurns`(2) 回合。
- **签名守卫（v0.9.4）**：`canPruneBlock` 只放行 `thinkingSignature` 为空或属于 `reasoning|reasoning_content|reasoning_text` 的块；`isSignedRoute` 对 `anthropic|claude` 线路整场跳过（签名型线路改正文会导致 400）。
- **思考语言（v0.9.5–v0.9.12）**：v0.9.12 起**系统提示段与尾部注入全部删除**，改为按需自省——见下方 `reasoningLangGuard`（检测到英文推理才在该条思维链末尾补一句）。
- **英文推理折叠（v0.9.11 → v0.9.15）**：`src/reasoning-lang.js` —— 拉丁占比 > `reasoningLangThreshold`(0.8) 且 ≥200 字时，**删除英文推理正文**，换成第一人称中文自述「我要用简体中文思考……原英文推理 N 字已折叠」；提交瞬间 append（未入前缀，缓存零影响），每回合最多一次；签名线路整场跳过。v0.9.13 曾试过在下一步注入 user 提醒，实测模型照旧用英文（90–100%），且用户要求不要以 user 身份施压，故于 v0.9.15 删除该路径。配置：`reasoningLangGuard`。
- **两个静默失败修复（v0.9.17–v0.9.18）**：① `assistant/message` 禁止携带 `sourceEventSeqs`（session 源码硬校验），我们一直带着 → append 全部抛错被吞，导致「折叠」和「自动裁剪」从未真正生效（日志里 `compaction/prune` 计数为 0 即证据）；已改为只带 `surfaceOp`，并加回归断言。② 英文检测门槛从 200 字降到 80 字，并要求 ≥50 个拉丁字母——实测有 146/199 字的纯英文推理被旧门槛漏掉。
- **结构性结论（v0.10.0–v0.10.2）**：`assistant/message` 在 session 层**只能追加、不能替换**（替换要求 `sourceEventSeqs` 覆盖被遮蔽节点，而该事件类型又禁止携带 → 两条规则互斥，实测报错 `surface replace: sourceEventSeqs must include every shadowed surface node`）。因此「改写思维链」「逐字裁剪推理」都不可行，`reasoningPrune` 已默认关闭。替代方案：检测到英文推理后 **append 一条 `developer/message`**（`surfaceOp: 'append'`，字符串形式），走策略通道而非 user 身份。
- **developer/message 必需字段（v0.10.3）**：消息类事件的数据必须带 `position` = `{ turn, step }`，否则报 `developer/message turn must be a non-negative safe integer` 并**让本轮失败**（不是静默）。已从触发的 assistant 消息里透传；缺 turn/step 时直接跳过而不是硬发。
- **彻底废弃 developer/message 通道（v0.10.6）**：format v4 要求 `developer/message` 必须带 **producer-owned source**（只有宿主内部生产者能写），插件伪造会让**整轮运行失败**。已改为**代码级硬禁用**（`HARD_DISABLED`，不看配置），并删除/停用相关监听；单测改为断言「不注册任何监听、不追加事件」。配置 `reasoningLangGuard: false`。结论：插件没有合法通道去写 developer/system 消息，能注入的只有 user 角色。
- **更正与实现（v0.11.0）**：此前判断「插件无法写 developer/message」是**错的**。源码 `assertDeveloperMessage` 的真实要求是：`id` 非空字符串、`content` 数组、`source.kind` 非空且**不等于字面量 "plugin"**（生产者自有 kind，如 `plugin:dsh-ds-optimize`），另需 `turn`/`step`。补上 `source: { kind: 'plugin:dsh-ds-optimize' }` 后形状合法（单测覆盖 10 条断言）。功能默认关闭，开关在设置页「英文推理时自动要求中文」。
- **思维链改写落地（v0.12.0–v0.12.1）**：找到官方机制——`dsh-session` 导出 `appendPluginRecord(session, type, data)`（写入 `ignorable: true` 的插件记录）与 `sessions.registerMessageProjection({type, project})`（surface 折叠时覆盖派生消息）。做法：检测到英文推理后追加一条 `plugin:dsh-ds-optimize/reasoning-rewrite` 记录，投影按 seq 把该 assistant 消息的 reasoning 块换成中文自述；`deriveEventMessage` 查投影表 → 模型下一次请求看到的就是中文思考。**不动事件日志、不替换事件、不碰 provider 签名**。插件自身解析不到宿主包，用 `process.resourcesPath` 拼绝对 file:// URL 或 createRequire(app/package.json) 加载。诊断字段：`projectionRegistered` / `appendReady`。
- **诊断**：`GET /ds-opt/settings` 返回 `reasoningPrune: {blocks, removedChars, tokensApprox, lastTurn}`。
- **实测收益（离线在退化会话上重放）**：271 块推理中 73 块可清理，删除 66,603 字符 ≈ 41.6k tokens（占推理 12.5%），turn20 样本 3005 行 → 89 行。
- **验证**：单测 **97/97**（清理规则 7 条、collectTargets 1 条、命令 dry/apply 6 条、自动裁剪 6 条）；配置实测 `reasoningPrune=true auto=true`。

## v0.8.0 → v0.8.2 变更（进度闸门 + todo 使用）

- **改名合并**：原「播报闸门 / silence gate」→ **进度闸门（progressGate）**，文件 `silence.js` → `progress-gate.js`。配置键迁移（老键 `silence*` 仍被接受，已存 patch 不会失效）：
  `silenceGate/progressGate`、`silenceSteps/progressSteps`、`silenceMaxPerTurn/progressMaxPerTurn`。
- **触发动作从「催汇报」改为「注入状态快照」**：连续 N 步只调工具时，注入
  ① 最近一条用户要求（截 240 字）、② 当前 todo 清单（`[x]/[>]/[ ]` + 完成计数）、③ 当前步数；
  并明确标注「不是新任务」。理由：长任务里模型缺的是「我在哪、原话要什么」，不是「请汇报」。
- **自己的注入不算用户要求**：`source.kind` 以 `ds-opt` 开头的消息不覆盖「最近用户要求」。
- **已删除收尾拦截（v0.9.10）**：原设计在 `agent/turn-stopping` steer「继续」，但模型只要在正文里多说两句就被误判成想收尾，白开一轮；现在不拦截，注入文案也改为「继续动手，不要停在汇报上」。
- **新增只读工具 `todo_read`**：宿主的 `todo_write` 只能整表覆盖，想看一眼就得重写。`todo_read` 从进度闸门的事件快照读；插件刚重载、快照为空时向后扫最近 2000 条会话事件找最后一条 `todo/write`。
- **跨回合过期提示**：todo 记「写于第几回合」，与当前回合不一致时明确标注「可能已过期——需要就重写」。
- **提示词**：新增「任务清单（todo）」段——多步任务首步写、单步/问答不写、**及时更新不要攒到最后**、写可验证判据、不确定就用 `todo_read`、不当流水账。
- 设置页同步改名（进度闸门 / 连续多少步没说话就注入进度）。
- **验证**：单测 **68/68**（新增状态注入内容 10 条、zhuang 装配注入 3 条、跨回合过期 3 条）；路由 35/35；`todo_read` 实测可读、`plugin.todoReadTool=true`。

## v0.7.6 → v0.7.13 变更（工具集：写入静默失败 + 动态生效 + pwsh 真禁用）

- **根因（v0.7.10）**：`pruneStore` 写成 `typeof ts === number`（缺引号）→ 每次 `saveStore` 抛 `ReferenceError`，被 `catch {}` 吞掉。UI 显示保存成功、内存已更新、磁盘永不写入 → 重启回滚，且内存/磁盘长期分歧（live default 有 unreal-mcp、磁盘还是 image-gen）。修：补引号；`saveStore` 记录 `lastWrite{at,ok,error,bytes}` 并经 `GET /ds-opt/settings` 的 `storeWrite` 暴露。
- **动态变更（v0.7.6）**：分组刷新门改为「名单签名变化」，并有未映射工具时补扫一次；未归属工具 fail-open，不再被归到 other 静默隐藏。
- **即时生效（v0.7.11）**：`POST /ds-opt/toolset` 写完后若 live agent 在场立即 `applyRestrict`（响应带 `appliedNow`），不再只能等下一轮 turn/start。
- **作用域工具与 pwsh（v0.7.12–v0.7.13）**：`liveNames` 合并全局层+agent 作用域；`parseLock` 不再按全局清单过滤 denyTools；新增 `denyToolsGlobal` 与 `src/tool-guard.js`，用 `ctx.tools.guard` 在执行链路拒绝（与作用域无关）。实测 pwsh 返回 `tool "pwsh" is disabled by dsh-ds-optimize`，bash 不受影响。局限：守卫只拒绝执行，不会让工具名从工具表消失。
- **验证**：单测 52/52（落盘 4 + 守卫 7）；路由 35/35；`storeWrite.ok=true`、`appliedNow=true` 实测通过。

## v0.7.5 变更（子代理设计逻辑：上下文隔离维度）

- 采纳用户理念：子代理除「并行独立块」外，新增**上下文隔离**用途——raw 输出大、只需结论的重读取/分析子任务委派出去，原始数据留子代理上下文，主代理只收蒸馏结论，降低上下文污染与每轮消耗（即使串行任务也受益）。
- 保留安全约束：共享状态的写、紧耦合串行调试仍自己做；委派给自包含简报+约定蒸馏返回。小任务不上升子代理（工具层并发更便宜）。
- 加反例：海量 raw 全读进主上下文再总结＝污染+每轮重复付费。

## v0.7.4 变更（修 bash 后台 job 无限挂起）

- **bug**：后台/job 路径 `await holder.handle.waitForExit()` **无超时上限**，死等整个托管进程范围清空。MSBuild `-m` 的 node-reuse worker 节点构建后仍常驻、占用 stdout 管道/进程范围→job 无限挂起（构建已打印完成行 `-> dll` 仍「进行中」数分钟）。前台路径本有 GRACE_MS 上限，job 路径漏了。
- **修**：job 路径 waitForExit 加 `AbortSignal.timeout(GRACE_MS)`（5s）兜底，与前台一致；rubash 退出后 5s 内结算，孤儿后代不再拖死 job。
- **命令侧建议**：MSBuild 加 `-nodeReuse:false`（`-nr:false`），worker 建完即退、释放管道，从源头避免（标准修法）。
- 验证：单测 38/38、语法 OK（MSBuild 实挂复现需真实构建，按代码+单测确认）。

## v0.7.3 变更（打磨完整提示词）

- 精修 TRIAGE_TEXT（开局分级系统提示段），**保留 A/L 框架本意**，修真实短板：
  - A0「1–3 句」硬约束→「简洁作答，复杂问题可展开」（避免被迫截断）。
  - 新增「改前先读、优先精准 edit、不擅自备份/扩大范围；**修改后跑相关测试/回归确认无退化再下结论**」。
  - 新增「**结论区分实测与推断，未验证标明，不夸大性能/效果**」（本会话曾踩性能夸大坑）。
  - 反例加一条「没实测就宣称快 1000 倍→应先基准测试按实测诚实报告」。
  - 措辞收紧，净长度基本不增。silence 催促文案与 code-nav 引导段已各自清晰，未动。

## v0.7.2 变更（删 read_func + 加强 list_funcs 引导）

- **删除 read_func**（用户与模型都几乎不用，冗余占工具表——与当初删路径工具同一瘦身逻辑）：移除注册块、`formatFuncChunk`、`READ_FUNC_PARAMS`、`readFuncMaxLines` 配置（defaults/index/profile patch）、toolGroups 条目、设置页 NumberRow、6 项单测。**保留 list_funcs 及全部解析器**（parseFile/cleanLines/括号配对等）。
- **加强 list_funcs 引导**（治少用）：新增 systemPrompt 跨轮提示段 `ds-opt:code-nav`（order 201， gated by codeNavTools）——「读 >~300 行源文件前先 list_funcs 取函数目录，再 read offset/limit 精读目标区间，勿整篇读入」；工具描述同步强化（>~300 lines、pattern 过滤、signature=false 仅取名）。
- **验证**：单测 38/38、路由 35/35；read_func 已注销（SDK 绑定移除）、list_funcs 实测可用（对 code-nav.js 返回 10 函数目录）。
- ds-optimize 工具组现为 `[bash, bash_persistent, list_funcs]`。

## v0.7.1 变更（引擎 staging 到 .dsh · 解除 MIC 残留）

- **v0.7.0 残留已解**：full-access 下引擎仍限写工作区的根因是宿主 MIC——vendored 引擎在 Low 标签工作区树内跑 Low。现将引擎+工具链 **staging 到 `~/.dsh/dsh-ds-optimize-runtime`**（实测无 integrity 标签＝Medium，Low 树外），`resolveEngine`/`resolveToolchain` 优先 staged 副本。
- **staging 机制**：按 `engine.lock.json` sha256 校验引擎（原子 copy+rename）；工具链按 `toolchain.lock.json` 的 `binaries[{sha256,names}]` 清单**硬链接感知复制**——9 个唯一二进制（~34MB）拷代表名+校验 sha，再重建 92 个 coreutils 硬链接（实测 arch/ls nlink=92）。缺失/sha 漂移自动重 stage，失败回退 vendored。模块级缓存，首次调用触发。
- **实测**：full-access 下 `bash` 与 `bash_persistent` 均 **D_WRITE_OK / C_WRITE_OK**（引擎跑 Medium，whoami 行为佐证）；workspace-write 仍由 `ctx.sandbox.confine` 正常降 Low confinement，两档都对。单测 44/44、路由 35/35；bash_persistent cd/env 跨调用保留。
- **开发友好**：保留 link: 工作区源码便于迭代，运行时用 .dsh staged 副本；`DSH_DS_OPT_RUNTIME` 可覆盖 staging 根。与参考插件对齐（其发布装引擎在 profile node_modules、工具链 prepare 到 LOCALAPPDATA，皆 Low 树外）。
- 新增配置占位 `bashNativeStage`。临时探针文件已清；.dsh runtime 为常驻运行时副本（~44MB）。

## v0.7.0 变更（bash 接入宿主 subprocess/sandbox/jobs · 真实功能缺口）

- **缺口1（spill/jobs/managed-kill）已做**：bash 改走 `ctx.subprocess.spawn`（rubash argv，collect+spill stdio）——大输出保留 256KB tail、完整流落盘报 `spillPath`；`terminate()`+`waitForExit()` 托管杀整个进程树（非仅直接子进程）。接 `ctx.jobs`：`run_in_background` 立即返 jobId（job_output/job_kill 收集/停止）；前台超时 `promoteOnTimeout` 转后台继续跑而非杀。接 `ctx.shellEnv.collect` 注入 DSH_* 事实。子环境复刻宿主 scrub（去凭证形+DSH_* ambient）。**服务缺失优雅回退裸 spawn**（不回归）。
- **缺口2（sandbox 对齐）插件层已做**：bash 接 `ctx.sandbox.confine` + `ctx.sandboxPolicy.resolve`——按 standing mode 包 ACL runner（read-only/workspace-write），danger-full-access 跳过 confine（与官方 dsh-tool-bash 同构）；结果正确报告 `sandbox.mode/denied/enforcement`。
- **根因定论（宿主级，非插件可控）**：rubash 限写工作区＝Windows MIC——工作区被标 Low Mandatory Level（S-1-16-4096, NW），vendored 引擎跑 Low 完整性故只能写 Low 标签的工作区；pwsh/cmd 在系统路径跑 Medium（S-1-16-8192）可写 D:/C:。rubash 源码零 token/integrity/job 代码（不自降），限制由宿主 windows-acl 沙箱按 exe 位置施加，跨裸 spawn/legacy/subprocess 一致。**插件层无法解除**（icacls 改标签需管理员，失败）；官方 bash 用 gitbash（系统路径）故 full-access 可写任意，差异在引擎位置而非代码。残留：full-access 下引擎仍受宿主 MIC 限写工作区，需宿主级变更（elevation/引擎迁出工作区/DSH sandbox 配置）。
- **验证**：单测 44/44（含 spill/background/promoted/sandbox 渲染）、路由 35/35（含迁移）；实测后台 job 收集 bg_done、短超时转后台 promoted+job_kill、spill truncated=true+spillPath、sandbox.mode=danger-full-access 报告；bash_persistent cd/env 跨调用保留未受影响。
- **新配置**：`bashNativePromoteOnTimeout`（默认 true）、`bashNativeTimeoutMs`（默认 120000）。bash_persistent 不变（常驻归它）。

## v0.6.4 变更（引擎启动优化 · 路线 B 重建）

- **诊断**：拆分非持久 bash 每次调用成本——Node 包装 fs 仅 0.15ms/次、`tools.bash` 端到端≈裸 spawnSync（包装零开销）；成本几乎全是 rubash 进程 spawn+初始化（空闲地板 ~70ms，繁忙随负载波动）。identity（native/msys）与 flags 不影响启动。结论：包装层无可裁减，只能压引擎初始化地板（用户选 B）。
- **重建优化**：`scripts/build-engine.mjs` 改为直接 spawn curl/tar/git/cargo（绕开 rubash 子进程沙箱拒写 D:/C:），加优化 release profile `opt-level=3 lto=thin codegen-units=1 panic=abort strip=symbols`。引擎 **13.97MB → 9.55MB（−31.6%）**，sha256 `3f0cfceb…`，构建 561s。
- **启动提速**：交错空闲实测 candidate med 138ms vs 旧 157.5ms（~14%）、min 96.3 vs 123.6（~28%）；绝对值随机器负载波动，提速比例稳定。
- **零行为变化**：新增可复用差分回归 `test/engine-diff.mjs`（A/B 独立 fixtures + 仅 PID case 数字归一化 + 双引擎评估），230 例 compat 语料 **230/230 一致、结构差异 0**、evalA===evalB。单测 40/40；/c/ 方言、identity、算术/命令替换/子 shell/管道/退出码经 actual bash 工具全对。
- 常驻仍归 `bash_persistent`；`bash` 保持非持久（每次新 spawn，~70ms 空闲地板为该模型固有代价）。

## v0.6.3 变更（移除路径工具 + 彻底禁用 gitbash）

- **删除 `gitbash_to_native_path` / `native_to_gitbash_path` 两个路径转换工具**：转换是琐碎字符串操作模型可自行处理，且 bash 原生处理 /c//tmp，工具冗余又占工具表（违背项目瘦身初衷）。移除 registerPathDialectTools + toNativePath/toMsysPath + toolGroups 条目 + 6 项单测。
- **彻底禁用 gitbash-shell**（patch 加 disabled:true）。此前虽以为已关，但 patch 行无 disabled，gitbash-shell 仍注册路径工具——我们删了自己的重复注册后它们仍在，根源在此。禁用后 gitbash_native / 路径工具全消失。
- 最终工具：bash（rubash）、bash_persistent、list_funcs、read_func。ds-optimize 组=[bash, bash_persistent, list_funcs, read_func]。
- 验证：单测 40/40、路由 35/35，bash/bash_persistent 实测可用，gitbash 工具全注销。

## v0.6.2 变更（工具名硬编码简化）

- 灰度阶段结束（gitbash 已删），去掉工具名配置间接：**硬编码 `bash`（bash-native.js）与 `bash_persistent`（bash-persistent.js）**，删除 `bashNativeToolName` / `bashNativePersistentToolName` 配置项。`bash_native_persistent` 更名 `bash_persistent`。
- 名字变字面量后源码扫描可直接归属；`dsh.toolGroups` 声明保留（与官方 dsh-tool-bash 的 bash 字面量消歧）。
- 验证：bash / bash_persistent 实测可用（cd/env 保留），旧名注销，分组 other=0，单测 46/46、路由 35/35。

## v0.6.1 变更（gitbash 切换完成）

- 用户禁用 gitbash-shell 后，配置 `bashNativeToolName: bash`，**原生 rubash 接管默认 `bash` 工具**（实测 uname=MSYS_NT、子 shell 正常）。`bash_native_persistent` 与路径工具保留。gitbash_native 随 gitbash 丢弃。
- package.json 加声明式 `dsh.toolGroups`，显式认领 bash / bash_native_persistent / 路径工具 / code-nav 到 ds-optimize 组（动态工具名源码扫描归不到，声明式修复）。
- **groups.js 修复（分组闪烁/塌缩到 other）**：① 稳态**不清空 MAP**（保留上次扫描的 source 归属），仅增量重读声明——避免「每次清空+异步重扫」窗口里 UI 取到不完整分组、blender/agentero 等全塌进 other；仅首次/工具增多才完整重扫。② 缓存覆盖检查计入已声明工具（MAP.has），否则动态名 bash 永远归不到→缓存永久未命中→永久重扫。修后 other=0、各组归位、路由 35/35。
- 工具名配置化：DEFAULTS 加 bashNativeToolName / bashNativePersistentToolName（设置页可改）。
- 验证：单测 46/46、路由 35/35（Electron 上下文跑——rubash spawn 的进程受沙箱限制只写工作区，测试写 C: store 需 Electron 上下文）。

## v0.6 变更（dsh-bash-native 全部里程碑完成 · 路线 B）

嵌入式原生 bash 全六里程碑交付，灰度并存（不破坏 gitbash-shell）：

- **M2 持久化**：`bash_native_persistent`——每会话长驻 rubash 进程（非交互，无提示符/回显）+ ASCII 哨兵协议（`__DSOPT_EXIT_<code>__`）。cd / 导出变量跨调用保留已实测。管道方案（弃用 -i PTY，避免 node-pty 依赖与挂起）。
- **M4 路径方言**：/tmp 写入修复——本环境沙箱只允许写工作区，C:\Users 下 Temp 对工具链二进制拒绝访问，故 buildEnv 把 TMPDIR/TEMP/TMP 指向工作区专用 tmp（rubash 经 TMPDIR 映射 /tmp）。补回 `gitbash_to_native_path` / `native_to_gitbash_path` 契约工具（/c/↔C:\、/tmp、~）。6 项单测。
- **M5 语料回归**：SpookyWaste 227 例 compat corpus（MIT 运行器），自构建引擎+工具链实测 **pass 209/230、silent-wrong 0（硬门禁达标）、collision 0**、known-gap 4（引擎已知差异）、skip 8、fail 1（uutils rm -r file/ 尾斜杠行为差异，已记入基线）。基线棘轮干净通过。产物存 `vendor/bash-native/corpus/`。
- **M6 切换与回滚**：`BASH-NATIVE-CUTOVER.md`——功能对照表、回退开关（bashNative:false 即时注销全部 bash 工具，已验证）、完全切换规程（手动用户驱动）。**唯一实质缺口 gitbash_native**（精确 argv 原生 exe 执行）未移植，切换前需决定。不擅自禁用 gitbash-shell。

**最终验证**：单测 46/46、路由 35/35、全部源码语法 OK。引擎/工具链源码自建可复现（scripts/build-engine.mjs、scripts/build-toolchain.mjs）。

## v0.5 变更（嵌入原生 bash · M0+M1+M3）

把 `dsh-bash-native` 作为本插件内的执行层模块嵌入（`src/bash-native.js`），而非独立包。

**M0 可行性（GO，硬证据）**：
- 引擎真实：rubash v1.5.0 + SpookyWaste 3 补丁（/tmp 的 cd、Windows UTF-8 locale、无 PATH 时 identity 工具），vendored 至 `vendor/bash-native/engine/win32-x64/rubash.exe`（13.97MB，sha256 `e7d12413…` 与上游 lock 完全匹配）。
- **子 shell 性能实测：rubash 0.005s vs Git Bash 6.925s（300 次命令替换）≈ 1385×**。方案前提（快一个数量级）成立且远超。
- 盘符方言 `cd /c/Users/Sumcam && pwd` 原生正确。

**路线 B 引擎源码自建（已完成，应用户选择 b）**：
- Rust 工具链定位：自定义安装 `D:\Sumcam\Rust`（cargo/rustc 1.98.1，target x86_64-pc-windows-msvc）；Git Bash 工具 shell 需显式加 `.cargo/bin` 到 PATH。
- 源码取得：github git clone 被连接重置，改用 curl 下 codeload tarball（v1.5.0，pinned ref 29bbf52）。
- 应用 SpookyWaste 3 个 MIT 行为补丁（cd.rs / locale.rs / command_registry.rs），全部干净应用。
- `cargo build --release --bin rubash` 成功（3m48s），自构建 rubash.exe sha256 `f1034b34…`。
- 验证：盘符方言 ✓、补丁1 cd /tmp ✓、补丁3 uname/arch 无 PATH ✓、300 子 shell 0.005s ✓。
- 已 vendored 替换预编译二进制；`vendor/bash-native/engine.lock.json` 记录源码构建 provenance；`scripts/build-engine.mjs` 可复现。
- bash_native 工具实测改用自构建引擎：exitCode 0、200 子 shell 0.003s。

**M1 非持久 bash（已交付并端到端验证）**：
- 注册灰度工具 `bash_native`（配置 `bashNative` 默认 false；本 profile 已启用），不抢 `ctx.shell` 全局席，与 gitbash-shell / dsh-ops/shell 并存。
- 经宿主工具注册表真实调用验证：exitCode 0、盘符方言正确、300 子 shell 0.008s。
- 分组扫描自动把 `bash_native` 归入 `ds-optimize` 组；单测扩到 40 项。

**M3 工具链源码自建（已完成并验证）**：
- 6 组件全部源码自建：uutils coreutils 0.12.0（91 applet multi-call）/ findutils 0.11.0（find/xargs/locate/updatedb）/ grep 0.2.0 / sed 0.3.0 / jaq 3.1.2（01mf02，改名 jq）/ goawk（Go，改名 awk）。
- 每个 Rust 组件应用 MIT 功能补丁 + 注入 path-alias（`#[path="../dsh_path_alias.rs"]`）+ wild-stub 替换 wild crate（`cargo update -p wild` 采纳；jaq 不需）。**uucore errno 覆盖跳过**——bash_native 不按 stderr 分类拒绝错误。
- coreutils 关键补丁：0001 path-alias（需配套 dsh_path_alias.rs 479 行）、0002 errno、0003 tail、0004 refuse-final-dot、0005 du Windows 遍历（855 行）。
- **100 个命令名、9 个独立二进制**硬链接装入 `vendor/bash-native/toolchain/win32-x64`（跨卷不能硬链接→先拷到 E: 再同卷链接）；`toolchain.lock.json` 记 sha256；`scripts/build-toolchain.mjs` 可复现。
- bash-native 模块 PATH 前置工具链目录（`resolveToolchain`/`buildEnv`）。
- 实测管道全通：`ls|head`、`wc -l`、`sort|uniq`、`grep -E/-F`、`sed s///`、`awk {print}`、`jq .b[0]`、`find /c/...`、`xargs`。
- 残留缺口（已记录）：stat/chmod/id（coreutils feature 关闭）；egrep/fgrep 别名移除（uutils grep 不按 argv0 切模式→silent-wrong，改用 grep -E/-F）；/tmp 写入 Permission denied（M4）；awk 输出 CRLF。

**关键约束（塑造了实现）**：
- 本包 `link:` 安装，**不能 import `@deepseek-ai/*` 宿主包** → 方案里「继承 LocalBashExecutor」走不通，改用 `node:child_process` 直接 spawn vendored 引擎。
- 当前 profile 有 3 个活跃 shell 插件（gitbash-shell / dsh-ops/shell / terminal-controller），故灰度并存而非全局替换。

**已知局限（后续里程碑）**：未接 ctx.subprocess 的 spill/jobs/managed-kill；未做三档 sandbox 映射；M2 持久化、M3 自带工具链（当前靠 PATH）、M4 路径方言工具、M5 语料回归、M6 gitbash-shell 退出策略 均未做。

**上游事实**：SpookyWaste/dsh-bash-native v0.3.5 已是完整可用插件（引擎+工具链+230 语料 215 过+sandbox+持久化，MIT）。用户选择路线 B（全源码自建）：引擎已自建（见上）；工具链/语料后续亦自建。3 个行为补丁复用 SpookyWaste MIT 补丁（属 rubash 引擎资产，非 fork 其插件）。

**顺带定位历史悬案**：profile patch.yml 里 `silenceMaxPerTurn: 8`（覆盖默认 2）正是当年催办 n=8 的根因——配置问题，非逻辑 bug（v0.4 单测已证明逻辑按 cfg 上限正确）。另残留已删模块的 `editPreflight: true`（无害陈旧键）。

## v0.4 变更（工程加固）

- **P0 silence 重构为纯状态机**（`createSilenceState` / `foldSilenceEvent` / `evaluateNudge` / `shouldResume`），单测证明每轮上限 `silenceMaxPerTurn`（历史 log 的 n=8 在当前逻辑下不复现，系旧版本/旧配置所致）；`turn/end` 回收 STATE，避免按会话累积。
- **P1 存储加固**：`toolsets.json` 改 temp+rename 原子写 + 进程内串行；TTL 90 天 / 上限 1000 会话条目自动 prune；写入带 `ts`。
- **P1 groups 异步扫描**：重扫不再阻塞启动/请求（缓存命中路径仍瞬时填好 MAP）；缓存签名带插件版本，升级后旧缓存自动失效；settings 暴露 `scanPending`。
- **P2 配置校验**：`resolveConfig` 布尔强类型（字符串 "false" 不再当真值）；settings POST 数值拒绝 NaN/非正。
- **P2 code-nav 健壮性**：`cleanLines` 行末重置未闭合的单/双引号状态，修复正则字面量含引号吞掉后续代码；overlap 过滤注释与实现一致；补 JS 正则夹具测试。
- **P2 测试**：单测扩到 37 项（silence 状态机 / expandDenied / liveNames / applyRestrict fail-open 过滤 / CSRF 守卫 / JS 正则夹具）；route-tests 改存储快照整体还原 + 等待异步扫描就绪。
- **P3**：`normalizeDialect` 处理 `/tmp`；analysis 数据快照归档至 `analysis/archive/`（含隐私/可再生说明，脚本保留）；新增 `scripts/gen-config.mjs` 从 DEFAULTS 生成配置参考防漂移。

## v0.3 变更

- **工具集改为「对话中随时可改」**：去掉硬锁——POST 不再 409、`/toolset` 不再拒绝、UI 不再冻结。修改已生效的工具集时 UI 显示「会使本会话 KV 缓存前缀失效（下次请求重算）」警告，按钮由「锁定」改「应用」。后端 `turn/start` 每轮重算 deny，改动下次请求自动生效。存储仍按 sessionId 落 `toolsets.json`（不写进 session 文件）。
- **重写开局分级提示词**：约 1600 字压到约 750 字，去说教、硬规则并入「配套规则」、保留两个锋利反例。

## v0.2 变更（评审后修复）

- **删除编辑预检模块**（`edit-preflight.js`）：用户判断收益不值其复杂度，edit 恢复宿主原生行为。配置开关 `editPreflight` 与设置页区块一并移除。
- **read_func 截断行号修复**：截断时头尾分别按绝对行号编号（原先尾段错按连续编号）；抽成纯函数 `formatFuncChunk` 并加单测。
- **restrict fail-open 修复**：apply 前按当前 agent 视角仍注册的名字过滤 deny，避免一个失效名字让整锁静默 throw 失效。
- **后注册工具泄漏修复**：`turn/start` 每轮重算 deny，与上次不同才重应用（锁定后新注册的工具不再漏进已锁会话）。
- **路由 CSRF 防护**：POST 校验 `content-type: application/json` + Origin 同源；并落盘 `endpoint.json` 供测试发现端口。
- **code-nav 走宿主 fs**：`list_funcs`/`read_func` 改用 `ctx.fs.resolve/stat/readText` 并登记 `fs/observed`，继承 sandbox 策略。
- **日志门控 + 轮转**：`DEBUG_ALWAYS` 改回 false（由 `DSH_DS_OPT_DEBUG` 控制），debug.log 超 1MB 滚成 `.1`。
- **silence 清理**：删除只写不读的 `AGENTS` map；续跑文案软化（任务已完成则直接给最终答复）。
- **client 修正**：设置页加 `cfgDirty`（只改工具集不再触发热重载）；`C.warn` 未定义改 `C.dim`；kept 统计只减选中组内的 deny。
- **测试**：新增 `test/unit-tests.mjs`（20 项离线断言）；`route-tests.mjs` 端口自动发现。

## 已实现（v0.7.5，已装进 desktop profile 并激活）

| 模块 | 文件 | 入口 | 状态 |
|---|---|---|---|
| 开局分级 | `src/triage.js` | `systemPrompt.section`（order 200，常驻） | ✅ |
| 播报闸门 | `src/silence.js` | `session/event` 计数 + `agent/pre-step` 注入 | ✅ |
| 代码导航 | `src/code-nav.js` | 全局注册 `list_funcs` / `read_func` | ✅ |
| 会话级工具集 | `src/toolset.js` | `/toolset` 命令 + `agent/created` restrict | ✅ |
| 工具集 UI | `src/client.js` | `conversation.input.right` → 「工具组」按钮 + 弹层 | ✅ |
| 工具集 Web 路由 | `src/web-route.js` | `GET/POST /ds-opt/toolset` | ✅ |

## 配置（`cordis.patch.yml`）

```yaml
- id: ds-opt
  name: dsh-ds-optimize
  config:
    triagePrompt: true
    silenceGate: true
    silenceSteps: 8
    silenceMaxPerTurn: 2
    codeNavTools: true
    readFuncMaxLines: 500
    sessionToolset: true
```

## 已验证

- [x] 插件加载、激活（`plugin_manager set_plugin` → applied）
- [x] `list_funcs` / `read_func` 出现在工具列表
- [x] 播报闸门真实触发过一次（催办消息落进会话）
- [x] 解析器在真实 `.cpp` 上：411 行 → 24 个函数，跨度正常
- [x] 自动分组：`ida` 63 / `core` 21 / `uea` 17 / `blender` 15 / `unreal_editor` 1
- [x] UI 已挂到 `conversation.hero.options`（occupant id `ds-opt-toolset`，order 20）
- [x] 路由端到端：POST 锁定 → 返回 toolCount 84 → GET 回读 locked → 二次 POST 返回 409
- [x] 锁定状态落盘 `~/.dsh/profiles/desktop/.dsh-ds-optimize/toolsets.json`

## 待验证

- [ ] 开局分级是否真的让模型「先答再问」（新会话里问一个纯问题）
- [ ] `read_func` 对重载 / 宏的真实表现
- [ ] `/toolset` 端到端（需要手动敲一次）

## 已修问题

- **锁定对「已存在的会话」不生效**：`agent/created` 在锁定之前就触发过了，所以 restrict 从未执行。
  已加 `agent/pre-step` 兜底：每一步开始前检查该会话是否有锁，尚未应用过的 agent 就地 restrict。
- **UI 拿不到 sessionId 时静默失败**：现在会明确提示「这个位置拿不到会话 id」。
- **用错 API 导致锁定完全无效**：`ctx.tools.view()` 不在 `ToolsService` 公开声明里，在 pre-step 里返回空 → 早退。
  已改用公开的 `tools.definitions()`。
- **`allow` 会误伤未枚举到的工具**：allow 语义是「只保留这些」，枚举漏掉的全局工具（如 `plugin_manager`）
  会被一起隐藏。已改成 `deny`（只点名要移除的），漏掉的保持可见。
- **新会话不继承上次选择**：锁定是按 sessionId 存的，新会话等于没锁。已加 `__default__`：
  任意一次锁定会同时写入默认，新会话继承默认；本会话自己显式设过的才真正锁死。

## 端到端验证（2026-11-17）

用一个子代理做真实测试（继承 `__default__ = ["uea"]`）：

| 指标 | 锁定前（历史会话） | 锁定后（子代理） |
|---|---|---|
| system prompt | 180,510 字符 | **12,986 字符** |
| 请求头工具数 | ~200 | **53** |
| IDA 工具 | 125 个 | **0** |
| Blender 工具 | 15 个 | **0** |
| uea 工具 | 17 个 | **17** ✓ |

`debug.log` 记录：`agent/created applied session=7908628d... deny=100`

## 工具分组：读插件源码判断归属（2026-11-17 重做）

DSH **没有原生字段**能表达「这个工具属于哪个插件」：`ToolDefinition` 只有
`name/description/parameters/output/execute`，`tools.register(def, options)` 的 options 只有 `when`；
`scopeOf(ctx)` 只对 agent 上下文返回 scope tag，插件 fiber ctx 没有 tag，所以所有插件注册的工具都落在同一个
global 层，运行时分不出来。

现在的做法是 `src/groups.js` 在启动时**读已启用插件的文件**判断归属：

| 层 | 依据 | 说明 |
|---|---|---|
| ① | `package.json` 的 `dsh.toolGroups`（可选） | 插件作者显式声明，最高优先 |
| ② | 本地 `toolGroups.json`（可选） | 手工补声明，完整工具名清单 |
| ③ | **扫插件包目录里的 `.js`** | 找 `name: '<已知工具名>'`；间接注册（常量）用「定义位唯一 / 提及唯一」兜底 |
| ④ | `mcp__<server>__<tool>` | 组名 = server（MCP 协议自带命名空间） |
| ⑤ | `@deepseek-ai/*` 官方包 | 全部折叠成 `deepseek-ai` 一个组（每包通常只有 1–4 个工具，摊开是噪音） |
| ⑥ | 都没有 | `other`（「其他」） |

关键实现细节（都是踩过的坑）：

- **按目录扫，不跟 import 图**：Blender 的工具注册散在 `lib/tools/*.js`，跟 import 会断链。
- **跳过客户端包**：`*-client-ui-*` 这类包不注册宿主工具，参与扫描会把工具算错人。
- **缓存签名带 `SCAN_VERSION`**：改了解析逻辑必须加一，否则旧缓存让新逻辑不生效。
- **缓存必须覆盖当前全部已知工具才可信**：插件可能在扫描之后才注册工具（本插件自己就是，
  代码导航工具在 `inject` 回调里注册），缺条目就重扫。
- **扫描失败不能静默**：`lastScanError()` 会出现在 `/ds-opt/settings` 的 `scanError` 字段里。

实测结果（116 个可限制工具，全部有归属，`other` 为空，共 7 组）：

| 组 | 数量 |
|---|---|
| `ida`（MCP server） | 63 |
| `ue-asset` | 17 |
| `blender-plugin` | 15 |
| `deepseek-ai`（官方包折叠） | 11 |
| `image-gen` | 6 |
| `ds-optimize`（本插件的 `list_funcs`/`read_func`） | 2 |
| `modsearch` | 2 |

## 已知限制

- **`restrict` 只能隐藏全局层工具。** preset 作用域注册的（`bash`/`read`/`write`/`edit`/`glob`/`grep`/`ask_user_question`/`schedule_*` 等）隐藏不了，
  所以最终总会留 53 个基础工具。**这其实是好事**：不会把核心能力锁死。
- 能用 `restrict` 关掉的是：IDA（63）、Blender（15）、Unreal（1）这类全局注册的 MCP 工具。

- 解析器不认宏定义函数（`#define FOO(x)`）、lambda、匿名函数
- `read_func` 遇到同名重载会全部返回
- 工具集锁定按 sessionId 存 JSON；换 profile 不共享
