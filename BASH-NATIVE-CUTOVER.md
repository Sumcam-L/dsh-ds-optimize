# dsh-bash-native 切换与回滚（M6）

嵌入 dsh-ds-optimize 的原生 bash（rubash 引擎，路线 B 源码自建）。

> **当前状态：切换已完成（v0.6.1）。** 用户已禁用 gitbash-shell；`bashNativeToolName: bash` 已配置，原生 rubash 现占用 `bash` 名成为默认 bash。`bash_persistent`（持久，v0.6.2 硬编码名）保留独立名。gitbash-shell 已彻底禁用（disabled:true），gitbash_native 与路径转换工具一并移除（路径转换由模型自行处理，v0.6.3）。下文 §4 切换规程已执行完毕，§3 回退开关仍可用。

## 1. 当前提供的工具（bashNative: true）

| 工具 | 说明 |
|---|---|
| `bash_native` | 非持久原生 bash（rubash，每次新进程，~1000× 子 shell 性能） |
| `bash_native_persistent` | 持久原生 bash（长驻进程，cd/env 跨调用保留） |
| `gitbash_to_native_path` | MSYS /c/... → C:\...（契约兼容 gitbash-shell） |
| `native_to_gitbash_path` | C:\... → /c/... |

引擎/工具链均源码自建：rubash v1.5.0+3 补丁；uutils coreutils 0.12.0 / findutils 0.11.0 / grep 0.2.0 / sed 0.3.0 / jaq 3.1.2 / goawk。100 个命令名。

## 2. 与 gitbash-shell 功能对照

| gitbash-shell 提供 | bash-native 对应 | 状态 |
|---|---|---|
| `bash`（MSYS，每子 shell fork） | `bash_native` / `bash_native_persistent`（rubash 进程内） | ✅ 取代且更快 |
| `gitbash_to_native_path` | 同名 | ✅ 契约兼容 |
| `native_to_gitbash_path` | 同名 | ✅ 契约兼容 |
| `gitbash_native`（精确 literal argv 原生 .exe，独立 stdout/stderr 编码，无 MSYS 转换） | **无** | ⚠️ 缺口，需决定移植或放弃 |
| `bashPath` 探测 | 不需要（引擎 vendored） | ✅ 不适用 |
| `variantPresets`（4 个 Git Bash 预设） | 不需要（全局替换） | ✅ 不适用 |
| 侧栏终端接管 | 未做（计划排除） | ⏸️ 后置 |

**唯一实质缺口：`gitbash_native`。** 它提供「精确 argv 直传原生 Windows exe + 已知编码」能力（如 ipconfig //all、cmd //c 不被 MSYS 转换）。bash_native 走 POSIX shell，不覆盖此场景。切换前需决定：移植 gitbash_native 到 bash-native，或保留 gitbash-shell 仅为此工具。

## 3. 回退开关（即时）

配置 `bashNative: false`（设置 → DS 优化，或 profile patch.yml 的 ds-opt.config）。重载后 bash_native / bash_native_persistent / 路径工具全部注销，gitbash-shell 不受影响。这是零风险回退。

## 4. 完全切换规程（手动，用户驱动）

灰度验证满意后：
1. 设 `bashNativeToolName: "bash"`（让原生 bash 占用 bash 名）。
2. profile patch.yml 禁用 gitbash-shell：`- id: gitbash-shell
  disabled: true`。
3. 处理 gitbash_native 缺口（移植或保留 gitbash-shell 的部分功能）。
4. 重载。原生 bash 成为默认 bash。
5. 回退：gitbash-shell disabled:false + bashNativeToolName 改回 bash_native（或 bashNative:false）。

**建议先并存跑一段时间**（当前状态），确认工作流无碍再切换。本交付不擅自禁用 gitbash-shell。

## 5. 已知局限
- 未接 ctx.subprocess 的 spill/jobs/managed-kill（bash_native 自管超时/输出上限 256KB）。
- 未做三档 sandbox 映射（当前 danger-full-access；工具链写入受沙箱限制只在工作区，/tmp 已映射到工作区 tmp）。
- uutils rm -r file/（尾斜杠）行为与 GNU 不同（M5 记录的 1 例 fail）。
- awk 输出 CRLF（Windows）。
