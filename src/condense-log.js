/**
 * 精简回显日志：记录「哪条推理被删了哪些行」，供界面显示。
 * 只在内存里按会话保存最近若干条（deriveMessages 每次请求都会重算，按原文指纹去重）。
 */
const LIMIT = 300
const LOG = new Map() // sessionId -> Map(key -> entry)

/** 记一条：origHead 原文前 64 字，origLen 原长，removed 被删的原始行。 */
export function recordCondense(sessionId, entry) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  if (entry === null || typeof entry !== 'object') return
  const head = String(entry.origHead ?? '')
  if (head === '') return
  const key = head + '|' + String(entry.origLen ?? '')
  let bucket = LOG.get(sessionId)
  if (bucket === undefined) { bucket = new Map(); LOG.set(sessionId, bucket) }
  bucket.delete(key)
  bucket.set(key, {
    origHead: head,
    origLen: Number(entry.origLen) || 0,
    keptLen: Number(entry.keptLen) || 0,
    removed: Array.isArray(entry.removed) ? entry.removed.slice(0, 200) : [],
  })
  while (bucket.size > LIMIT) {
    const oldest = bucket.keys().next().value
    bucket.delete(oldest)
  }
}

/** 某会话的精简记录（新的在后）。 */
export function condensedLog(sessionId) {
  const bucket = LOG.get(sessionId ?? '')
  if (bucket === undefined) return []
  return [...bucket.values()]
}

export function clearCondensedLog(sessionId) {
  if (sessionId === undefined) LOG.clear()
  else LOG.delete(sessionId)
}
