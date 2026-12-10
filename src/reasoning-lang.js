/**
 * 思维链改写：用「插件记录 + 消息投影」改写模型下一次请求里看到的历史推理。
 *
 * 为什么是这条通道：
 *  - assistant/message 只能追加、不能替换（替换要求 sourceEventSeqs 覆盖被遮蔽节点，
 *    而该类型又禁止携带 sourceEventSeqs —— 两条规则互斥）；
 *  - developer/message 需要 producer-owned source 且会进入对话，等于上下文注入。
 *
 * 现在的做法（均来自 @deepseek-ai/dsh-session 的公开导出）：
 *  1) appendPluginRecord(session, type, data) 写入 ignorable: true 的插件记录；
 *  2) ctx.sessions.registerMessageProjection({ type, project }) 在 surface 折叠时
 *     覆盖派生消息，deriveEventMessage 会查这张表。
 *
 * 也就是：事件日志一字不动，改的是「模型看到的自己想过什么」。
 */

const RECORD_TYPE = 'plugin:dsh-ds-optimize/reasoning-rewrite'

export const REWRITE_TEXT = '用户使用的是简体中文，接下来我需要用中文思考'

const STATS = { detected: 0, reminders: 0, notices: 0, lastLatino: 0, lastAt: 0, lastError: null, projectionRegistered: false, appendReady: false }

/** 只读快照，供设置页诊断。 */
export function langGuardStats() {
  return { ...STATS }
}

/**
 * 最近若干次改写的可见记录：供 Web UI 打出「已改写」徽标。
 * 只放内存，不进会话、不影响模型上下文。
 */
const REWRITE_LOG = []
const MAX_REWRITE_LOG = 200

/** 记录一次改写（UI 用；失败不影响主流程）。 */
export function recordRewrite(entry) {
  try {
    if (entry === null || typeof entry !== 'object') return
    REWRITE_LOG.push({ at: Date.now(), ...entry })
    if (REWRITE_LOG.length > MAX_REWRITE_LOG) REWRITE_LOG.shift()
  } catch { /* ignore */ }
}

/** 读改写日志；给 session 时只返回该会话。 */
export function rewriteLog(sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return REWRITE_LOG.slice()
  return REWRITE_LOG.filter((e) => e.sessionId === sessionId)
}

/** 已写过改写的 (sessionId, seq)，用于「语言改写优先于裁剪」去重。 */
const rewrites = new Map()

/** 该消息是否已被改写占用（占用后裁剪不再覆盖）。 */
export function hasReasoningRewrite(session, seq) {
  return rewrites.has(String(session?.id ?? '') + ':' + seq)
}

/** 测试/诊断用：替换写入实现（默认走 appendPluginRecord）。 */
let rewriteWriter = null
export function setReasoningRewriteWriter(fn) { rewriteWriter = fn }

/** 写入一条改写记录（语言改写与裁剪共用同一投影通道）。 */
export async function appendReasoningRewrite(session, targets, opts) {
  // 同步占位：语言改写与裁剪都在 microtask 里写，如果等到 await 之后再标记，
  // 后执行的一方会误以为没被占用，从而覆盖前者的投影。所以入口先占。
  const key = (seq) => String(session?.id ?? '') + ':' + seq
  if (opts?.markRewrite !== false) {
    for (const t of targets ?? []) if (Number.isSafeInteger(t?.seq)) rewrites.set(key(t.seq), true)
  }
  if (typeof rewriteWriter === 'function') return rewriteWriter(session, targets)
  const mod = await loadSessionModule()
  if (typeof mod.appendPluginRecord !== 'function') throw new Error('appendPluginRecord 不可用')
  return mod.appendPluginRecord(session, RECORD_TYPE, { targets })
}

/** 注册投影（只做一次；语言守卫与裁剪都依赖它）。 */
let projectionInstalled = false
export function registerReasoningProjection(ctx) {
  // index.js 与 installReasoningLangGuard 都会调；重复注册会被 store 判为冲突，
  // 这里自己幂等，避免在诊断里留下假的 lastError。
  if (projectionInstalled) return
  projectionInstalled = true
  if (typeof ctx?.inject !== 'function') return
  ctx.inject(['sessions'], (sessionCtx) => {
    try {
      sessionCtx.sessions.registerMessageProjection(reasoningRewriteProjection)
      STATS.projectionRegistered = true
    } catch (e) {
      projectionInstalled = false
      STATS.lastError = 'register: ' + String(e?.message ?? e).slice(0, 160)
    }
  })
}

/** 拉丁字母占比；中英混合按字符数折算。 */
export function latinRatio(text) {
  const s = String(text ?? '')
  const cjk = (s.match(/[\u4e00-\u9fff]/g) || []).length
  const latin = (s.match(/[A-Za-z]/g) || []).length
  return cjk + latin === 0 ? 0 : latin / (cjk + latin)
}

/** Anthropic 一类带签名的线路不能改历史（会 400）。 */
export function isSignedRoute(provider) {
  return typeof provider === 'string' && /anthropic|claude/i.test(provider)
}

/** 决定是否改写：够长、英文占比够高才动，避免误伤。 */
export function shouldRewrite(text, opts = {}) {
  const threshold = Number.isFinite(opts.englishRatio) ? opts.englishRatio : 0.8
  const minChars = Number.isFinite(opts.minChars) ? opts.minChars : 80
  const minLatinLetters = Number.isFinite(opts.minLatinLetters) ? opts.minLatinLetters : 50
  const s = String(text ?? '')
  if (s.length < minChars) return false
  if ((s.match(/[A-Za-z]/g) || []).length < minLatinLetters) return false
  return latinRatio(s) > threshold
}

/** 把一条消息里的推理块换成给定文本；正文与工具调用块原样保留。 */
export function rewriteMessage(message, text = REWRITE_TEXT) {
  if (!message || !Array.isArray(message.content)) return null
  const hasReasoning = message.content.some((b) => b?.type === 'reasoning')
  if (!hasReasoning) return null
  const content = []
  let placed = false
  for (const block of message.content) {
    if (block?.type === 'reasoning') {
      if (placed) continue
      content.push({ ...block, text: String(text) })
      placed = true
      continue
    }
    content.push(block)
  }
  return { ...message, content }
}

/** 投影定义：纯函数，供 live 会话、恢复与 fork 共用。 */
export const reasoningRewriteProjection = {
  type: RECORD_TYPE,
  project(event, context) {
    const out = new Map()
    // 投影在会话加载/回放时也会跑：这里抛一次，整个会话就打不开。
    // 所以逐条 try，坏数据直接跳过。
    try {
      const targets = event?.data?.targets
      if (!Array.isArray(targets)) return out
      const baseSeq = Number.isSafeInteger(context?.baseSeq) ? context.baseSeq : 0
      for (const target of targets) {
        try {
          const seq = target?.seq
          if (!Number.isSafeInteger(seq) || seq < 0) continue
          const hasText = typeof target?.text === 'string' && target.text.length > 0
          const hasAppend = typeof target?.append === 'string' && target.append.length > 0
          if (!hasText && !hasAppend) continue
          const source = context?.events?.[seq - baseSeq]
          if (source?.type !== 'assistant/message') continue
          const base = context?.messages?.get(seq) ?? source.data?.message
          let text = hasText ? target.text : ''
          if (typeof target.append === 'string' && target.append !== '') {
            const blocks = Array.isArray(base?.content) ? base.content : []
            const current = blocks.filter((b) => b?.type === 'reasoning' && typeof b.text === 'string').map((b) => b.text).join('\n')
            if (current === '') continue
            text = current + '\n\n' + target.append
          }
          if (typeof text !== 'string' || text === '') continue
          const next = rewriteMessage(base, text)
          if (next !== null) out.set(seq, next)
        } catch { /* 单条失败不影响其它目标 */ }
      }
    } catch { /* 整个投影失败也不能抛 */ }
    return out
  },
}

/**
 * 定位宿主的 @deepseek-ai/dsh-session。
 *
 * 插件装在 profile 目录、宿主装在别处，Node 默认解析从插件路径出发找不到宿主包，
 * 所以按「候选安装根」逐个试：Electron 资源目录、npm 全局、从 execPath/argv 往上找。
 * 找不到就抛错——调用方只记录，不会中断会话。
 */
function candidateRoots() {
  const roots = []
  const push = (p) => { if (typeof p === 'string' && p.length > 0 && !roots.includes(p)) roots.push(p) }
  try {
    const res = typeof process !== 'undefined' ? process.resourcesPath : undefined
    if (typeof res === 'string' && res.length > 0) push(res.split('\\').join('/') + '/app.asar/dsh/node_modules')
  } catch { /* ignore */ }
  const env = typeof process !== 'undefined' ? process.env : {}
  if (typeof env.APPDATA === 'string') push(env.APPDATA.split('\\').join('/') + '/npm/node_modules/@deepseek-ai/dsh/node_modules')
  const seeds = []
  try { if (typeof process !== 'undefined' && Array.isArray(process.argv) && process.argv[1]) seeds.push(process.argv[1]) } catch { /* ignore */ }
  try { if (typeof process !== 'undefined' && process.execPath) seeds.push(process.execPath) } catch { /* ignore */ }
  for (const seed of seeds) {
    let dir = seed.split('\\').join('/')
    for (let i = 0; i < 8; i += 1) {
      const cut = dir.lastIndexOf('/')
      if (cut <= 2) break
      dir = dir.slice(0, cut)
      push(dir + '/node_modules')
    }
  }
  return roots
}

/** 加载任意宿主包（@deepseek-ai/<name>）；候选根与 dsh-session 相同。 */
export async function loadHostModule(name) {
  const errors = []
  for (const root of candidateRoots()) {
    const file = root + '/@deepseek-ai/' + name + '/lib/index.js'
    try {
      const fsMod = await import('node:fs')
      if (!fsMod.existsSync(file)) continue
      return await import('file://' + file)
    } catch (e) { errors.push('import ' + root + ': ' + String(e?.message ?? e).slice(0, 80)) }
  }
  try { return await import('@deepseek-ai/' + name) } catch (e) { errors.push('bare: ' + String(e?.message ?? e).slice(0, 80)) }
  throw new Error('无法加载 ' + name + '：' + errors.join(' | '))
}

export async function loadSessionModule() {
  const errors = []
  for (const root of candidateRoots()) {
    const file = root + '/@deepseek-ai/dsh-session/lib/index.js'
    try {
      const fsMod = await import('node:fs')
      if (!fsMod.existsSync(file)) continue
      return await import('file://' + file)
    } catch (e) { errors.push('import ' + root + ': ' + String(e?.message ?? e).slice(0, 80)) }
    try {
      const { createRequire } = await import('node:module')
      const req = createRequire(root + '/package.json')
      return req('@deepseek-ai/dsh-session')
    } catch (e) { errors.push('require ' + root + ': ' + String(e?.message ?? e).slice(0, 80)) }
  }
  try { return await import('@deepseek-ai/dsh-session') } catch (e) { errors.push('bare: ' + String(e?.message ?? e).slice(0, 80)) }
  throw new Error('无法加载 dsh-session（候选根 ' + candidateRoots().length + ' 个）：' + errors.join(' | '))
}

export function installReasoningLangGuard(ctx, cfg) {
  const opts = {
    englishRatio: Number.isFinite(cfg?.englishRatio) ? cfg.englishRatio : 0.8,
    minChars: Number.isFinite(cfg?.minChars) ? cfg.minChars : 80,
    minLatinLetters: Number.isFinite(cfg?.minLatinLetters) ? cfg.minLatinLetters : 50,
  }
  // 追加文案可配置：默认那句，或结构化三段式（①结论 ②依据 ③验证）。
  const nudge = typeof cfg?.text === 'string' && cfg.text !== '' ? cfg.text : REWRITE_TEXT
  const routeOf = new Map()
  const handled = new Map()
  registerReasoningProjection(ctx)
  void loadSessionModule()
    .then((mod) => {
      if (typeof mod?.appendPluginRecord === 'function') STATS.appendReady = true
      else STATS.lastError = 'appendPluginRecord 缺失'
    })
    .catch((e) => { STATS.lastError = 'import: ' + String(e?.message ?? e).slice(0, 200) })
  const schedule = (fn) => { if (typeof queueMicrotask === 'function') queueMicrotask(fn); else Promise.resolve().then(fn) }

  ctx.on('session/event', (session, event) => {
    if (session === undefined || session === null) return
    if (event?.type === 'request/header') {
      const provider = event.data?.header?.config?.provider
      if (typeof provider === 'string' && provider !== '') routeOf.set(session.id, provider)
      return
    }
    if (event?.type !== 'assistant/message') return
    if (isSignedRoute(routeOf.get(session.id))) return
    const content = event.data?.message?.content
    if (!Array.isArray(content)) return
    const reasoning = content.filter((b) => b?.type === 'reasoning' && typeof b.text === 'string')
    if (reasoning.length === 0) return
    const joined = reasoning.map((b) => b.text).join('\n')
    if (!shouldRewrite(joined, opts)) return
    const seq = event.seq
    const turn = event.data?.turn
    const messageId = event.data?.message?.id
    if (!Number.isSafeInteger(seq)) return
    const seen = handled.get(session.id) ?? new Set()
    if (seen.has(turn)) return
    seen.add(turn)
    handled.set(session.id, seen)
    STATS.detected += 1
    STATS.lastLatino = Math.round(latinRatio(joined) * 100)
    STATS.lastAt = Date.now()
    schedule(() => {
      // 只追加、不替换：保留它原本的推理，只在末尾加一句要求用中文。
      void appendReasoningRewrite(session, [{ seq, append: nudge }])
        .then(() => {
          STATS.reminders += 1
          STATS.lastError = null
          recordRewrite({
            sessionId: session.id, seq, messageId, kind: 'lang', chars: joined.length,
            origHead: joined.slice(0, 60), origLen: joined.length,
            display: nudge,
          })
          try { cfg?.onInjected?.({ turn, seq }) } catch { /* ignore */ }
        })
        .catch((e) => { STATS.lastError = String(e?.message ?? e).slice(0, 200) })
    })
  })
}
