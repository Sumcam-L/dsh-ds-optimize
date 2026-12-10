# dsh-bash-native 自建方案（路线 B：从零实现）

> 目标：Windows 上的原生 POSIX bash —— 高性能、**全局替换**（不区分 preset）、**持久化**。
> 本文是独立项目，与 `dsh-ds-optimize` 插件分开交付。

---

## 0. 与现成方案的关系

`SpookyWaste/dsh-bash-native` 已经做了九成。我们**不 fork 它**（你选了路线 B），但**复用它的两个公开资产**：

| 资产 | 许可 | 我们怎么用 |
|---|---|---|
| `unixwin/rubash` 引擎 | MIT | 直接作为 shell 引擎（从源码构建，不写自己的 shell） |
| 它的 230 条语料回归套件 | MIT | 作为我们的验收基线（附来源声明） |

**不自己写 shell 引擎。** bash 兼容性是十几万行 C 的工程量，用 rubash 是唯一现实选择。

---

## 1. 目标拆解

| 需求 | 实现手段 | 难度 |
|---|---|---|
| **高性能** | rubash 引擎（7ms 启动，子 shell 进程内） | 中 |
| **全局替换** | **profile 级全局工具行**，不靠 preset | **小** |
| **持久化** | PTY 会话 + 哨兵协议 | 中 |

### 1.1 全局替换为什么不需要 per-agent 代码

关键发现：**`dsh-base` 在全局层挂 `tool-pwsh`，所有 preset 的 agent 都能看到它。**

也就是说，全局工具是**行级挂载**，不是 preset 级声明。所以：

```yaml
# profile 的 cordis.patch.yml
- id: tool-bash
  disabled: true            # 关掉官方 bash（Windows 上本来就是 disabled）
- id: bash-native-tool
  name: 'dsh-bash-native'   # 我们自己的包，全局注册 bash 工具
```

**一处配置，所有 preset、所有 agent 生效。** 不需要 `agent/created` 里逐个遮蔽。

> 这一点和 `dsh-gitbash-shell` 的做法不同——它是 per-agent 注入（因为官方预设里 `tool-bash` 是 win32-disabled，它没法改预设）。我们直接接管全局行，更干净。

---

## 2. 架构

```
dsh-bash-native/
├── package.json                 # dsh.bundle.patch → cordis.patch.yml
├── cordis.patch.yml             # 一个注册器行 + 全局 bash 工具行
├── engine/
│   ├── win32-x64/rubash.exe     # ~14 MB，构建产物
│   └── engine.lock.json         # commit + patches + sha256
├── toolchain/
│   ├── win32-x64/*.exe          # ~30 MB，40 个名字
│   └── toolchain.lock.json      # 版本 + sha256 清单
├── tools/
│   └── bin/                     # 工具链入口（PATH 前置）
└── src/
    ├── index.js                 # 注册器：解析引擎、校验产物、挂工具
    ├── shell-executor.js        # ctx.shell provider（继承 dsh-bash-local）
    ├── bash-tool.js             # 模型可见的 bash 工具
    ├── persistent.js            # PTY 会话管理 + 哨兵协议
    ├── path-dialect.js          # MSYS 方言：/c/...、/tmp、盘符别名
    ├── sandbox.js               # 三档策略映射
    └── verify.js                # sha256 + 盖章缓存
```

---

## 3. 三个子系统

### 3.1 `ctx.shell` provider

**继承 `@deepseek-ai/dsh-bash-local` 的 `LocalBashExecutor`**，只重写两处：

1. **argv 解析**：`spawn(rubash.exe, ['-c', command])` 而不是 `bash.exe`
2. **环境**：`PATH` 前置工具链目录；`BASH_ENV` 按需注入

```js
import { LocalBashExecutor } from '@deepseek-ai/dsh-bash-local';

export class NativeBashExecutor extends LocalBashExecutor {
  async prepare(spec, signal) {
    return {
      file: this.resolveEngine(),                 // engine/win32-x64/rubash.exe
      args: ['--noprofile', '--norc', '-c', spec.command],
      env: this.buildEnv(),                       // PATH 前置 tools/bin
      cwd: await this.resolveCwd(spec, signal),
    };
  }
}
```

**为什么继承而不是从零**：`dsh-bash-local` 已经处理了超时、`maxOutputBytes`、spill、取消、`ctx.jobs` 后台作业。这些是基础设施，重写没有收益。

### 3.2 持久化

**两条路，选一条：**

#### 方案 P1：复用官方 PTY 栈（推荐先做）

```yaml
- id: bash-native-pty
  name: '@deepseek-ai/dsh-terminal-bash'
  config:
    shellPath: !!js <resolved rubash.exe>
    shellArgs: ['--noprofile', '--norc', '-i']
    timeoutMs: 300000
- id: bash-native-persistent
  name: '@deepseek-ai/dsh-tool-bash-persistent'
  config: { timeoutMs: 300000 }
```

`dsh-tool-bash-persistent` 已经实现：每个 owner 一个 PTY、`live: Map<owner, sessionId>` 复用、串行队列、owner 释放时清理。

**工作量：几乎为零。** 唯一要做的是把 `shellPath` 解析成我们的引擎路径（`!!js` 表达式里调用我们的 resolver）。

#### 方案 P2：自己写 PTY 循环

只有 P1 出问题时才做。需要：

```
spawn(rubash.exe, ['-i'], pty: true)
  → 写 " PS1=''; PS2=''; set +o history; printf '\\x01%s\\x02' $?"
  → 读输出直到哨兵 \x01<code>\x02
  → 拆出 stdout/stderr/exit code
```

坑：ANSI 转义序列、颜色码、`\r\n`、交互式提示符、Ctrl-C 传播、UTF-8 分块。

**先做 P1。**

### 3.3 路径方言

**这是唯一不能靠复用解决的子系统。**

`dsh-gitbash-shell` 提供了：

| 能力 | 我们是否需要 |
|---|---|
| `/c/Users/...` 在 argv 里被正确解析 | **要**（AGENTS.md 全靠它） |
| `gitbash_to_native_path` 工具 | **要**（你的工作流在用） |
| 给其他工具（blender_rt / uea）改写路径参数 | **不要**（超出范围） |
| 系统提示里的 MSYS fact | **要**（否则模型不会写 `/c/`） |

实现：

```js
// path-dialect.js
const DRIVE = /^\/([a-zA-Z])(\/|$)/;           // /c/... → C:/...
export const toWin32 = (p) =>
  p.replace(DRIVE, (_, d, rest) => `${d.toUpperCase()}:${rest || '\\'}`);
export const toMsys = (p) =>
  p.replace(/^([a-zA-Z]):[\\/]/, (_, d) => `/${d.toLowerCase()}/`);

// /tmp 真的存在（引擎的虚拟根映射到 %TEMP%）
export const VIRTUAL_ROOTS = { '/tmp': 'TEMP', '/usr': null, '/etc': null, '/bin': null };
```

并把 `gitbash_to_native_path` / `native_to_gitbash_path` 两个工具注册回来（同样的名字和 schema，抄 gitbash-shell 的对外契约）。

**不做**：不改写其他插件收到的路径参数。那需要拦 `tools/pre-execute` 改兄弟插件的语义，风险高、范围失控。

---

## 4. 工具链

### 4.1 需要哪些

rubash **不带** `cat`/`ls`/`rm`（README 明说）。至少要 40 个名字：

| 类别 | 名字 |
|---|---|
| coreutils 必需 | `cat` `ls` `rm` `cp` `mv` `mkdir` `rmdir` `touch` `head` `tail` `wc` `sort` `uniq` `cut` `tr` `seq` `sleep` `basename` `dirname` `realpath` `readlink` `ln` `chmod` `stat` `du` `df` `pwd` `echo` `printf` `test` `true` `false` `kill` |
| 文本处理 | `grep` `sed` `awk` `diff` `cmp` |
| 查找 | `find` `xargs` `which` `timeout` |
| JSON | `jq`（jaq） |

### 4.2 从哪来

| 来源 | 许可 | 做法 |
|---|---|---|
| **uutils coreutils** | MIT | 从源码构建，或取其官方 Windows release |
| **uutils findutils** | MIT | 同上 |
| **ripgrep 的 grep / sed / awk 替代** | MIT | 用 `uutils` 的 grep/sed；awk 用 `goawk` |
| **jaq** | MIT | 直接用 |

**每个二进制记 sha256 进 `toolchain.lock.json`**，加载时校验（盖章缓存，避免每次读 30MB）。

### 4.3 体积

| | 大小 |
|---|---|
| engine | 14 MB |
| toolchain（40 个名字） | ~25–30 MB |
| **合计** | **~45 MB** |

**这是必须接受的成本。** 没有工具链的 bash 是不可用的。

---

## 5. 目录与安装

```
dsh plugin --profile desktop add dsh-bash-native
```

`package.json`：

```json
{
  "name": "dsh-bash-native",
  "type": "module",
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" }
  },
  "engines": { "dsh": ">=0.2.2-rc.1 <0.3.0-0" }
}
```

`cordis.patch.yml`（草图）：

```yaml
# 1) 关掉官方 bash（Windows 上官方本来就是 disabled，双保险）
- id: tool-bash
  disabled: true

# 2) 挂我们的注册器（它负责校验产物并注册 ctx.shell）
- insert:
    - id: bash-native
      name: dsh-bash-native
      config:
        confine: true
        persistent: true
        requireEngineOnLoad: true
        verifyArtifacts: stamped
```

---

## 6. 里程碑

| 阶段 | 内容 | 工作量 | 完成判据 |
|---|---|---|---|
| **M0 可行性** | 构建 rubash；手工跑 20 条真实命令 | **1 天** | 三类命令全通过（见 §7.1） |
| **M1 非持久 bash** | `ctx.shell` provider + 全局 bash 工具 + 三档 sandbox | **3 天** | 模型能调用 `bash`，命令跑通 |
| **M2 持久 bash** | 复用 PTY 栈（方案 P1） | **2 天** | 两次调用共享 `cd` / 变量 |
| **M3 工具链** | 40 个名字打包 + 校验 | **3 天** | 语料里 coreutils 用例通过 |
| **M4 路径方言** | `/c/`、`/tmp`、两个 path 工具 | **3 天** | `ls /c/Users/Sumcam` 正确 |
| **M5 语料回归** | 接 230 条语料，跑基线 | **5 天** | ≥ 200 通过，0 silent-wrong |
| **M6 切换与回滚** | 关 gitbash-shell、保留回退开关 | **2 天** | 一天内可回滚 |
| | | **≈ 3–4 周** | |

---

## 7. 验收

### 7.1 M0 三条必过

```bash
# 1) 盘符方言
rubash.exe -c "ls -la /c/Users/Sumcam | head -5"

# 2) 文本管道（工具链是否接管 grep/sed/awk）
rubash.exe -c "grep -rn 'ResolveDataByAob' --include='*.cpp' . | head -20"

# 3) 子 shell / 命令替换（性能差距最明显的地方）
rubash.exe -c 'time (for i in $(seq 300); do x=$(echo hi); done)'
```

**第 3 条要看到数量级差异**（对比 Git Bash 的 ~3s）。

### 7.2 语料回归

移植 `dsh-bash-native` 的 `corpus/`（MIT，附来源）：

| 类别 | 目标 |
|---|---|
| engine-only | 0 fail，known-gap 允许 |
| with-tools | 0 **silent-wrong**（比 fail 更严重） |

**`silent-wrong = 0` 是硬指标** —— 宁可报错，不能静默返回错结果。

---

## 8. 风险

| 风险 | 影响 | 缓解 |
|---|---|---|
| **工具链体积 45MB** | 安装包大 | 分两个包：引擎包（小，必需）+ 工具链包（可选，按需） |
| **路径方言不完全兼容** | 现有工作流断 | M4 单独立项；先提供 `gitbash_to_native_path` 兼容工具 |
| **持久 PTY 的状态污染** | 上一条命令的 `cd`/变量影响下一条 | 提供 `bash_clean`（非持久）双工具；Config 可切默认 |
| **rubash 兼容性缺口** | 某些 POSIX 行为不同 | 用它的语料做门禁；known-gap 白名单化 |
| **预编译二进制信任** | 供应链 | 引擎与工具链全部从源码构建，sha256 进 lock，可复现 |
| **DSH 版本漂移** | rc.3 之后 API 变 | `engines.dsh` 卡范围；关键 API 加运行时探测 |
| **gitbash-shell 关掉后丢工具** | `gitbash_native` 等 | 先做功能对照表，逐个补或明确放弃 |

---

## 9. 与 `dsh-gitbash-shell` 的退出策略

你说会自己关掉它。需要提前确认三件事：

| 它提供的东西 | 关掉后 | 我们的处理 |
|---|---|---|
| `bash` 工具 | 被我们的取代 | ✅ |
| `gitbash_native` 工具 | **消失** | 评估是否移植 |
| `gitbash_to_native_path` | **消失** | M4 补回 |
| `bashPath` 路径探测 | 不需要 | rubash 自带 |
| `variantPresets` 四个 Git Bash 预设 | 消失 | 不需要（我们全局替换） |
| 侧栏终端接管 | 消失 | 可选，后置 |

**建议**：先装我们的、两者并存跑一周（我们的工具叫 `bash`，它的也叫 `bash`——需要它那边先关，或者我们改名叫 `bash2` 做灰度）。灰度期结束后再卸载。

---

## 10. 现在不做的事

- 自己写 shell 引擎（用 rubash）
- 改写其他插件的路径参数
- 侧栏终端接管
- 非 Windows 平台

---

## 附：与 `dsh-ds-optimize` 的关系

**完全独立。** `dsh-ds-optimize` 解决的是「模型行为」（不说话、问一句就做完、工具太多），`dsh-bash-native` 解决的是「执行层」（shell 性能与持久化）。两者可以同时装，互不依赖。

**排期**：先交付 `dsh-ds-optimize`（4 件事），再做本项目。
