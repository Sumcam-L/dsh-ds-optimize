/**
 * 请求监控：记录每一次真正发给模型的 messages（pre-step 决策里那份），
 * 通过 /ds-opt/requests 暴露给设置页的监控面板。
 *
 * 只记录快照，不改变任何行为；每条消息截断到 maxChars，避免内存膨胀。
 */
export const REQUEST_LOG_LIMIT = 200

const LOG = []

function clip(s, max) {
  const text = String(s ?? '')
  return text.length > max ? text.slice(0, max) + '…' : text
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
    preview: parts.join('\n').slice(0, maxChars * 2),
  }
}

export function requestLog(sessionId) {
  if (typeof sessionId !== 'string' || sessionId === '') return LOG.slice()
  return LOG.filter((e) => e.sessionId === sessionId)
}

export function installRequestMonitor(ctx, cfg) {
  const maxChars = Number.isSafeInteger(cfg?.maxChars) ? cfg.maxChars : 300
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
