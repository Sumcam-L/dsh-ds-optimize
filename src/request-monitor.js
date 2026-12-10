/**
 * 请求监控：记录每一次真正发给模型的 messages（pre-step 决策里那份），
 * 通过 /ds-opt/requests 暴露给设置页的监控面板。
 *
 * 只记录快照，不改变任何行为；每条消息截断到 maxChars，避免内存膨胀。
 */
export const REQUEST_LOG_LIMIT = 200
let LAST_MAX = 400
import { capturedRequests } from './derive-patch.js'

/** 截断成「头 + 尾」：尾部常常是追加内容（进度快照/方法提醒），只看头会漏。 */
function clip(s, max) {
  const text = String(s ?? '')
  if (text.length <= max) return text
  const head = Math.max(1, max - 120)
  const tail = 100
  return text.slice(0, head) + '\n…（中间省略 ' + (text.length - head - tail) + ' 字）…\n' + text.slice(-tail)
}

/** 把一条模型消息压成可展示的摘要。 */
function summarize(message, maxChars) {
  const blocks = Array.isArray(message?.content) ? message.content : []
  const parts = []
  for (const b of blocks) {
    if (b?.type === 'text') parts.push('text: ' + clip(b.text, maxChars))
    else if (b?.type === 'reasoning') parts.push('reasoning: ' + clip(b.text, maxChars))
    else parts.push((b?.type ?? 'block') + ': ' + clip(JSON.stringify(b), maxChars))
  }
  return {
    role: message?.role ?? '?',
    source: message?.source?.kind ?? null,
    blocks: blocks.map((b) => b?.type ?? '?'),
    // 每块已经按 maxChars 截过（保留尾部），这里不再二次截断，否则尾巴又没了。
    preview: parts.join('\n'),
  }
}

export function requestLog(sessionId) {
  const maxChars = LAST_MAX
  const out = []
  for (const entry of capturedRequests(typeof sessionId === 'string' ? sessionId : '')) {
    out.push({
      at: entry.at,
      sessionId: entry.sessionId,
      turn: entry.turn,
      step: entry.step,
      count: entry.messages.length,
      deltaCount: null,
      messages: entry.messages.map((msg) => summarize(msg, maxChars)),
    })
  }
  return out
}

export function installRequestMonitor(ctx, cfg) {
  const maxChars = Number.isSafeInteger(cfg?.maxChars) ? cfg.maxChars : 300
  LAST_MAX = maxChars
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    try {
      if (decision?.kind !== 'enter') return decision
      const delta = Array.isArray(decision.messages) ? decision.messages : []
      // decision.messages 只是「本轮新增认领的消息」，真正的请求体还要加上历史。
      let history = []
      try { history = payload?.agent?.session?.deriveMessages?.() ?? [] } catch { history = [] }
      const all = [...history.map((m) => ({ m, from: 'history' })), ...delta.map((m) => ({ m, from: 'delta' }))]
      LOG.push({
        at: Date.now(),
        sessionId: payload?.agent?.session?.id ?? null,
        turn: payload?.turn ?? null,
        step: payload?.step ?? null,
        count: all.length,
        deltaCount: delta.length,
        messages: all.map(({ m, from }) => ({ ...summarize(m, maxChars), from })),
      })
      if (LOG.length > REQUEST_LOG_LIMIT) LOG.shift()
    } catch {
      /* 监控绝不能影响主流程 */
    }
    return decision
  }, { prepend: true })
}
