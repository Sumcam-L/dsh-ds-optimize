/**
 * 宿主模块加载：插件以 link: 方式安装时不带宿主依赖，只能按候选路径去 import。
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
