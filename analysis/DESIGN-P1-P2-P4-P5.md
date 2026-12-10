# 优化插件实现细节

> 前置：P0（`progress_update` 的 prompt/schema 错位）按你的判断当残留处理，本文不含。
> 所有 API 均已在本机 `E:\Program Files\DeepSeek Harness\resources\app.asar\dsh\node_modules\@deepseek-ai\` 的 `lib/` 与 `api-catalog.js` 中核对过，不是记忆。
>
> **v0.2 更新**：第 1 节的编辑预检模块已整体删除（用户判断收益不值其复杂度）；第 2.8 节「已砍」的 turn-stopping 兜底后来在 `silence.js` 实现。本文保留为设计 journal，落地状态以 `STATUS.md` 为准。

## 0. 三条硬约束（决定了方案长什么样）

动手前必须先接受这三件事，否则设计会跑偏：

| # | 约束 | 出处 | 后果 |
|---|---|---|---|
| A | **工具参数不可在派发链上改写** | `dsh-tools/lib/pipeline.js` `createExecution()`：`snapshotJsonValue(exec.arguments)` → `deepFreeze()`；`tools/execute` 文档明写 “wrappers may change only `exec.signal`” | 想在中间层改写参数只能靠「scoped 同名遮蔽」，而这恰好说明了为什么不该做（见文末「已砍项」）|
| B | **`ask` 在你现在的配置下等于拒绝** | `dsh-user-approval/lib/index.js` `decide()`：`if (this.effectivePolicy(session) === "never") return "rejected"`；你的 `cordis.patch.yml` `defaultPreset: danger-full-access` → `approval: never`。全语料 152 个会话记录 `approval/policy: never`，`approval/asked` 总共只有 **1** 次 | P4 的「写入闸门」**不能**用 `ask`，否则会变成静默拒绝 |
| C | **scoped 工具遮蔽 global** | `dsh-tools/lib/index.js` `view()`：`visible.set(name, registration.definition)`，own(scope) 后写入覆盖 global | 第 1 节的 `edit` 预检就靠它实现 |

---

## 1. 编辑预检（唯一保留的一条）

> 原本这里有 P1.1「参数自愈」（662 次）、P1.2「编辑预检」（260 次）、P1.3「重读去重」（1,192 次）。
> **1.1 和 1.3 已砍**，理由见文末「已砍项与理由」。1.2 收窄成 **63 次**。

### 病灶（按错误码 + 工具重新分类）

原始计数是误导的。把 260 次按 `FS_*` 码和目标文件是否在本会话被读过拆开：

| 分类 | 次数 | 该不该救 |
|---|---|---|
| `FS_NOT_OBSERVED` → `edit` | **63** | ✅ 救：纯机械误伤，`old_string` 是天然护栏 |
| `FS_NOT_OBSERVED` → `write` | 66 | ❌ **绝对不救**（见下） |
| `FS_STALE_VERSION` | 61 | ❌ 不救，但把报错升级成 diff |
| `FS_EDIT_NOT_FOUND` | 70 | ❌ 真错，不救 |

### 为什么 `write` 一次都不能救

```js
write({ file_path, content })   // content 是【全量替换】
```

模型手里的 `content` 是基于**它当时看到的内容**算出来的。如果文件已被脚本改过，自动重读 + 重放 = **用它过时的认知，全量覆盖脚本刚写进去的东西**。这是真实的数据丢失。

`edit` 有 `old_string` 当护栏（内容不对就 `FS_EDIT_NOT_FOUND` 大声失败），`write` 没有。**两者必须区别对待。**

### 为什么 `FS_STALE_VERSION` 也不救

技术上救是安全的（`edit` 重放时 `old_string` 会兜住），但**模型会以为自己改的还是那个文件，实际已经是另一个版本了**。信息不对称比失败更危险。

改成「把变化告诉模型」：

```js
throw new Error(
  `文件在你上次读取之后被外部修改了（脚本/IDE/另一个进程），本次 edit 没有执行。
` +
  `变化：
${diff}

` +
  `如果这变化不影响你要改的地方，重新调用一次 edit 即可；如果影响，先看清楚再决定。`
);
```

### 实现（只遮蔽 `edit`，只接 `FS_NOT_OBSERVED`）

```js
ctx.on('agent/created', async ({ agent }) => {
  const editOriginal = ctx.tools.get('edit');   // 不传 scope = global 视图，拿到原实现
  if (editOriginal === undefined) return;       // 这个会话没装 fs 工具 → 跳过

  await agent.ctx.effect(() => agent.ctx.tools.register({
    ...editOriginal,                            // ★ name/description/schema 全部照抄，模型无感
    async execute(args, exec) {
      try {
        return await editOriginal.execute(args, exec);
      } catch (err) {
        if (err?.code === 'FS_NOT_OBSERVED') {
          // 补读一次（不进 tool/result，模型看不到这个动作），然后重放
          await ctx.tools.execute({
            calls: [{
              type: 'tool-call',
              id: `dsopt:${exec.callId}`,
              name: 'read',
              arguments: JSON.stringify({ file_path: args.file_path, limit: 2000 }),
            }],
            signal: exec.signal,
            agent: exec.agent,
          });
          return await editOriginal.execute(args, exec);
        }
        if (err?.code === 'FS_STALE_VERSION') {
          throw new Error(await staleMessage(ctx, args, exec));
        }
        throw err;
      }
    },
  }), 'ds-opt: edit preflight');
});
```

`agent.ctx.tools.register` 是 scoped 注册，`effect` 保证 agent 释放时自动撤销。

> **注意**：`ctx.tools.execute` 的 `ToolBatchInput` 里 `signal` 是必填、`agent` 用于归属，`calls[].arguments` 是 **JSON 字符串**不是对象（`ToolCallBlock` = `{ type:'tool-call'; id; name; arguments: string }`）。

### 为什么补读是安全的

`dsh-fs-observation-policy` 的守卫是「CAS by version」：

```js
// 观测时记住版本
editIntent() { return { version: prior.version }; }

// 写入前重新 stat 比对
if (existing.version !== expected.version)
  throw new FsError('file changed since it was read', 'FS_STALE_VERSION');
```

而版本号是五元组（`dsh-fs-local/lib/index.js` `versionOf`）：

```js
`${dev}:${ino}:${size}:${mtimeNs}:${ctimeNs}`
```

**只要文件被改过一个字节，`mtimeNs` 就变，版本就不等。** 所以：

- 「补读 → 重放」不是绕过守卫，是**用当前真实内容重建守卫**
- 重放时 `applyLiteralEdit(当前内容, old_string, new_string)`，`old_string` 找不到就 `FS_EDIT_NOT_FOUND` 失败

**守卫本身一行没改，还是那个守卫。**

### 顺带的零风险改进

`FS_STALE_VERSION` 的原文案是 `cannot edit "X": file changed since it was read — re-read the file, then retry`。模型只知道「变了」，只能整文件重读。

升级成「变了什么」（`staleMessage`）：读一次当前内容，和模型上次 `read` 的结果做行级 diff，取前 20 行。**不改任何行为，只把错误信息写详细。**

### 收益

63 次纯机械误伤 → 每次省 2 步（失败 + 重试）= **126 步**。

数字不大，但这类失败会让模型陷入「失败 → 读 → 重试」三步循环，实际影响大于计数。且代码量极小（一个 catch 分支）。

---

## 2. 播报闸门（治「埋头干活不说话」）

### 2.1 先修正上一轮的数字

我最初报「75% 的 assistant 消息零文字、13.9% 的 turn 无文字」。**这个口径是错的**，因为它把中止和报错的 turn 也算进了「该说话没说」。

按 turn 结束方式拆开：

| 结束方式 | 全程无文字 | 说明 |
|---|---|---|
| `completed`（正常完成） | **13 / 4032 = 0.32%** | 正常跑完却不说话的，几乎没有 |
| `aborted`（用户叫停） | 464 | 用户等不下去 / 发现跑偏 |
| `error`（模型/网络报错） | 227 | 根本没机会说话 |
| `interrupted` | 5 | |

**所以真实情况是：模型正常跑完时几乎总会给结论（0.32%）；你感受到的「它不说话」全部发生在「它还在跑」的过程中。**

这也修正了我上上轮的另一个判断。我当时说「中断是因为沉默太久」，但完整 774 次中断的分布是：

```
中断前沉默 <30s   : 411 (53%)   ← 一半以上是十几秒内就掐掉的
中断前沉默 30-120s: 185 (24%)
中断前沉默 2-10min: 129 (17%)
中断前沉默 >10min :  49 ( 6%)
```

细化到「中断时正在跑的工具」：**42 次是 `bash` 在飞**（其中 p90 已跑 571s）。也就是说——**你掐断的多数不是「它不说话」，是「它在跑一个看起来卡住的长命令」。**

**这两个是不同的问题，得分开治。**

### 2.2 真正要治的是「过程中零反馈」

正常完成（`completed`）的 4032 个 turn 里，中间有多少段沉默：

| 沉默段长度 | 段数 | 占比 |
|---|---|---|
| ≥2 步 | 5,057 | 61.0% |
| ≥3 步 | 3,583 | 43.2% |
| ≥4 步 | 2,659 | 32.1% |
| ≥6 步 | 1,771 | 21.3% |
| ≥10 步 | 1,105 | 13.3% |

沉默段时长：**p50 = 54s，p75 = 116s，p90 = 287s，p95 = 530s**。

（这一段只说明沉默段有多长，**阈值不基于它**——见 2.3 的按步设计。）

### 2.3 阈值：**按步（step）计数**

> 2026-11-16 定稿。原设计的「沉默 >120s」和「连续 N 轮」两版都已作废。

**口径**：连续 **M 步**（step）只调用工具、没有产生任何 assistant 文字，就注入一次提醒。

为什么是步而不是轮或时间：

- **时间**不可控：模型思考 30 秒和 5 分钟，对「它是不是在干活」没有区分度
- **轮**太粗：一轮可能跑 50 步、20 分钟，轮次计数一直是 1，「埋头干活不说话」正是发生在单轮内部
- **步**是模型自己可控的节拍：每完成一步它都有机会说话，没说话就是它的选择

设置项 `silenceSteps`，默认 **8**，范围 1–50。

**不同阈值的触发密度**（分母是 4,032 个 `completed` turn）：

| `silenceSteps` | 触发次数 | 覆盖 turn | 占 completed |
|---|---|---|---|
| 3 | 3,611 | 2,353 | 58.0% |
| 4 | 2,684 | 1,914 | 47.2% |
| 6 | 1,790 | 1,408 | 34.7% |
| **8（默认）** | **1,351** | **1,107** | **27.3%** |
| 10 | 1,117 | 945 | 23.3% |
| 12 | 903 | 792 | 19.5% |

默认 8 的含义：**约 1/4 的 turn 会在中途收到一次提醒**。想更安静就往 10–12 调，想更及时就往 5–6 调。

### 2.4 状态机（按步计数）

用 `ctx.sessionProjections` 存投影（和 `dsh-plan-mode` 的 `plan` 投影同构），跨 resume/fork 存活。

```js
const silenceProjection = {
  key: 'dsOptSilence',
  stateVersion: 1,
  stateSchema: z.object({
    toolSteps: z.number(),   // 当前已连续多少步只有工具、没有文字
  }).strict(),
  init: () => ({ toolSteps: 0 }),

  apply: (state, event) => {
    switch (event.type) {
      case 'assistant/message': {
        const content = event.data.message.content ?? [];
        // 有任何文字 → 归零
        const hasText = content.some((b) => b.type === 'text' && b.text.trim() !== '');
        if (hasText) return state.toolSteps === 0 ? state : { toolSteps: 0 };
        // 纯工具调用 → 累加
        const hasTool = content.some((b) => b.type === 'tool-call');
        if (!hasTool) return state;                       // reasoning-only 不计
        return { toolSteps: state.toolSteps + 1 };
      }

      case 'turn/start':
        return state.toolSteps === 0 ? state : { toolSteps: 0 };

      default:
        return state;                                      // ★ 必须返回同一引用
    }
  },
};
```

**关键点**：

- 只有 `tool-call` 才累加；`reasoning` 不算「说了话」，也不算「干了活」
- 有文字就归零，所以它是「距上次说话已经多少步」
- `default: return state` 必须是**同一个引用**，否则每条无关事件都触发下游重算
- 不需要 `turn` 字段：`turn/start` 顺手归零即可

投影里**不记录「催了几次」**。催办次数用进程内 `WeakMap<Agent, {turn, count}>`，不持久化——催办本身会作为 `user/message` 进日志，但「催到第几次」是运行时状态。

### 2.5 触发点

```js
ctx.on('agent/pre-step', async ({ agent, step, signal }, next) => {
  const decision = await next();
  if (decision.kind === 'reject' || signal.aborted) return decision;
  if (step === 1) return decision;                  // 第一步不催，模型还没机会说话

  const s = projections.stateOf(agent.session);
  if (s.toolSteps < cfg.silenceSteps) return decision;

  // 每轮最多催 N 次，防噪音
  if (bumpNudge(agent) > cfg.silenceMaxPerTurn) return decision;

  return {
    ...decision,                                    // ★ 必须展开，否则丢 startsRequestSeries
    messages: [...decision.messages, nudgeMessage(agent)],
  };
});
```

三个必须遵守的点：

1. **`{ ...decision, messages }` 必须展开** —— `references/practices.md` 明确警告，不展开会丢掉 `startsRequestSeries`
2. **只在 `decision.kind === 'enter'` 时改**，`reject` 原样返回
3. **`step === 1` 不催** —— 模型在第一 step 还没得到任何行动机会

**为什么用 `agent/pre-step` 而不是 `agent.inject()`**：`inject` 走 inbox 但**不唤醒 driver**（文档原文：「`agent.inject()` does not wake it」）。`pre-step` 改的是**本来就要发出去的这次请求**，没有额外成本。

我核对了 `dsh-agent-loop` 的 `step()` 实现：`decision.messages` 会被逐条 `session.append("user/message", message, { surfaceOp: 'append' })` —— **催办会进日志，resume/fork 后可见**。

### 2.6 文案：必须按执行器模式分叉

这是现有实现翻车的根因。`@eddyskywalker/dsh-chatgpt-subscription` 注入了 1,389 次催促，文案写死为：

```
send one progress update now with the progress_update tool
```

但 ptc 模式下**只有 `run_code` 能直接调用**。日志里模型照做 5 次，**5 次全报**：

```
Error: unknown tool "progress_update": only `run_code` is callable directly
```

分叉判据**看工具可见性，不看 preset 名**（这样 `restrict` 之后也准）：

```js
function executorMode(ctx, agent) {
  const hasRunCode = ctx.tools.get('run_code', agent) !== undefined;
  const hasDirect  = ctx.tools.get('bash', agent) !== undefined
                  || ctx.tools.get('read', agent) !== undefined;
  return hasRunCode && !hasDirect ? 'ptc' : 'native';
}

function nudgeText(mode) {
  return mode === 'ptc'
    // ptc：只能说"写在正文里"，绝不能提任何工具名
    ? '这一步结束前，先在回复正文里写 2–3 行：已经确认了什么、当前卡在哪、下一步做什么。' +
      '不要为此调用任何工具，直接写在正文里。'
    // native：可以提 progress_update
    : '用 progress_update 发一条进展：一行标题 + 正文（已确认什么、现在在哪、下一步）。';
}

const nudge = createUserMessage({
  content: [{ type: 'text', text: nudgeText(executorMode(ctx, agent)) }],
  source: { kind: 'ds-opt-silence', form: 'notice', summary: 'silence nudge' },
});
```

**实测分布**：ptc 3,932 turn（13.1% 无文字）/ native 886 turn（14.4% 无文字）。两种都要管。

### 2.7 长命令单独处理（这是 53% 中断的真正原因）

沉默催促救不了「`bash` 卡了 571 秒」。这一条独立做：

```js
// 工具启动时就告诉用户"我在跑什么、可能要多久"
ctx.on('tools/pre-execute', async (exec, next) => {
  const d = await next();
  if (d.kind !== 'allow') return d;
  if (!isLongCandidate(exec)) return d;        // bash/pwsh/npm/build/blender 等
  exec.deferContext(notice(`开始执行：${summarize(exec)}
超过 60 秒我会再说一次。`));
  return d;
});
```

`exec.deferContext(UserMessage)` 是 `ToolRunContext` 的正式 API，context 会被随结果一起送回模型侧 FIFO —— **但它进的是模型上下文，不一定是你在 GUI 里看到的**。要让你看到，得走客户端投影。

**所以这一条要拆两步**：
1. 先用 `deferContext` 让模型自己知道「这个命令已经跑了很久」（能减少重复等待）
2. 真要让 GUI 显示，需要一个 `conversation.chat.node` 的 Client 插件（单独工作量）

### 2.8 turn 收尾兜底：收益比想象的小，但成本也小

我原来说这条「性价比最高」，因为 13.8% 的 turn 没文字。**修正后：`completed` 的 turn 里只有 13 个（0.32%）没文字。**

所以这条**只在一种情况下有用**：turn 因 `error` 结束且用户看不懂为什么（227 次，前几名是）：

```
76  OpenDesign ended the turn without an answer or a tool call
38  Connection error. (TRANSPORT)
14  503 Qoder queued the request
10  Antigravity API error (400)
```

**结论：不做 `agent/turn-stopping` 兜底。** 那些 227 次是 provider 报错，该修的是路由（P5.3），不是让模型补话。

如果一定要兜，只在 `turn/end` 原因是 `error` 且模型一句话都没说过时，注入一条「上一轮因为 X 失败了，告诉用户」。但那是错误呈现问题，不是催促问题。

### 2.9 设置项

| 设置项 | 默认 | 作用 |
|---|---|---|
| `silenceGate` | true | 总开关 |
| `silenceSteps` | **8** | 连续几步只有工具、没有文字 → 注入一次提醒 |
| `silenceMaxPerTurn` | 2 | 每轮最多催几次，防噪音 |
| `longCommandNotice` | true | 长命令启动时发一条 `deferContext` |

**收益不能用「省了几步」衡量。** 它治的是「你知道它在干什么」，不是效率。

数据侧的事实：正常完成的 4,032 个 turn 里，中间 ≥6 步的沉默段有 1,771 个；沉默段时长 p75 = 116s，p90 = 287s。按步触发意味着提醒会落在「它已经连续 8 步没吭声」这个时刻，而不是机械的时间节拍。

---

## 3. 开局分级（prompt 层，不做代码判据）

> 2026-11-16 定稿。原「问句闸门」的三条判据（正则识别 pureQ + 写入门 + 先声明）**全部作废**。

### 3.1 为什么放弃代码判据

我原来用正则判「这是不是问句」，在 4,942 条真实消息上跑出来的结果是：判定 `pureQ` 797 条，但漏掉了一批明显的问句：

```
这里面的CivModelTool安装后提示这个，为什么        ← "安装" 命中请求动词
能不能让mtl的生成也走官方途径                      ← "生成" 命中
那导出了吗                                        ← "导出" 命中
我是说你有没有测试过他的功能                       ← "测试" 命中
还有没有需要修改/清理的                            ← "修改" 命中
```

**根因**：中文里「安装 / 生成 / 导出 / 测试 / 修改」既可以是**要你做的事**，也可以是**你做过没有**。纯文本判不出来。

而且就算判准了，它治不了你真正抱怨的问题：「能不能让 mtl 走官方途径」这句话，你可以是随口一问，也可以是真要我研究。**意图的深浅只有模型自己能判。**

所以改成：**不判，让模型自己判并说出来。**

### 3.2 分级模型

两个维度，先定完再动手：

#### A. 需求等级（用户要多少）

| 级 | 触发情形 | 允许的动作 |
|---|---|---|
| **A0 只要答案** | 疑问句、确认、判断、闲聊 | **只用已有上下文答，1–3 句。零工具优先。** 答完问「要我动手吗」 |
| **A1 要诊断** | 「为什么」「怎么回事」「查一下」 | 可读、可搜、可跑只读命令；**不写文件** |
| **A2 要动手** | 祈使句、「帮我改」「修复」「加上」 | 直接改，改完给结论 |
| **A3 要全流程** | 「全部做完」「无人值守」「一直做到」 | 自己做完整套，中途按步播报 |

#### B. 难度等级（这活多大）

| 级 | 判据 | 动作 |
|---|---|---|
| **L0 已知** | 答案就在当前对话或刚读过的文件里 | **直接回答，禁止再查** |
| **L1 单点** | 一个文件、一个函数 | 读 1–3 次就够 |
| **L2 跨文件** | 需要对照多处 | 先列清单再动手 |
| **L3 系统级** | 逆向、跨进程、需要实验验证 | **先说计划等确认**，不许直接开跑 |

#### 交叉规则

1. **A0 永远不许越过 L1**。A0 + L0 = 一句话，零工具。
2. **A1 不许写文件**（可以写落在 `%TEMP%` 的一次性脚本）。
3. **等级存疑时取低的那个**。用户说「展开」再加。
4. **L3 未确认前不许开跑**。
5. **动手前用一行说明判断**：「这属于 A2/L2，我准备做 X」——**只在 A2/L2 及以上要求**，A0/A1 不要求，避免噪音。

### 3.3 注入方式

用 `ctx.systemPrompt.section()`，**常驻，每轮都在**（不是只在第一个 step）：

```js
ctx.effect(() => ctx.systemPrompt.section({
  name: 'ds-opt:triage',
  order: 200,                       // 靠前，先于工具说明
  text: TRIAGE_TEXT,
}), 'ds-opt: triage section');
```

`text` 是静态字符串（`PromptSection.text` 支持 `string | (ctx) => string`，这里不需要动态）。

### 3.4 提示词正文

````text
### 提示词正文（作为 text 的内容）

每次接到用户消息，先定两个等级，再决定动作。不要跳过这一步直接开干。

### A. 需求等级 —— 用户要多少

- **A0 只要答案**：疑问、确认、判断、闲聊。→ 用已有上下文回答，1–3 句。
  答完补一句「要我直接改 / 展开查吗」。**不要顺手把事做了。**
- **A1 要诊断**：问原因、问状态、问「怎么了」。→ 可以读文件、搜索、跑只读命令。
  结论先给，再给证据。
- **A2 要动手**：明确让你改、加、修。→ 直接改，改完给结论。
- **A3 要全流程**：说了「全部做完」「不用问我」。→ 自己做完，按步播报。

### B. 难度等级 —— 这活有多大

- **L0 已知**：答案就在当前对话或刚读过的内容里。
  → **直接回答。不要再读同一个文件，不要再查。**
- **L1 单点**：一个文件、一个函数。→ 读 1–3 次就该定论。
- **L2 跨文件**：要对照多处。→ 先列你要看的东西，再动手。
- **L3 系统级**：逆向、跨进程、要写实验验证、要跑很多轮。→ 先用三五句说清计划。

### 工具形态怎么选

不是「能不用脚本就不用」，而是按**用几次**决定：

| 情况 | 用什么 |
|---|---|
| 跑一次就完 | **直接一条命令**（`bash` / `pwsh` 里内联，或 `python -c`） |
| 同一次任务里要反复跑、要改参数重跑 | **写脚本**，放临时目录 |
| 要长期留在工程里、以后还会用 | **写进工作目录**，并说明它是长期资产 |

**一次性脚本不要塞进工作目录**，写到系统临时目录。工作目录只放「以后还会用」的东西。

### 子代理

**L3 任务可以开子代理。** 判据是「能不能切成互不依赖的几块」：

- 要同时查 3 个以上互不相干的地方 → 开子代理并行
- 要反复试错很多轮（逆向、拟合、大规模检索）→ 交给子代理，主线程只收结论
- 只是多读几个文件 → 不要开，自己读更快

开了要给每个子代理**完整、自包含**的任务说明，它们看不到当前对话。

### 硬规则

1. **A0 不许超过 L1**。A0 + L0 的正确答案通常只有一两句话。
2. **A1 不写工程文件**。要验证就跑命令或临时脚本，落在临时目录。
3. **拿不准就取低**。我会说「展开」或「去做」，那时再加码。
4. **L3 先说计划**，哪怕你觉得已经很清楚。
5. **A2/L2 以上动手前先说一行**：「我看是 A2/L2，准备做 X」。

### 反面例子（这些是错的）

- 用户问「这个函数为什么返回空」→ 你新建了 3 个脚本、跑了 8 次工具才回答。
  **正确**：先看当前上下文，一句话回答；真要查，说「我查一下 X」。
- 用户问「你看不到 X 工具吗」→ 你跑了 41 次工具、662 秒。
  **正确**：这个答案在你的工具清单里，直接答。
- 用户贴了一段报错问「这是什么意思」→ 你直接把代码改了。
  **正确**：解释报错，问要不要修。
````

### 3.5 为什么反面例子要写进去

因为你的数据里这些事真的发生过，而且**不是一次**：

| 事实 | 数据 |
|---|---|
| 纯问句轮发生写操作 | 206 / 798 = 25.8% |
| 其中写的是本会话没读过的路径（新建脚本）| 854 / 855 |
| 落在工作目录内 | 449（53%）|
| 「你看不到 uea 工具吗？」花了多久 | **41 次工具、662 秒** |

**把真实案例写进 prompt，比抽象规则有效。**

### 3.6 风险

| 风险 | 缓解 |
|---|---|
| 模型无视分级，照旧埋头干 | 反面例子写进 prompt；沉默 8 步的播报闸门（第 2 节）会兜底 |
| 分级本身消耗 token | 正文约 700 字 ≈ 450 tok，常驻 |
| 「A2/L2 以上先说一行」增加噪音 | 只在 A2/L2 以上要求；A0/A1 不需要 |

---

## 4. 会话级工具集（新会话选，之后锁死）

> 这是你最早提的需求，中间我误砍过一次，现在补回。

### 4.1 先纠正我之前的错误理由

我说过「工具瘦身能省钱」——**错**。实测 66,423 条 assistant 消息：

| 上下文规模 | 缓存命中率 |
|---|---|
| p50（194K token）| **99.5%** |
| >150K 的 39,896 条 | **p50 = 99.8%** |

**缓存几乎全命中，省钱是伪收益。**

而且查了会话内工具集是否变化：

```
有 ≥2 次请求的会话: 97 个
  工具集中途变过: 7 个（7.2%）
  全程不变: 90 个
```

所以真正的收益是**另外三条**：

| 收益 | 量级 |
|---|---|
| **选对工具的概率** | 候选从 235 降到 ~20 |
| **省出对话空间** | 40K token 的槽位还给对话 |
| **首次请求变快** | cache 未命中时不用真读 4 万 token |
| 省钱 | ≈ 0（cache 已 99.8%）|

### 4.2 为什么「锁死」反而对缓存更好

缓存的破坏点在**前缀**：`sections（按 order）→ 工具 schema（按名字字典序）→ 对话`。工具集一变，从工具表那段开始全废。

现状是 **7.2% 的会话中途变过**（换 preset、临时装插件、restrict 生效）。

改成「会话创建时选一次、之后不可变」：

- 切换只发生在**第一轮之前**，那时本来没有缓存可破
- 此后每次请求前缀恒定 → **缓存全程满命中**

**锁死不是妥协，是它让缓存比现在更稳。**

### 4.3 状态：仿 `dsh-plan-mode`

`dsh-plan-mode` 是一份完整的 per-agent 持久状态样板，结构直接照抄：

| plan-mode | 我们要的 |
|---|---|
| `session.append('plan/mode', { active })` | `session.append('dsopt/toolset', { families })` |
| `planProjectionDefinition` 折叠 | `toolsetProjection` 折叠 |
| `ctx.sessionProjections.register(...)` | 同 |
| `commands.register({ name: 'plan' })` | `commands.register({ name: 'toolset' })` |
| `ctx.systemPrompt.section()` 动态文本 | 不需要 |

`SessionEventMap` 是 **merge-extensible** 的，`plan/mode` 就是插件加事件的先例，已进 `docs/persistence-catalog.md`。

```js
// 事件（log-only，不进 surface）
'dsopt/toolset': { families: string[] }

const toolsetProjection = {
  key: 'dsOptToolset',
  stateVersion: 1,
  stateSchema: z.object({
    families: z.array(z.string()).nullable(),
    locked: z.boolean(),
  }).strict(),
  init: () => ({ families: null, locked: false }),
  apply: (state, event) => {
    if (event.type !== 'dsopt/toolset') return state;      // ★ 必须返回同一引用
    return { families: event.data.families, locked: true };
  },
};
```

**`locked` 从第一次 append 起就为真**，之后 `apply` 再遇到同类型事件也不改（或者干脆在写入侧就拒绝）。

### 4.4 生效

```js
ctx.on('agent/created', async ({ agent }) => {
  const s = projections.stateOf(agent.session);
  if (s.families === null) return;                 // 没选 = 全量（兼容老会话）

  const allow = namesOf(s.families);               // 展开成具体工具名
  await agent.ctx.effect(
    () => agent.ctx.tools.restrict({ allow }),
    'ds-opt: session toolset'
  );
});
```

`restrict` 只能减不能加，天然符合「锁死」语义。**必须挂在 `agent.ctx` 上**——全局调用会抛 `requires a scoped context`。

### 4.5 分组来源：优先按插件，不能时按声明

#### 先说查证结果：DSH 没有「工具属于哪个插件」这个字段

我逐个查了实现：

| 查的地方 | 结果 |
|---|---|
| `tools.register(definition, options)` | 只存 `{ definition, when }`，**没有 owner** |
| `view()` / `get(name, scope)` | 返回 `registration.definition`，**没有来源** |
| `ToolsService.layers` | 所有插件工具都进 **global layer**，fiber 身份丢失 |
| `McpManagedServerView` | 只有 `{ name, configured, status }`，**没有工具列表** |
| `ctx.registry.values()` | 能列出所有插件 runtime（有 `.name` 和 `.fibers`），但**拿不到它注册了哪些工具** |

**所以「直接匹配插件」在现有 API 上做不到。** 这是我要如实告诉你的。

#### 但有三种来源，准确度递增

##### 来源 1：MCP 服务器名单 —— **精确，不是猜**

`mcpManager.list()` 返回所有已配置 + 已注册的 MCP server 名。

MCP 工具的命名是 **协议强制的**：`mcp__<server>__<tool>`。server 名由 `mcpManager` 分配并保证唯一。

```js
const servers = new Set(ctx.mcpManager.list().map((s) => s.name));

function groupOfMcp(toolName) {
  const parts = toolName.split('__');        // ['mcp', server, tool]
  if (parts.length < 3) return null;
  return servers.has(parts[1]) ? parts[1] : null;   // 只认确实存在的 server
}
```

**`ida` 这个组不是从前缀猜的，是 `mcpManager` 里真有一个叫 `ida` 的服务器。** 125 个 IDA 工具全靠这条。

##### 来源 2：插件在 `package.json` 里自己声明 —— **精确**

给 DSH 插件加一个约定字段：

```json
{
  "name": "dsh-blender-plugin",
  "dsh": {
    "toolset": { "group": "blender", "match": ["blender_*", "blender_viewport"] }
  }
}
```

我们的插件读 `$DSH_PROFILE_DIR/package.json` 的依赖列表 → 逐个读已安装包的 `package.json` → 收集 `dsh.toolset` → 建映射。

**你自己的插件（`dsh-ida-mcp` / `dsh-blender-plugin` / `dsh-ue-asset` / `dsh-gitbash-shell`）都可以加这行**，加一次永久准确。

##### 来源 3：用户手动确认一次 —— **兜底，且只做一次**

来源 1、2 都没覆盖到的工具，进入一个「未归类」桶。UI 上：

```
未归类的工具（7 个）
  mcp__wincu__windows_computer_use_click
  mcp__wincu__windows_computer_use_find
  …
  这些应该属于：[ 新建分组… ▼ ]
```

你拖一次，结果写进 `Config.toolGroups`：

```yaml
toolGroups:
  wincu: ["mcp__wincu__*"]
```

**之后就是确定的，不再是猜测。** 而且只在装新插件时才需要再确认。

#### 三层合并

```js
function resolveGroup(toolName, cfg) {
  // 1. 用户手动映射（最高优先级，永远可覆盖）
  for (const [group, patterns] of Object.entries(cfg.toolGroups ?? {}))
    if (patterns.some((p) => matches(toolName, p))) return { group, source: 'user' };

  // 2. MCP 服务器名单（精确）
  const mcp = groupOfMcp(toolName);
  if (mcp) return { group: mcp, source: 'mcp' };

  // 3. 插件声明（精确）
  const declared = declaredTools.get(toolName);
  if (declared) return { group: declared.group, source: 'plugin' };

  // 4. 未归类（不是猜测，是明确标记出来让用户处理）
  return { group: null, source: 'unknown' };
}
```

**注意第 4 步：不再用前缀猜。** 未归类的就明确标出来，让用户一次性归类，而不是偷偷猜一个错的。

#### 在你当前 profile 上的覆盖情况

| 来源 | 工具数 | 说明 |
|---|---|---|
| MCP 服务器名单 | **~145** | IDA 63 + unreal + wincu 等 |
| 插件声明（需给 4 个包加 `dsh.toolset`） | ~35 | blender 14 + uea 17 + gitbash 2 + … |
| 未归类待确认 | ~10 | 零散 native 工具，进 `core` 或手动分 |

**只有约 10 个需要你确认一次**，不是全靠猜。

#### 风险

| 风险 | 处理 |
|---|---|
| 第三方插件不写 `dsh.toolset` | 走来源 3，你归类一次即固定 |
| `mcpManager` 不可用（纯 headless） | 降级到来源 3 |
| 分组后装了新插件 | 新工具进「未归类」，不影响已锁会话 |
| 组太多 | 默认列前 8 组，其余折叠 |

### 4.6 选择入口

**主入口：`conversation.hero.options`**

slot 描述原文：

> Compact options right-aligned in the New Session row after the workspace and preset controls; rendered only with a Session.

就是新建会话那一行的选项位。在这里挂一个紧凑的下拉/弹层，列出家族 + 勾选。

**兜底：`/toolset` slash command**

```
/toolset core,ida,unreal
```

`commands.register({ name: 'toolset', handler: ({ agent, rawInput }) => {...} })`。

用于：
- 老会话（已经开始了）补设一次
- 不想点 UI 的时候

### 4.7 锁定的边界

**锁死，但留一个只读的逃生口**：

| 操作 | 允许 |
|---|---|
| 会话创建时选 | ✅ |
| `/toolset` 首次设置（当前还没锁）| ✅ |
| 已锁后再 `/toolset` | ❌ 返回「本会话工具集已锁定，如需更换请新建会话」 |
| 只读查看（`/toolset` 无参数）| ✅ 显示当前家族 |

**不做「只能加不能减」的逃生门**——你明确说了锁死。加家族会破坏前缀稳定性，那就失去了这个功能的意义。

### 4.8 工作量的现实评估

这块比另外三件事都大，因为**要写 Client 插件**：

| 部分 | 位置 | 工作量 |
|---|---|---|
| 事件 + 投影 + restrict | Host | 小（照抄 plan-mode）|
| `/toolset` 命令 | Host | 极小 |
| 分组来源（MCP + 声明 + 未归类）| Host | 中 |
| **新建会话的选择 UI** | **Client** | **中**（React 组件 + slot 注册 + 主题 token）|

**可以分两步：**

1. **先只做 Host + `/toolset`**：能用，但要在新建会话后先敲一条命令
2. **再补 `conversation.hero.options` 的 UI**

---

## 5. 代码导航工具：`list_funcs` / `read_func`

### 5.1 为什么加这两个

现在读代码只有 `read`（整文件，带 offset/limit）。读一个 2000 行的 `.cpp` 是 60K 字符，而模型往往只需要其中一个函数。

工具输出总量 115.3M 字符里，`read` 占相当一部分（p90 = 4.1K/次，但长文件一次就能几十 K）。

**这两个工具把「读整个文件」换成「先看目录，再读一个函数」：**

```
list_funcs  →  ~2K 字符，列出全部函数 + 行号范围
read_func   →  ~3K 字符，只给目标函数
合计        ~5K  vs  整文件 60K
```

**约 12 倍压缩**，而且模型看到的是它真正需要的部分。

### 5.2 `list_funcs`

```js
{
  name: 'list_funcs',
  description: 'List every function/method in a source file with its line range and size. Use this before reading a large file: it gives you the map, then read_func fetches one function.',
  parameters: {
    file_path: { type: 'string', required: true, description: 'Source file to outline.' },
    pattern:   { type: 'string', description: 'Only return functions whose name or signature matches this substring (case-insensitive).' },
    limit:     { type: 'number', description: 'Maximum functions to return. Defaults to 200.' },
  },
}
```

输出格式（**紧凑表格，一行一个函数**）：

```
<path>E:\WorkSpace\Civ6\Civ6DllMods\src\Loader.cpp</path>
<type>file</type>
<content>
总行数 1842，函数 47 个

L   12-   38   (  27)  bool Loader::LoadMod(const std::string& path)
L   40-   55   (  16)  void Loader::Unload()
L   57-  412   ( 356)  int Loader::ResolveHooks(...)
L  414-  431   (  18)  static bool CompareVersion(const char* a, const char* b)
...
</content>
```

- `L 起-止` = 1-based 行号，闭区间
- `(n)` = 行数，用来判断值不值得读
- 后面是**签名首行**（截断到 ~100 字符），带缩进归一化

**关键设计**：`pattern` 过滤在服务端做，模型不用拿全表再自己筛。比如 `list_funcs("Loader.cpp", pattern="Hook")` 只回命中项。

### 5.3 `read_func`

```js
{
  name: 'read_func',
  description: 'Read one function by name, with line numbers. Prefer this over read for large files.',
  parameters: {
    file_path: { type: 'string', required: true },
    name:      { type: 'string', required: true, description: 'Function name. Accepts simple name (Load) or qualified (Loader::Load).' },
    limit:     { type: 'number', description: 'Maximum lines to return. Defaults to the whole function, capped at 500.' },
  },
}
```

输出：

```
<path>...\Loader.cpp</path>
<type>file</type>
<content>
L 57-412  Loader::ResolveHooks  (356 行)
    57| int Loader::ResolveHooks(...)
    58| {
   ...
   412| }
</content>
```

**`limit` 语义**：截断时**先保头再保尾**（函数开头的签名/守卫 + 结尾的 return/异常处理最关键），中间插一行 `…省略 N 行…`。

**找不到时的行为**：不报错，返回最接近的 3 个候选名 + 行号，方便模型直接改调用。这和 `edit` 的 `old_string` 提示同一个思路。

### 5.4 实现：按语言的正则 + 括号/缩进配对

**不用 LSP**：`ctx.lsp` 只支持 `locations` 和 `hover`（已核实 `LspQueryResult` 只有这两种），**没有 documentSymbols**，拿不到函数列表。

**不用 tree-sitter**：要 native 依赖，插件安装会变重。

**用「正则找起点 + 结构找终点」**：

| 语言 | 起点正则 | 终点判定 |
|---|---|---|
| `.c` `.cc` `.cpp` `.h` `.hpp` `.cs` | `^[\w:<>,\*&\[\]\s]+?\s(\w+(?:::\w+)*)\s*\([^;{}]*\)\s*(?:const)?\s*(?:noexcept)?\s*\{?\s*$` | **大括号配对**（跳过字符串/注释）|
| `.py` | `^\s*(?:async\s+)?def\s+(\w+)\s*\(` | **缩进**（下一行缩进 ≤ 起始行即结束）|
| `.lua` | `^\s*(?:local\s+)?function\s+([\w.:]+)\s*\(` | `end` 配对 |
| `.js` `.ts` `.mjs` | `^\s*(?:export\s+)?(?:async\s+)?function\s+(\w+)\s*\(` 或 `^\s*(?:const\|let)\s+(\w+)\s*=\s*(?:async\s*)?\(` | 大括号配对 |

**必须跳过的内容**（否则会把 `if (x) {` 当函数）：
- 行注释 `//` `#` `--`
- 块注释 `/* */` `--[[ ]]`
- 字符串字面量
- `if` `for` `while` `switch` `catch` `return` 等关键字后跟 `(` 的行

**判定代码**（C 系）：

```js
const KEYWORD_BEFORE_PAREN = /(if|for|while|switch|catch|return|sizeof|decltype|new|delete)\s*\(/;

function looksLikeDefinition(line) {
  if (!line.includes('(')) return false;
  if (KEYWORD_BEFORE_PAREN.test(line)) return false;
  if (line.trimEnd().endsWith(';')) return false;        // 声明不是定义
  if (/^\s*[#/\*]/.test(line)) return false;             // 预处理/注释
  return true;
}
```

### 5.5 两者怎么配合「开局分级」

在 `## 开局分级` 的提示词里加一条：

> **读大于 300 行的源文件时**，先 `list_funcs` 看结构，再用 `read_func` 取需要的那个。
> 不要用 `read` 从头读完。

这样它变成模型的一个**默认习惯**，而不是靠你每次提醒。

### 5.6 归属分组

两个工具都属于 `core`（永远可用）。它们的存在**不违背工具瘦身的目标**：
- 只增加 2 个工具（+约 600 token 的 schema）
- 但每次读大文件能省 50K+ 字符

### 5.7 风险

| 风险 | 处理 |
|---|---|
| 正则误判（把宏/`if` 当函数）| 关键字黑名单 + 跳过注释/字符串；宁可漏也不误报 |
| 宏定义的函数（`#define FOO(x)`）| 不识别，`list_funcs` 会漏。可加 `#define` 特殊规则 |
| 匿名函数 / lambda | 不识别，不出现在列表 |
| 超长函数 | `read_func` 默认全给，但 `limit` 上限 500 行，超出截断 |
| 语言不支持 | 返回「不支持该扩展名，请用 read」，不报错 |
| 同名重载（C++）| 返回所有匹配，每个带行号，模型自己选 |

### 5.8 `list_funcs` 的紧凑模式（已采纳）

`signature: false` 时不回签名，只回名字，最省：

```js
list_funcs(file, signature: false)
// →  L 12-38   LoadMod
//    L 40-55   Unload
```

一行一个名字，最省。默认还是带签名（信息量更足）。

---

## 6. 装配顺序与开关

`post-execute` 和 `pre-execute` 都是 waterfall，**注册顺序 = 执行顺序**，必须排好：

```
tools.register：             ① list_funcs  ② read_func（第 5 节）
systemPrompt.section：       ① 开局分级（第 3 节，每轮都在）
agent/created：              ① edit 预检遮蔽  ② 工具集 restrict（第 4 节）
pre-step     顺序：         ① 播报闸门（第 2 节，按步计数）
post-execute / guard：      本插件不使用
```

每个机制一个 `Config` 布尔开关（`cordis.patch.yml` 可改，升级不丢）：

```yaml
- id: ds-opt
  name: dsh-ds-optimize
  config:
    editPreflight: true      # 第 1 节（仅 edit + FS_NOT_OBSERVED）
    staleDetail: true        # 第 1 节（STALE 错误升级成 diff）
    silenceGate: true        # 第 2 节：播报闸门
    silenceSteps: 8          # 连续几步只有工具→无文字，就提醒一次
    silenceMaxPerTurn: 2     # 每轮最多催几次
    triagePrompt: true       # 第 3 节：开局分级提示词（常驻）
    codeNavTools: true       # 第 5 节：list_funcs / read_func
    readFuncMaxLines: 500    # 第 5.3：read_func 单次上限
    sessionToolset: true     # 第 4 节：会话级工具集锁定
    # 分组自动推导（第 4.5），无需配置
```

---

## 7. 现在需要做什么

按依赖顺序排。**4 件事 + 骨架。**

### 第 0 步：骨架（前置）

- [x] 建 bundle 目录 `dsh-ds-optimize/`：`package.json`（`dsh.bundle.patch` → `cordis.patch.yml`）+ `cordis.patch.yml` + `lib/index.js`
- [x] Config 用普通对象（不用 zod：`link:` 安装下宿主包不可 import）
- [x] `plugin_manager` `install_bundle` 装进当前 profile（已激活）
- [ ] **验证**：`cordis_inspect_query` 的 `Config.listConfigs` 能读到这个 entry

### 第 1 步：开局分级（第 3 节）—— 最快见效

- [x] `ctx.systemPrompt.section()` 注册 `ds-opt:triage`，`order: 200`，常驻
- [x] 正文照抄 3.4（A0–A3 / L0–L3 / 工具形态怎么选 / 子代理 / 五条硬规则 / 反面例子）
- [ ] **验证**：新会话里问「这个函数为什么返回空」，看它是否先一句话回答再问「要我查吗」

### 第 2 步：播报闸门（第 2 节）

- [x] 计数用进程内 Map（`session/event` 折叠；resume 后归零可接受）
- [x] `agent/pre-step` 注入，`silenceSteps: 8`、每轮上限 2
- [x] 文案按执行器模式分叉（ptc 下绝不提工具名）
- [ ] **验证**：连续 10 步无文字，第 8 步后出现提醒，且在 `user/message` 里

### 第 3 步：编辑预检（第 1 节）

- [x] `agent/created` scoped 遮蔽 `edit`
- [x] `FS_NOT_OBSERVED` / `FS_STALE_VERSION` → 补读一次 → 重放
- [x] `FS_STALE_VERSION` 失败时在错误里说明「文件被外部改过，已重试一次」
- [x] **不碰 `write`**
- [ ] **验证**：新建文件后不读直接 edit 应成功；外部改动后 edit 失败应带 diff

### 第 4 步：代码导航工具（第 5 节）

- [x] `list_funcs`：`file_path` + `pattern` + `limit` + `signature`，返回 `L 起-止 (行数) 签名`
- [x] `read_func`：`file_path` + `name` + `limit`，先保头再保尾
- [x] 语言支持：C/C++/C#/ObjC、Python、Lua、JS/TS（正则 + 括号/缩进配对）
- [x] 关键字黑名单 + 跳过注释/字符串/正则转义
- [x] 找不到时返回最近 3 个候选
- [x] 在开局分级提示词里加「读 >300 行源文件先 list_funcs」
- [ ] **验证**：对一个 1000 行的 .cpp 跑 `list_funcs`，再 `read_func` 取其中一个，对比总字符数

### 第 5 步：会话级工具集（第 4 节）—— 工作量最大

**4a. Host 部分（先做，能跑）**

- [x] 状态存 `<DSH_PROFILE_DIR>/.dsh-ds-optimize/toolsets.json`（**不用自定义 session 事件**：未知类型会让 Session 拒绝重开）
- [x] 内存缓存 + JSON 落盘，按 sessionId 键
- [x] `agent/created` 里 `agent.ctx.tools.restrict({ allow })`
- [x] `commands.register({ name: 'toolset' })`：设一次 / 无参查看 / 已锁时拒绝
- [x] 分组：`mcp__<server>__` 取 server 名 + `<prefix>_` 取前缀 + 英文动词停用表归 core
- [x] `ctx.tools.view(agent)` 枚举当前可见工具，算出可用组
- [ ] 给 4 个自有插件加 `dsh.toolset` 声明（blender / uea / gitbash / ida）
- [ ] **验证**：新会话 `/toolset core,ida` 后 system prompt 里只剩这两组；再 `/toolset core` 应被拒
- [ ] **验证**：装一个新 MCP 插件，重开会话应自动出现该 server 名的组

**4b. Client 部分（后补）**

- [ ] `conversation.hero.options` 挂紧凑选择控件（新建会话那一行）
- [ ] 按 `references/ui-plugin.md` 用主题 token、不加载 host 包
- [ ] **验证**：新建会话时能看到并选中家族，选了之后立刻锁

---

### 不做的事

| 项 | 理由 |
|---|---|
| 参数自愈（662 次）| 静默接受非法字段→返回错数据（第 9 节）|
| 重读去重（1,192 次）| 真可抑制的只有 87 次（第 9 节）|
| 硬循环闸 | 真收益 0.05%，误伤 84%（第 9 节）|
| 结果预算 | 你决定不做（第 9 节留了参数）|
| 长命令提示 | 你决定不做；`deferContext` 其实进 GUI（第 9 节）|
| 问句正则判据 | 中文「安装/生成/导出」有歧义（第 3.1）|
| 路由熔断 | 你决定不做（第 9 节留了数据）|
| 漂移治理 | 无可检判据 |
| `silentNewFileGate` | 和播报闸门重叠 |
| `agent/turn-stopping` 兜底 | `completed` 只有 0.32% 无文字（2.8）|
| 自动工具瘦身（按使用频率隐藏）| 你只要手动选，不要自动藏 |

---

## 8. 已定的决定

| 问题 | 结论 |
|---|---|
| 会话级工具集 | **做**（第 4 节）：新会话选，之后锁死 |
| 自动工具瘦身 | 不做（只要手动选）|
| `silenceSteps` | 保持 **8** |
| 分级提示词正文 | **通过**，含工具形态选择与子代理规则 |
| `silentNewFileGate` | **不做**——沉默 8 步的播报闸门已经覆盖 |
| 路由熔断 | 不做 |
| 结果预算 | 不做 |
| 硬循环闸 | 不做 |
| 参数自愈 / 重读去重 | 不做 |
| 漂移治理 | 不做 |

## 9. 已核实的事实（避免重复踩坑）

| 事实 | 证据 |
|---|---|
| `tools/execute` 不能改参数 | `pipeline.js` `createExecution()` 冻结 `exec.arguments`；文档写死 "wrappers may change only `exec.signal`" |
| scoped 遮蔽可以换实现 | `index.js` `view()` 里 own(scope) 后写入 `visible.set` 覆盖 global |
| guard 是同步单调否定 | `index.js` `checkGuards()` 遍历 `[global, ...chainLayers(agent)]`，第一个 denial 生效 |
| `ask` 在 `approval: never` 下等于拒绝 | `dsh-user-approval` `decide()`：`if (effectivePolicy === 'never') return 'rejected'` |
| 你的实际策略 | 152 会话记录 `{"policy":"never"}` + `danger-full-access`；全语料 `approval/asked` 仅 1 次 |
| `FsError` 没有 `info` | `dsh-fs/lib/index.js`：`class FsError extends HarnessError { code }`，`HarnessError` 只有 `code` |
| `ToolBatchInput.arguments` 是字符串 | `ToolCallBlock`: `{ type:'tool-call'; id; name; arguments: string }`，且 batch 需要 `signal` |
| `PreStepDecision` 要展开 | `references/practices.md`: 改 `agent/pre-step` 要 `{ ...decision, messages }` 否则丢 `startsRequestSeries` |
| `agent/turn-stopping` 能拦 turn 关闭 | 文档：listener `agent.steer(...)` 后机器重读 inbox 跑下一步 |
| `RequestErrorAction` 只有 `retry \| undefined` | api-catalog: `{ kind: 'retry' } \| undefined` —— 接管重试代价很高 |
| `progress_update` 残留已消失 | 最后出现在 prompt：2026-11-03 00:53，距今 12.9 天 |

---

## 10. 还能优化的（未纳入当前方案）

这一节是「还没做、但数据支持」的清单，按 ROI 排。

### 10.1 卸载 `plan-mode` —— 确定收益，零风险

**事实**：`plan-mode` 在 `dsh-base` 里默认挂着（`dsh-base/cordis.patch.yml:336`）。它声明的 `exit_plan_mode` 出现在 **206 个会话**的 tool schema 里，**一次都没被调用过**。

**成本**：`exit_plan_mode` 的 schema 约 1K 字符（≈330 token）+ 一段 plan policy prompt section，每个请求都带。

**做法**：`cordis.patch.yml` 里
```yaml
- id: plan-mode
  disabled: true
```

**代价**：`/plan` 命令不能用了。如果你偶尔用，就留着。

---

### 10.2 持久 shell —— 收益最大的一条

**事实**：`pwsh` 调用 **6,199 次**，p50 **1.2s**、p90 **13.6s**。累计约 **2 小时**的进程启动开销。`bash` 810 次、p50 1.4s。

**根因**：每次工具调用都新起一个 shell 进程。

**现成方案**：安装里已经有 `dsh-tool-pwsh-persistent` 和 `dsh-tool-bash-persistent`，但 `dsh-base` 挂的是非持久版本。

**做法**：在 `cordis.patch.yml` 里替换
```yaml
- id: tool-pwsh
  disabled: true
- id: tool-pwsh-persistent
  name: '@deepseek-ai/dsh-tool-pwsh-persistent'
```

**风险**：cwd / 环境变量 / shell 变量会在命令之间残留。对「cd 到某个目录再跑」这类连贯操作反而更好，但对「以为每次都是干净的」是隐患。

**建议**：先只换 pwsh（你 6,199 次 vs bash 810 次），观察一周。

---

### 10.3 compaction 摘要保留「用户已确认的事实」

**事实**：一个会话在 turn 52 上下文 474K，`compaction/start` 后 turn 53 降到 202K。之后 turn 57 出现「你说过是指针，它却反驳」的漂移。

**做法**：`dsh-compaction-basic` 的摘要 prompt 可以配（或包一层），加一条要求：

> 摘要里必须单列一节「用户已明确确认的事实」，逐条抄录原话，不要概括、不要合并。

**为什么值得做**：压缩后模型看到的「之前确认过什么」是摘要。如果摘要把「用户说 X 是指针」概括成「讨论过指针问题」，模型就会重新怀疑它。

**你的态度**：你说漂移不管。但这条不是治漂移，是**保记忆**——成本极小，建议做。

---

### 10.4 `ask_user_question` 用得太少

**事实**：全语料只调用 **20 次**，而 **768 个 turn 被中断**。你也骂过「你为什么不用提问工具？？？？」。

**做法**：开局分级提示词里加一条

> 当你需要用户做一个**真正的二选一**（不是查得到的），停下用 `ask_user_question`，不要猜。

**注意**：这和「A0/A1 不许动手」是两回事，是「不确定方向时先问」。

---

### 10.5 `todo_write` 用得太少

**事实**：全语料 **35 次**。`ptc` preset 里 `allowParallelInProgress: true` 已开。

**做法**：开局分级里要求 **L3 任务第一步先写 todo**，把「要做什么」显式化。这既减少漂移，也让你能看到进度（和播报闸门互补）。

---

### 10.6 `uea_asset` 的输出不是合法 JSON

**事实**：**20 次** `Error: tool "uea_asset" returned invalid output: value is not lossless JSON`。

**根因**：`uea_asset` 返回的对象里有 `undefined` / 函数 / BigInt 之类不能进 JSON 的值。这是 `dsh-ue-asset` 插件自己的 bug。

**做法**：在那个插件的 `output.schema` 前面做一次 `JSON.parse(JSON.stringify(value))` 或显式挑选字段。属于修 `dsh-ue-asset`，不是本插件。

---

### 10.7 `mcp__ida__entity_query` 服务端 bug

**事实**：**126 次** `SQLite 缓存查询失败: dictionary update sequence element #0 has length N; 2 is required`。

**根因**：IDA MCP 服务端在解析 SQLite 行时用了 `dict(row)`，但 row 不是 2 元组。是 `dsh-ida-mcp` 的 bug。

**做法**：改 `dsh-ida-mcp` 的 `entity_query` 实现。这个工具恰恰是你最常用的之一。

---

### 10.8 `read_image` 的 token 成本

**事实**：37 次 `read_image`。图片进上下文很贵（一张 1024×1024 约 1.5K token）。

**做法**：开局分级里加「除非需要看视觉细节，不要读图；先试着从文件名/元数据判断」。

---

### 10.9 会话目录清理（不是插件）

**事实**：`~/.dsh/sessions` 已 **521 MB**，282 个会话。8 个 session id 有 v3/v4 两份文件（去重后能省一点）。

**做法**：写个归档脚本，把 90 天前的会话压成 tar 或删掉。不是插件功能，但能防止以后翻日志越来越慢。

---

### 优先级

| | 收益 | 风险 | 工作量 |
|---|---|---|---|
| **10.2 持久 shell** | **~2 小时**的等待 | 中（状态残留）| 极小（改配置）|
| 10.1 卸载 plan-mode | ~330 token/请求 | 零 | 极小 |
| 10.3 摘要保事实 | 防记忆丢失 | 低 | 小 |
| 10.4 ask_user_question | 减少瞎猜 | 零 | 极小（一句 prompt）|
| 10.5 todo_write | 减少漂移 | 零 | 极小（一句 prompt）|
| 10.6 uea_asset | 20 次 | 零 | 小（改别的插件）|
| 10.7 entity_query | 126 次 | 零 | 小（改别的插件）|
| 10.8 read_image | 上下文 | 零 | 极小 |
| 10.9 归档 | 磁盘 | 零 | 小（脚本）|

**10.1 + 10.2 是纯配置改动，今天就能做，不用写插件。** 建议先做这两个。

---

## 11. 已砍项与理由

分析过程中有两条被数据推翻、或被你判断为不该在中间层修的，记录在此避免重复讨论。

### 已砍：P1.1 参数自愈（原估 662 次）

**你的判断**：这是工具设计层面的缺陷，不是模型的问题，也不可能兼容所有工具。**数据支持这个判断。**

真实的错误参数比「少套一层容器」复杂得多：

```js
// 模型真实传的
{ "name_contains": "Fork", "limit": 60, "instance_id": "ida-23688" }

// func_query 内层合法字段
filter / name_regex / min_size / max_size / has_type / offset / count / sort_by / descending
```

`name_contains` 和 `limit` **都不是合法字段**。把它们搬进 `queries` 后：

```js
{ "queries": [{ "name_contains": "Fork", "limit": 60 }] }   // ✅ 不再报错
```

因为内层 schema 是 `& Record<string, JsonValue>`，多余字段被**静默接受**，server 忽略它们 → **返回全部或空列表**。

**从「明确报错、模型立刻能改」变成「静默返回错数据、模型据此往下推理」——负收益。**

正确修法是改 `dsh-ida-mcp` 插件本身（让它接受 `addr` 别名，或把 `regions` 改成 `addr`），不在中间层兜。

### 已砍：P1.3 重读去重（原估 1,192 次）

**原数字是误导性的。** 拆开：

| | 次数 |
|---|---|
| 参数不同（offset/limit 不一样，合法的不同窗口）| **1,028** |
| 参数相同 | 164 |
| └ 上一次读**仍在上下文里** | **87** ← 只有这些可抑制 |
| └ 上一次读**已被 compaction 遮蔽** | 77 ← 上下文里已经没了，必须重读 |

可抑制的只有 **87 次**，而 `read` 本身 p50 = 0.0s，对比工具输出总量 115M 字符是零头。

**为 87 次读写一套内容缓存 + 遮蔽逻辑，不值得。**

### 已砍：硬循环闸（原估 932 个 turn / 18.5%）

**两次统计口径差异 300 倍，最终查清：真实只有 46 个 turn（0.90%）。**

| 口径 | 命中 turn | 可省调用 |
|---|---|---|
| 早期脚本（参数截断 200 字符）| 932 / 5,040 = 18.5% | — |
| 完整参数 md5，阈值 3 | 31 / 5,123 = 0.61% | 84 |
| 归一化（去 description），阈值 3 | **46 / 5,126 = 0.90%** | **119** |

相对 63,919 次总调用，**节省 0.19%**。

**更致命的是误伤**：把「重复调用的返回结果」也做了比对——

| | 组数 |
|---|---|
| 重复 ≥3 次且**结果完全相同**（真空转）| **12** |
| 重复 ≥3 次但**结果有变化**（在轮询等状态）| **65** |

**84% 的「重复调用」不是在浪费，是在等。**

典型：`read` 同一文件多次，每次内容都不同（文件正在被改）；`list_agents` 6 次、`windows_computer_use_snapshot` 6 次，都是在轮询状态。

真正该拦的只有 12 组、约 30–40 次调用 = **0.05%**。

而要做对，判据必须是「参数相同 **且** 结果也相同」，这需要跨两个事件（`post-execute` 记结果哈希 → 下一次 `pre-execute` 拦），比 `guard` 复杂，且仍然会误伤那 65 组的一部分。

**收益 0.05%，实现复杂，误伤 84% —— 砍掉。**

### 已砍：结果预算（原 P5 / 4.1）

**数据**：工具输出 115.3M 字符 vs 模型输出 8.5M 字符（13.5:1）；单条结果 p99 = 15,414，max = 166,860。超过现有 pruner 阈值 8,192 的只占 **3.1%**。

**砍掉的判断**：这是本轮所有条目里**唯一有确定收益**的一条（3.1% 的结果撑起大部分上下文膨胀），但你决定不做。记录在此，如需重启用下面的参数：

```
budgets: { default: 4000, bash: 6000, pwsh: 6000, read: 8000,
           'mcp__ida__disasm': 3000, 'mcp__ida__decompile': 6000 }
裁法：留首 70% + 尾 20%，中间换标记
```

**注意**：`dsh-compaction-tool-result-pruner` 已经在 `dsh-base` 里挂着（`thresholdChars: 8192`），它**只在 compaction 压力触发时**才裁，平时不生效。不改它的配置就不会有任何影响。

### 已砍：长命令开场提示（原 6 步）

**机制**：`tools/pre-execute` 对 `bash`/`pwsh` 里的长命令调用 `exec.deferContext()`，让模型知道自己刚起了个长任务。

**砍掉的判断**：你决定不做。

**更正一个我之前的错误说法**：我原先说「`deferContext` 只进模型上下文，GUI 看不到」——**这是错的**。查了 `dsh-agent-loop` 的 `step()`：

```js
const result = await this.loopCtx.tools.execute({...});
for (const context of result.additionalContexts)
  this.inbox.splice("next-step", this.inbox.nextStep.length, 0, [context]);
```

`deferContext` 进的是 inbox，下一步会被 claim 并作为 `user/message` 落日志——**GUI 里看得见**。

**但它是「事后一句」不是「事前预告」**：消息在命令跑起来之后的下一步才进请求。所以它只能说「刚才那个命令跑了 60 秒了」，没法在启动前预告。这大概是它价值有限的原因。

### 已砍：`silentNewFileGate`（静默新建文件门）

**原设计**：`write` + 工作目录内 + 本会话没读过 + 本轮还没说过话 → deny。

**砍掉原因**：**和播报闸门重叠**。沉默 8 步就会注入提醒（第 2 节），模型自己会开口；再叠一层硬拦是重复治理，且会多一次失败重试。

### 已砍：问句闸门的三条代码判据

原设计：
- (a) `systemPrompt.section` 在 `pureQ` turn 返回引导
- (b) `tools/pre-execute` 拦「工作目录内 + 新建 + pureQ」
- (c) pureQ turn 写操作前必须已有文字

**砍掉原因**：全部依赖一个正则 `isPureQ()`。

在 4,942 条真实用户消息上跑：`pureQ` 797 条。但漏判明显问句：

```
这里面的CivModelTool安装后提示这个，为什么        ← "安装" 命中 REQ
能不能让mtl的生成也走官方途径                      ← "生成" 命中
那导出了吗                                        ← "导出" 命中
我是说你有没有测试过他的功能                       ← "测试" 命中
还有没有需要修改/清理的                            ← "修改" 命中
最高就快3倍吗，感觉还是很慢诶，还有优化空间吗      ← "优化" 命中
```

**中文里这些动词既可以是「要你做」，也可以是「你做过没有」。** 纯文本判不出来。

而且「能不能让 mtl 走官方途径」这种，随口一问和真要研究，只有模型自己能判。

**替代方案**：第 3 节的「开局分级」——把判断交给模型，用 prompt 让它在动手前先定需求等级和难度等级。

### 已砍：路由熔断（原 P6 / 第 4 节）

**数据留档**（全语料 1,930 次重试 / 1,246 请求 = 1.55 次/请求）：

| 路由 | 重试/请求 | 次/请求 |
|---|---|---|
| `token-rhythm/deepseek-v4-pro-0813` | 328 / 25 | **13.1** |
| `magpie/qoder-cn/dfmodel` | 213 / 41 | 5.2 |
| `od/deepseek-v4.1-flash` | 912 / 179 | **5.1** |
| `aigc/deepseek-v4.1-flash` | 96 / 66 | 1.5 |
| `workbuddy-subscription/deepseek-v4.1-flash` | 126 / 156 | 0.8 |
| `opendesign/deepseek-v4.1-flash` | 139 / 217 | 0.6 |

**同一个 `deepseek-v4.1-flash` 在不同渠道差 8 倍** —— 这是渠道问题不是模型问题。

**原方案**：`agent/request-error` 计数，第 3 次 `TRANSPORT`/`SERVER` 时 `agent.inject` 提示，始终 `return next()` 不接管重试。

**砍掉**：你决定不做。数据留在这里，哪天某条路由真的不可用了可以直接捡起来。
