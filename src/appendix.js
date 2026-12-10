/**
 * 推理附录：待写进「模型自己上一条推理末尾」的内容。
 *
 * 关键点：同一步骤内 deriveMessages 会被调用多次（请求装配、监控快照、边界计算），
 * 附录必须对「这一步的每次推导」都可见，而不是被第一次调用消费掉——
 * 否则真正发给模型的那次推导反而拿不到。
 * 因此按 (session, step) 存，步骤切换时清空。
 */
const PENDING = new Map() // sessionId -> { step, parts }

/** 标记当前步骤；步骤变了就丢掉上一步的附录。 */
export function setAppendixStep(sessionId, step) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  const cur = PENDING.get(sessionId)
  if (cur !== undefined && cur.step === step) return
  PENDING.set(sessionId, { step, parts: [] })
}

export function pushAppendix(sessionId, text) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  if (typeof text !== 'string' || text === '') return
  const cur = PENDING.get(sessionId)
  if (cur === undefined) { PENDING.set(sessionId, { step: null, parts: [text] }); return }
  if (!cur.parts.includes(text)) cur.parts.push(text)
}

/** 取本步骤的附录（不清空：同一步的多次推导都要看到）。 */
export function takeAppendix(sessionId) {
  if (typeof sessionId !== 'string') return null
  const cur = PENDING.get(sessionId)
  if (cur === undefined || cur.parts.length === 0) return null
  return cur.parts.join('\n\n')
}

export function clearAppendix(sessionId) {
  if (typeof sessionId === 'string') PENDING.delete(sessionId)
  else PENDING.clear()
}
