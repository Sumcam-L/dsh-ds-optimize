/**
 * 推理附录（写入模型自己上一条推理末尾的内容）。
 *
 * 由 deriveMessages 补丁在构造请求时**按需计算**，不再依赖 pre-step 钩子的注册顺序：
 *   - 方法提醒：turn >= 2 且 step === 1（首轮由系统段 + user 提示 bootstrap）
 *   - 进度快照：progress-gate 登记的队列（同一步内多次推导都能看到）
 *
 * 会话的 turn/step 由 session/event 折叠得到，与 pre-step 无关。
 */
export const METHOD_TAIL = '按老习惯继续：先定判定标准，再挑两三个真正影响结论的变量，最后给结论和会让它翻转的证据。'

const STATE = new Map() // sessionId -> { turn, step }
const PENDING = new Map() // sessionId -> { turn, step, parts }
/** 已经追加过方法提醒的 (turn, step)：整个会话只追加一次。 */
const APPENDED = new Map()

export function trackAppendixState(ctx) {
  ctx.on('session/event', (session, event) => {
    const id = session?.id
    if (typeof id !== 'string') return
    if (event?.type === 'turn/start') {
      STATE.set(id, { turn: event.data?.turn ?? 0, step: 0 })
      PENDING.delete(id)
      return
    }
    if (event?.type === 'step/start') {
      const cur = STATE.get(id) ?? { turn: 0, step: 0 }
      const step = event.data?.step ?? 0
      if (step !== cur.step) PENDING.delete(id)
      STATE.set(id, { turn: event.data?.turn ?? cur.turn, step })
    }
  })
}

/** pre-step 里更新当前 turn/step（session/event 在部分运行时收不到，别依赖它）。 */
export function setStepState(sessionId, turn, step) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  const prev = STATE.get(sessionId)
  const nextTurn = Number.isFinite(turn) ? turn : (prev?.turn ?? 0)
  const nextStep = Number.isFinite(step) ? step : (prev?.step ?? 0)
  if (prev !== undefined && (prev.turn !== nextTurn || prev.step !== nextStep)) PENDING.delete(sessionId)
  STATE.set(sessionId, { turn: nextTurn, step: nextStep })
}

export function pushAppendix(sessionId, text) {
  if (typeof sessionId !== 'string' || sessionId === '') return
  if (typeof text !== 'string' || text === '') return
  const cur = STATE.get(sessionId) ?? { turn: 0, step: 0 }
  const entry = PENDING.get(sessionId) ?? { turn: cur.turn, step: cur.step, parts: [] }
  if (!entry.parts.includes(text)) entry.parts.push(text)
  PENDING.set(sessionId, entry)
}

/** 按需计算附录：同一步内多次调用结果一致，不消费。 */
export function computeAppendix(sessionId, opts) {
  if (typeof sessionId !== 'string') return null
  const parts = []
  const st = STATE.get(sessionId)
  if (opts?.method !== false && st !== undefined && st.turn >= 2 && st.step === 1) {
    const done = APPENDED.get(sessionId)
    if (done === undefined) { parts.push(METHOD_TAIL); APPENDED.set(sessionId, { turn: st.turn, step: st.step }) }
    // 同一步内多次推导继续可见，跨步就不再重复
    else if (done.turn === st.turn && done.step === st.step) parts.push(METHOD_TAIL)
  }
  const pending = PENDING.get(sessionId)
  if (pending !== undefined) for (const p of pending.parts) if (!parts.includes(p)) parts.push(p)
  return parts.length === 0 ? null : parts.join('\n\n')
}

/** 供调试：某会话当前状态与待注入内容。 */
export function appendixDebug(sessionId) {
  return { state: STATE.get(sessionId) ?? null, pending: PENDING.get(sessionId)?.parts ?? [] }
}

export function currentStep(sessionId) {
  const st = STATE.get(sessionId)
  return st === undefined ? null : { turn: st.turn, step: st.step }
}

export function clearAppendix(sessionId) {
  if (typeof sessionId === 'string') PENDING.delete(sessionId)
  else PENDING.clear()
}
