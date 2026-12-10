import { isAbsolute, resolve as resolvePath, join as joinPath } from 'node:path'
import { tmpdir } from 'node:os'
import { TRIAGE_TEXT } from './triage.js'
import { installProgressGate, setProgressLogger } from './progress-gate.js'
import { computeAppendix, currentStep } from './appendix.js'
import { installStepTracker } from './step-tracker.js'
import { installMethodHint } from './method-hint.js'
import { installRequestMonitor } from './request-monitor.js'
import { installDerivePatch } from './derive-patch.js'
import { condenseReasoning } from './reasoning-rewrite.js'
import { recordCondense } from './condense-log.js'
import { installReasoningSysHint } from './reasoning-syshint.js'
import { registerTodoRead } from './todo-read.js'
import { registerCodeNav } from './code-nav.js'
import { installToolGuard, parseToolList } from './tool-guard.js'
import { installToolset, debugLog } from './toolset.js'
import { installToolsetRoute } from './web-route.js'
import { installBashNative } from './bash-native.js'
import { installBashPersistent } from './bash-persistent.js'
import { DEFAULTS } from './defaults.js'

export const name = 'dsh-ds-optimize'

/**
 * Cordis 服务依赖。
 *
 * 注意：本包以 `link:` 方式装进 profile，Node 从源目录解析模块，
 * 任何 `@deepseek-ai/*` 的 import 都会失败。所以这里不 import 宿主包，
 * 只用 ctx 上的服务与普通对象（JSON Schema / UserMessage 形状自己拼）。
 */
export const inject = ['systemPrompt', 'tools', 'workingDirectory']

function resolveConfig(raw) {
  const cfg = { ...DEFAULTS, ...(raw && typeof raw === 'object' ? raw : {}) }
  const num = (v, d) => (Number.isFinite(v) && v > 0 ? v : d)
  // 新键优先，老键（silence*）继续接受，避免已存的 patch 失效
  cfg.progressSteps = num(cfg.progressSteps ?? cfg.silenceSteps, DEFAULTS.progressSteps)
  cfg.progressMaxPerTurn = num(cfg.progressMaxPerTurn ?? cfg.silenceMaxPerTurn, DEFAULTS.progressMaxPerTurn)
  const bool = (v, d) => (v === undefined ? d : (typeof v === 'string' ? !['false', '0', 'no', 'off', ''].includes(v.toLowerCase()) : Boolean(v)))
  cfg.triagePrompt = bool(cfg.triagePrompt, DEFAULTS.triagePrompt)
  cfg.progressGate = bool(cfg.progressGate ?? cfg.silenceGate, DEFAULTS.progressGate)
  cfg.todoNudge = bool(cfg.todoNudge, DEFAULTS.todoNudge)
  cfg.todoReadTool = bool(cfg.todoReadTool, DEFAULTS.todoReadTool)
  cfg.reasoningRewrite = bool(cfg.reasoningRewrite, DEFAULTS.reasoningRewrite)
  cfg.reasoningRewriteRitual = bool(cfg.reasoningRewriteRitual, DEFAULTS.reasoningRewriteRitual)
  cfg.reasoningSysHint = bool(cfg.reasoningSysHint, DEFAULTS.reasoningSysHint)
  cfg.codeNavTools = bool(cfg.codeNavTools, DEFAULTS.codeNavTools)
  cfg.sessionToolset = bool(cfg.sessionToolset, DEFAULTS.sessionToolset)
  cfg.denyToolsGlobal = parseToolList(cfg.denyToolsGlobal)
  return cfg
}

/** MSYS `/c/Users/x` → `C:/Users/x`；已是原生路径则原样返回。 */
function normalizeDialect(p) {
  if (p === '/tmp' || p.startsWith('/tmp/')) return joinPath(tmpdir(), p.slice(4))
  const m = /^\/([a-zA-Z])(\/|$)/.exec(p)
  if (m !== null) {
    const rest = p.slice(2).replace(/\//g, '\\')
    return `${m[1].toUpperCase()}:${rest === '' ? '\\' : rest}`
  }
  return p
}

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)

  /** 把模型给的路径解析成宿主绝对路径（支持 /c/... 方言与相对路径）。 */
  const toHostPath = async (p, exec) => {
    const normalized = normalizeDialect(String(p))
    if (isAbsolute(normalized)) return normalized
    let cwd = process.cwd()
    try {
      cwd = await ctx.workingDirectory.ensure(exec?.agent, exec?.signal)
    } catch {
      /* 回退到进程 cwd */
    }
    return resolvePath(cwd, normalized)
  }

  try { installStepTracker(ctx) } catch (e) { void debugLog('installStepTracker FAILED: ' + (e?.message ?? e)) }

  if (config.triagePrompt) {
    ctx.effect(
      () => ctx.systemPrompt.section({
        name: 'ds-opt:triage',
        order: 200,
        text: TRIAGE_TEXT,
      }),
      'dsh-ds-optimize: triage prompt section',
    )
  }

  // 全局工具守卫：与 toolset 的按会话锁定无关，直接阻断执行。
  if (Array.isArray(config.denyToolsGlobal) && config.denyToolsGlobal.length > 0) {
    installToolGuard(ctx, config.denyToolsGlobal)
  }


  if (config.reasoningSysHint) {
    try { installReasoningSysHint(ctx, { text: config.reasoningLangText }) } catch (e) { void debugLog('installReasoningSysHint FAILED: ' + (e?.message ?? e)) }
  }

  // 请求监控：只记录 pre-step 的 messages，不改变行为。
  try { installRequestMonitor(ctx, { maxChars: 400 }) } catch (e) { void debugLog('installRequestMonitor FAILED: ' + (e?.message ?? e)) }

  if (config.reasoningMethodHint !== false) {
    // 第 1 轮：把方法作为一条 user 消息插到问题之前（系统段在部分线路约束力不足）。
    try { installMethodHint(ctx, config) } catch (e) { void debugLog('installMethodHint FAILED: ' + (e?.message ?? e)) }
  }

  if ((config.progressGate || config.reasoningMethodAppend !== false) && !config.reasoningRewrite) {
    // 进度同步走「写进模型自己的思考末尾」，因此需要补丁在位。
    void installDerivePatch(ctx, { transform: (text) => text, appendix: (id) => computeAppendix(id, { method: config.reasoningMethodAppend !== false }),
      currentStep: (id) => currentStep(id) })
      .catch((e) => { void debugLog('installDerivePatch(progress) FAILED: ' + (e?.message ?? e)) })
  }

  if (config.reasoningRewrite) {
    // 只改「模型这一轮看到的推理」，不写日志、不动界面。
    void installDerivePatch(ctx, {
      transform: (text) => condenseReasoning(text, { stripRitual: config.reasoningRewriteRitual === true }).text,
      appendix: (id) => computeAppendix(id, { method: config.reasoningMethodAppend !== false }),
      currentStep: (id) => currentStep(id),
      record: (id, info) => recordCondense(id, info),
    })
      .catch((e) => { void debugLog('installDerivePatch FAILED: ' + (e?.message ?? e)) })
  }

  if (config.progressGate) {
    setProgressLogger((msg) => { void debugLog(msg) })
    installProgressGate(ctx, config)
  }
  if (config.todoReadTool) {
    ctx.effect(() => { registerTodoRead(ctx) }, 'dsh-ds-optimize: todo_read tool')
  }

  if (config.codeNavTools) {
    ctx.effect(
      () => ctx.systemPrompt.section({
        name: 'ds-opt:code-nav',
        order: 201,
        text: [
          '### 代码导航（list_funcs）',
          '- 何时用：源文件超过约 300 行，或需要定位「某个函数/方法在哪」时，先 list_funcs 取目录，再 read 的 offset/limit 精读目标区间。',
          '- 何时不用：小文件（<300 行）直接 read；JSON/Markdown/日志/配置等非源码直接 read 或 grep；需要通读全文的配置类文件不要先拆目录。',
          '- 调用：list_funcs({ file_path })；pattern 过滤名字或签名，signature=false 只取名（最省），limit 控制条数。',
          '- 精读：按返回的 name/line 范围调 read(offset, limit)，一次只取需要的区间；不要整篇读入，也不要为「看一眼」重复读同一文件。',
          '- 语言：仅 C/C++/Python/Lua/JS/TS（按扩展名识别）；其它语言用 grep 定位再 read。',
          '- 反例：整篇 read 3000 行只为找 3 个函数；已知函数名却先全文读再搜。',
        ].join('\n'),
      }),
      'dsh-ds-optimize: code-nav guidance section',
    )
    ctx.inject(['tools', 'workingDirectory', 'fs'], (c) => {
      registerCodeNav(c, config, toHostPath)
    })
  }

  if (config.sessionToolset) {
    installToolset(ctx)
    installToolsetRoute(ctx)
  }

  if (config.bashNative) {
    installBashNative(ctx, config)
    installBashPersistent(ctx, config)
  }
}
