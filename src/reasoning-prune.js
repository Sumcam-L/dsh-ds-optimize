/**
 * 思维链裁剪：把历史推理里**无效的填充行**删掉（不是摘要）。
 *
 * 动机（实测）：长会话里推理会退化成 `好。`×1375、`做。`×677 这样的填充循环。
 * OpenAI 兼容线路会把历史的 reasoning 作为 `reasoning_content` 逐轮重发
 * （pi-ai: thinkingSignature ∈ reasoning|reasoning_content|reasoning_text），
 * 于是这些垃圾既白占上下文，又在下一步被模型继续模仿。
 *
 * 判定刻意保守：
 * - 只删「中文短句」（≤ maxLineLen 且不含拉丁字母/数字/反引号）——代码块、标识符、路径一律不碰；
 * - 同一行重复超过 repeatLimit 次时，只留前 repeatLimit 次；
 * - 整块填充率不到 minFillRatio 时，只做去重、不做短句删除；
 * - 一个块删不到 minRemovedChars 就原样不动（不值得一次缓存重建）。
 */
import { appendReasoningRewrite, hasReasoningRewrite, recordRewrite } from './reasoning-lang.js'

/** 只有这些「纯文本字段名」型签名可以被改写；其它（Anthropic 签名、reasoning_details 密文）一律跳过。 */
const REASONING_TEXT_FIELDS = new Set(['reasoning', 'reasoning_content', 'reasoning_text'])

/** 该 reasoning 块是否允许改写正文。签名型线路改了就失效（Anthropic 会 400）。 */
export function canPruneBlock(block) {
  if (block === null || typeof block !== 'object') return false
  if (block.redacted === true) return false
  const sig = block.thinkingSignature
  if (sig === undefined || sig === null || sig === '') return true
  if (typeof sig !== 'string') return false
  return REASONING_TEXT_FIELDS.has(sig)
}

/** 签名型线路（Anthropic 家族）整场跳过：即使块上没有签名，也别赌。 */
export function isSignedRoute(provider) {
  return typeof provider === 'string' && /anthropic|claude/i.test(provider)
}

const CJK = /^[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef\s]+$/

/**
 * 判定「中文短句填充」。
 *
 * 先剥掉 Markdown 强调标记（\`**写。**\` 这种加粗填充同样要删），但**含反引号的行一律跳过**：
 * 代码围栏与行内代码必须原样保留。
 */
function isCjkShort(line, maxLen) {
  if (line.includes('`')) return false
  const bare = line.replace(/[*_]/g, '').trim()
  if (bare.length === 0 || bare.length > maxLen) return false
  if (/[A-Za-z0-9]/.test(bare)) return false
  return CJK.test(bare)
}

/**
 * 明确认定为零信息量的短句：即使整段推理的填充比例不高，也直接删掉。
 * 这些是工具型动作词，出现时基本等于"我准备动手了"，不含任何推理内容。
 */
const FILLER_PHRASES = new Set(['改', '写', '做', '跑', '改吧', '写吧', '做吧'])

/** 该行是否是清单里那种无信息量的动作短句（忽略结尾标点与 Markdown 强调）。 */
export function isFillerPhrase(line) {
  if (typeof line !== 'string') return false
  if (line.includes('`')) return false
  const bare = line.replace(/[*_]/g, '').trim()
  if (bare === '') return false
  const norm = bare.replace(/[。．.、，,！!？?~～…；;：:]+$/g, '').trim()
  return FILLER_PHRASES.has(norm)
}

/** 纯函数：返回清理后的文本与统计；无实质可删时 cleaned === null。 */
export function cleanReasoningText(text, cfg) {
  const maxLineLen = cfg?.maxLineLen ?? 4
  const repeatLimit = cfg?.repeatLimit ?? 2
  const minFillRatio = cfg?.minFillRatio ?? 0.35
  const minRemovedChars = cfg?.minRemovedChars ?? 200
  if (typeof text !== 'string' || text.length === 0) return { cleaned: null, removedChars: 0, removedLines: 0, fillRatio: 0, segments: null }

  const rawLines = text.split('\n')
  const trimmed = rawLines.map((l) => l.trim()).filter((l) => l !== '')
  const fillLines = trimmed.filter((l) => isCjkShort(l, maxLineLen))
  const fillRatio = trimmed.length === 0 ? 0 : fillLines.length / trimmed.length

  const seen = new Map()
  const kept = []
  const marks = []   // 与 rawLines 对齐：true = 这一行被删
  let removedChars = 0
  let removedLines = 0
  let blacklistHits = 0
  for (const line of rawLines) {
    const t = line.trim()
    if (t === '') { kept.push(line); marks.push(false); continue }
    const n = (seen.get(t) ?? 0) + 1
    seen.set(t, n)
    if (n > repeatLimit) { removedChars += line.length + 1; removedLines += 1; marks.push(true); continue }
    if (isFillerPhrase(t) || (fillRatio >= minFillRatio && isCjkShort(t, maxLineLen))) {
      if (isFillerPhrase(t)) blacklistHits += 1
      removedChars += line.length + 1
      removedLines += 1
      marks.push(true)
      continue
    }
    kept.push(line)
    marks.push(false)
  }
  // 命中清单里的动作短句时不受字数门槛限制：这类行一定要删。
  if (removedChars < minRemovedChars && blacklistHits === 0) return { cleaned: null, removedChars: 0, removedLines: 0, fillRatio, segments: null }

  // 压掉因此产生的连续空行
  const out = kept.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (out.length === 0) return { cleaned: null, removedChars: 0, removedLines: 0, fillRatio, segments: null }
  return { cleaned: out, removedChars, removedLines, fillRatio, segments: buildSegments(rawLines, marks) }
}

/** 把「哪些行被删」折成展示用分段：{ text, deleted }；相邻同类合并且去掉纯空行段。 */
export function buildSegments(lines, marks) {
  const out = []
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    const deleted = marks[i] === true
    if (line.trim() === '' && !deleted) continue
    const last = out[out.length - 1]
    if (last !== undefined && last.deleted === deleted) last.text += '\n' + line
    else out.push({ text: line, deleted })
  }
  return out
}

/** 只读统计：不做修改，用于 dry-run 与单测。 */
export function analyzeReasoning(text, cfg) {
  const r = cleanReasoningText(text, cfg)
  return {
    chars: typeof text === 'string' ? text.length : 0,
    removableChars: r.removedChars,
    removableLines: r.removedLines,
    fillRatio: +r.fillRatio.toFixed(3),
    wouldChange: r.cleaned !== null,
  }
}

/** 估算一块消息的 token（有 tokenMeter 就用它，否则按字符估）。 */
function estimateTokens(ctx, message) {
  try {
    const n = ctx?.tokenMeter?.estimateMessage?.(message)
    if (Number.isFinite(n) && n > 0) return Math.round(n)
  } catch { /* 没有 meter 就退回字符估算 */ }
  const text = Array.isArray(message?.content)
    ? message.content.map((b) => (typeof b?.text === 'string' ? b.text : '')).join('')
    : ''
  return Math.round(text.length / 3.5)
}

/**
 * 扫描当前 surface，找出「旧回合里含可删填充」的 assistant 消息。
 * 只读：不 append 任何东西。
 */
export function collectTargets(session, cfg) {
  const keepTurns = cfg?.keepTurns ?? 2
  const nodes = [...(session?.surface?.nodes ?? [])]
  let maxTurn = -Infinity
  for (const seq of nodes) {
    const ev = session.eventAt(seq)
    if (ev?.type === 'assistant/message' && typeof ev.data?.turn === 'number') maxTurn = Math.max(maxTurn, ev.data.turn)
  }
  const cutoff = Number.isFinite(maxTurn) ? maxTurn - keepTurns : Infinity
  const targets = []
  let scanned = 0
  let scannedChars = 0
  for (const seq of nodes) {
    const ev = session.eventAt(seq)
    if (ev?.type !== 'assistant/message') continue
    if (typeof ev.data?.turn === 'number' && ev.data.turn > cutoff) continue
    const content = ev.data?.message?.content
    if (!Array.isArray(content)) continue
    let changed = false
    let before = 0
    let after = 0
    const next = content.map((b) => {
      if (b?.type !== 'reasoning' || typeof b.text !== 'string') return b
      if (!canPruneBlock(b)) return b
      scanned += 1
      before += b.text.length
      scannedChars += b.text.length
      const r = cleanReasoningText(b.text, cfg)
      if (r.cleaned === null) { after += b.text.length; return b }
      changed = true
      after += r.cleaned.length
      return { ...b, text: r.cleaned }
    })
    if (!changed) continue
    targets.push({ seq, turn: ev.data?.turn, event: ev, content: next, before, after })
  }
  return { targets, scanned, scannedChars, maxTurn, cutoff }
}

/**
 * 安装 /prune-reasoning 命令。
 *
 * 默认 dry-run：只报「能删多少」；传 apply 才真正改写历史。
 * 改写会改变已发前缀 → 一次性缓存重建，所以刻意做成手动命令，而不是每步自动跑。
 */
export function installReasoningPrune(ctx, cfg) {
  ctx.inject(['commands'], (c) => {
    c.commands.register({
      name: 'prune-reasoning',
      description: '删除旧回合推理里的填充行（好。/做。），减少上下文并打断复读；默认只预览，apply 才改写',
      input: { hint: '[apply]' },
      handler: async ({ agent, rawInput }) => {
        const session = agent?.session
        if (session === undefined || session === null) return { kind: 'error', text: 'no session' }
        const apply = String(rawInput ?? '').trim().toLowerCase() === 'apply'
        const { targets, scanned, scannedChars, maxTurn } = collectTargets(session, cfg)
        if (targets.length === 0) {
          return { kind: 'success', text: `没有可删的填充行（扫描 ${scanned} 块推理，最近回合保留 ${cfg?.keepTurns ?? 2} 个）。` }
        }
        let beforeChars = 0
        let afterChars = 0
        for (const t of targets) { beforeChars += t.before; afterChars += t.after }
        const removedChars = beforeChars - afterChars
        const tokens = Math.round(removedChars / 1.6)
        if (!apply) {
          return {
            kind: 'success',
            text: [
              `扫描 ${scanned} 块推理（${scannedChars} 字符），可清理 ${targets.length} 条消息：`,
              `  删除 ${removedChars} 字符 ≈ ${tokens} tokens（当前回合 ${maxTurn}，保留最近 ${cfg?.keepTurns ?? 2} 个回合）`,
              '  用 /prune-reasoning apply 真正改写（会触发一次前缀缓存重建）',
            ].join('\n'),
          }
        }
        let done = 0
        let failed = 0
        for (const t of targets) {
          if (hasReasoningRewrite(session, t.seq)) continue
          try {
            // 投影通道：不动日志，只改派生给模型的视图。
            const text = t.content
              .filter((b) => b?.type === 'reasoning' && typeof b.text === 'string')
              .map((b) => b.text)
              .join('\n\n')
            await appendReasoningRewrite(session, [{ seq: t.seq, text }])
            recordRewrite({ sessionId: session.id, seq: t.seq, messageId: t.event?.data?.message?.id, kind: 'prune', removedChars: t.before - t.after })
            done += 1
          } catch (e) {
            failed += 1
            STATS.lastError = String(e?.message ?? e).slice(0, 200)
          }
        }
        return {
          kind: failed === 0 ? 'success' : 'error',
          text: `已清理 ${done} 条消息，删除 ${removedChars} 字符 ≈ ${tokens} tokens${failed > 0 ? `；${failed} 条失败` : ''}。`,
        }
      },
    })
  })
}

/**
 * 自动裁剪：assistant 消息**刚提交**就把填充行删掉。
 *
 * 为什么必须此刻做：清理改动的是历史消息，一旦这条消息已经参与过一次请求，它就在
 * 前缀缓存里；事后再改会让缓存从该点重建。而「刚提交、还没发出去」的窗口里，
 * 被删掉的内容从未进入过前缀 —— 后续请求拿到的一直是清理版，前缀稳定，
 * 缓存零影响（每次只影响最新一条尾巴）。
 *
 * 用 microtask 延迟提交，避免在事件派发过程中重入 append。
 */
/** 进程内累计：裁了多少条、删了多少字符（供设置页诊断）。 */
const STATS = { blocks: 0, removedChars: 0, lastAt: 0, lastTurn: null, lastError: null }

/** 只读快照。 */
export function pruneStats() {
  return { ...STATS, tokensApprox: Math.round(STATS.removedChars / 1.6) }
}

export function installReasoningPruneAuto(ctx, cfg) {
  const minRemoved = cfg?.autoMinRemovedChars ?? 100
  /** sessionId → provider：签名型线路（Anthropic）整场不碰。 */
  const routeOf = new Map()
  const schedule = (fn) => {
    if (typeof queueMicrotask === 'function') queueMicrotask(fn)
    else Promise.resolve().then(fn)
  }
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
    let changed = false
    let removed = 0
    const reasoning = []
    const segments = []
    const next = content.map((b) => {
      if (b?.type !== 'reasoning' || typeof b.text !== 'string') return b
      reasoning.push(b.text)
      if (!canPruneBlock(b)) return b
      const r = cleanReasoningText(b.text, cfg)
      if (r.cleaned === null) { segments.push({ text: b.text, deleted: false }); return b }
      changed = true
      removed += r.removedChars
      for (const seg of r.segments ?? []) segments.push(seg)
      return { ...b, text: r.cleaned }
    })
    // 字数门槛已由 cleanReasoningText 判定（命中动作短句时它自己会放行），这里不再重复拦。
    if (!changed) return
    const seq = event.seq
    const turn = event.data?.turn
    const text = next
      .filter((b) => b?.type === 'reasoning' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('\n\n')
    if (hasReasoningRewrite(session, seq)) return
    schedule(() => {
      // 语言守卫在同一批 microtask 里可能先写入；这里再确认一次，保证「语言改写优先」。
      if (hasReasoningRewrite(session, seq)) return
      void appendReasoningRewrite(session, [{ seq, text }])
        .then(() => {
          STATS.blocks += 1
          recordRewrite({
            sessionId: session.id, seq, messageId: event.data?.message?.id, kind: 'prune', removedChars: removed,
            origHead: reasoning.join('\n').slice(0, 60), origLen: reasoning.join('\n').length,
            segments,
          })
          STATS.removedChars += removed
          STATS.lastAt = Date.now()
          STATS.lastTurn = typeof turn === 'number' ? turn : null
          try { cfg?.onPruned?.({ seq, turn, removed }) } catch { /* ignore */ }
        })
        .catch((e) => { STATS.lastError = String(e?.message ?? e).slice(0, 200) })
    })
  })
}
