import { isAbsolute, resolve as resolvePath, join as joinPath } from 'node:path'
import { tmpdir } from 'node:os'
import { TRIAGE_TEXT, ZH_REASONING_STRUCTURED } from './triage.js'
import { installProgressGate, setProgressLogger } from './progress-gate.js'
import { installReasoningPrune, installReasoningPruneAuto } from './reasoning-prune.js'
import { installReasoningKickoff } from './reasoning-kickoff.js'
import { installReasoningHint, DEFAULT_HINT } from './reasoning-hint.js'
import { installReasoningJunkTest } from './reasoning-junk.js'
import { installRequestMonitor } from './request-monitor.js'
import { installDerivePatch } from './derive-patch.js'
import { installReasoningSeed } from './reasoning-seed.js'
import { condenseReasoning } from './reasoning-rewrite.js'
import { installReasoningSysHint } from './reasoning-syshint.js'
import { installReasoningLangGuard, registerReasoningProjection, REWRITE_TEXT } from './reasoning-lang.js'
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
  cfg.reasoningPrune = bool(cfg.reasoningPrune, DEFAULTS.reasoningPrune)
  cfg.reasoningPruneKeepTurns = num(cfg.reasoningPruneKeepTurns, DEFAULTS.reasoningPruneKeepTurns)
  cfg.reasoningPruneAuto = bool(cfg.reasoningPruneAuto, DEFAULTS.reasoningPruneAuto)
  cfg.reasoningPruneAutoMinChars = num(cfg.reasoningPruneAutoMinChars, DEFAULTS.reasoningPruneAutoMinChars)
  cfg.reasoningLangGuard = bool(cfg.reasoningLangGuard, DEFAULTS.reasoningLangGuard)
  cfg.reasoningLangThreshold = Number.isFinite(Number(cfg.reasoningLangThreshold)) ? Number(cfg.reasoningLangThreshold) : DEFAULTS.reasoningLangThreshold
  cfg.reasoningLangStructured = bool(cfg.reasoningLangStructured, DEFAULTS.reasoningLangStructured)
  cfg.reasoningKickoff = bool(cfg.reasoningKickoff, DEFAULTS.reasoningKickoff)
  cfg.reasoningHint = bool(cfg.reasoningHint, DEFAULTS.reasoningHint)
  cfg.reasoningJunkTest = bool(cfg.reasoningJunkTest, DEFAULTS.reasoningJunkTest)
  cfg.reasoningRewrite = bool(cfg.reasoningRewrite, DEFAULTS.reasoningRewrite)
  cfg.reasoningRewriteRitual = bool(cfg.reasoningRewriteRitual, DEFAULTS.reasoningRewriteRitual)
  cfg.reasoningSeed = bool(cfg.reasoningSeed, DEFAULTS.reasoningSeed)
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

  if (config.reasoningSeed) {
    try {
      installReasoningSeed(ctx, { reasoning: config.reasoningSeedText, rounds: config.reasoningSeedRounds })
    } catch (e) {
      void debugLog('installReasoningSeed FAILED: ' + (e?.message ?? e))
    }
  }

  if (config.progressGate && !config.reasoningRewrite) {
    // 进度同步走「写进模型自己的思考末尾」，因此需要补丁在位。
    void installDerivePatch(ctx, { transform: (text) => text, appendix: (id) => takeProgressAppendix(id) })
      .catch((e) => { void debugLog('installDerivePatch(progress) FAILED: ' + (e?.message ?? e)) })
  }

  if (config.reasoningRewrite) {
    // 只改「模型这一轮看到的推理」，不写日志、不动界面。
    void installDerivePatch(ctx, {
      transform: (text) => condenseReasoning(text, { stripRitual: config.reasoningRewriteRitual === true }).text,
      appendix: config.progressGate ? (id) => takeProgressAppendix(id) : undefined,
    })
      .catch((e) => { void debugLog('installDerivePatch FAILED: ' + (e?.message ?? e)) })
  }

  if (config.derivePatchTest === true) {
    void installDerivePatch(ctx, {}).catch((e) => { void debugLog('installDerivePatch FAILED: ' + (e?.message ?? e)) })
  }

  if (config.reasoningJunkTest) {
    try { installReasoningJunkTest(ctx, { steps: 5, count: 300, onError: (e) => { void debugLog('junk test failed: ' + (e?.message ?? e)) } }) } catch (e) { void debugLog('installReasoningJunkTest FAILED: ' + (e?.message ?? e)) }
  }

  if (config.reasoningHint) {
    const injectText = typeof config.reasoningLangText === 'string' && config.reasoningLangText !== ''
      ? config.reasoningLangText
      : DEFAULT_HINT
    try {
      installReasoningHint(ctx, { text: injectText, everyTurn: config.reasoningHintEveryTurn === true })
    } catch (e) {
      void debugLog('installReasoningHint FAILED: ' + (e?.message ?? e))
    }
  }

  if (config.reasoningKickoff) {
    const kickoffText = typeof config.reasoningLangText === 'string' && config.reasoningLangText !== ''
      ? config.reasoningLangText
      : (config.reasoningLangStructured === true ? ZH_REASONING_STRUCTURED : undefined)
    if (kickoffText !== undefined) {
      try {
        installReasoningKickoff(ctx, { text: kickoffText, prompt: config.reasoningKickoffPrompt })
      } catch (e) {
        void debugLog(`installReasoningKickoff FAILED: ${e?.message ?? e}`)
      }
    }
  }

  // 投影是语言改写与推理裁剪共用的通道：只要有一个开启就注册（只注册一次）。
  if (config.reasoningLangGuard || config.reasoningKickoff || config.reasoningJunkTest || config.reasoningPruneAuto || config.reasoningPrune || config.progressGate) {
    try { registerReasoningProjection(ctx) } catch (e) { void debugLog('registerReasoningProjection FAILED: ' + (e?.stack ?? e)) }
  }
  // kickoff 模式下首轮必须空注入，所以不再装「末尾追加」那个守卫。
  if (config.reasoningLangGuard && !config.reasoningKickoff) {
    // 任何单个功能都不该拖垮整个插件：装不上就记日志继续。
    try {
      installReasoningLangGuard(ctx, {
        englishRatio: config.reasoningLangThreshold,
        minChars: 80,
        minLatinLetters: 50,
        text: typeof config.reasoningLangText === 'string' && config.reasoningLangText !== '' ? config.reasoningLangText : (config.reasoningLangStructured === true ? ZH_REASONING_STRUCTURED : undefined),
        oncePerTurn: true,
        onInjected: ({ turn }) => { void debugLog(`reasoning lang guard: injected reminder turn=${turn}`) },
      })
    } catch (e) {
      void debugLog(`installReasoningLangGuard FAILED: ${e?.stack ?? e}`)
    }
  }


  if (config.progressGate) {
    setProgressLogger((msg) => { void debugLog(msg) })
    installProgressGate(ctx, config)
  }
  // 自动裁剪与手动命令各自独立：只想要自动的不用被迫注册 /prune-reasoning。
  if (config.reasoningPruneAuto) {
    // 提交即裁：被删内容从未进过前缀，前缀保持稳定，缓存零影响。
    try {
      installReasoningPruneAuto(ctx, {
        maxLineLen: 4,
        repeatLimit: 2,
        minFillRatio: 0.35,
        minRemovedChars: config.reasoningPruneAutoMinChars,
        autoMinRemovedChars: config.reasoningPruneAutoMinChars,
        onPruned: ({ turn, removed }) => { void debugLog(`reasoning auto-prune turn=${turn} removed=${removed}`) },
      })
    } catch (e) {
      void debugLog(`installReasoningPruneAuto FAILED: ${e?.stack ?? e}`)
    }
  }
  if (config.reasoningPrune) {
    installReasoningPrune(ctx, {
      keepTurns: config.reasoningPruneKeepTurns,
      maxLineLen: 4,
      repeatLimit: 2,
      minFillRatio: 0.35,
      minRemovedChars: 200,
    })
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
