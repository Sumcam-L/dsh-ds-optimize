/**
 * 推理附录：待写进「模型自己上一条推理末尾」的内容。
 *
 * 来源有两处：进度同步（状态快照，触发式）、思考方法（第 2 轮起，按轮）。
 * 都由 deriveMessages 补丁在构造请求时落笔，取走即清空。
 */
const PENDING = new Map() // sessionId -> string[]

export function pushAppendix(sessionId, text) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  if (typeof text !== 'string' || text === '') return
  const parts = PENDING.get(sessionId) ?? []
  if (!parts.includes(text)) parts.push(text)
  PENDING.set(sessionId, parts)
}

/** 取走（并清空）本会话的附录，多段用空行连接。 */
export function takeAppendix(sessionId) {
  if (typeof sessionId !== 'string') return null
  const parts = PENDING.get(sessionId)
  if (parts === undefined) return null
  PENDING.delete(sessionId)
  return parts.join('\n\n')
}

export function clearAppendix(sessionId) {
  if (typeof sessionId === 'string') PENDING.delete(sessionId)
  else PENDING.clear()
}
