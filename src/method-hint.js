/**
 * 首轮方法提示：把「思考方法」作为一条 user 消息插到问题之前。
 *
 * 为什么需要：系统段在部分线路上（如 qianwen 的 v4.1-flash）约束力不足，
 * 实测推理仍是英文；而 pre-step 插入的 user 消息在早期对照里把中文占比从 0.09 拉到 0.78。
 * 只作用于请求，不写会话日志。
 */
export const METHOD_HINT_TEXT = [
  '开始前先定思考方式：把我当成一个有方法的工程师——',
  '先把这个请求变成一句可判断的话（现在要决定什么，判定标准是什么），',
  '再挑出两三个真正影响结论的变量，逐个说清在什么条件下结论倒向哪边，',
  '最后给结论，并说明什么证据会推翻它。',
  '推理用简体中文写完整句子。',
].join('')

export function installMethodHint(ctx, cfg) {
  const text = typeof cfg?.text === 'string' && cfg.text !== '' ? cfg.text : METHOD_HINT_TEXT
  const done = new Set()
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision?.kind !== 'enter') return decision
    if (payload?.step !== 1) return decision
    if ((payload?.turn ?? 0) !== 1) return decision
    const sessionId = payload?.agent?.session?.id ?? ''
    const key = String(sessionId) + ':' + String(payload?.turn ?? '')
    if (done.has(key)) return decision
    done.add(key)
    const message = {
      role: 'user',
      id: 'dsopt-method-' + Date.now().toString(36),
      content: [{ type: 'text', text }],
      source: { kind: 'ds-opt/method', form: 'hint' },
    }
    return { ...decision, messages: [message, ...decision.messages] }
  }, { prepend: true })
}
