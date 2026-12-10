import { loadSessionModule } from './host-module.js'

/**
 * 暴力改写：直接给宿主的 Session.prototype.deriveMessages 打补丁。
 *
 * 请求体来自 session.deriveMessages()（dsh-agent-loop 唯一来源），
 * 在返回值上做后处理即可改写模型本轮看到的全部历史：
 * 不受折叠缓存影响、不需要重启、不写会话日志、不依赖 projection。
 */
export const PATCH_MARK = 'DSOPT-DERIVE-PATCH'
/** 最近若干次 derive 调用的诊断记录（看补丁有没有真的落笔）。 */
const CALLS = []
export function deriveLog() { return [...CALLS] }

/** 每个会话每个步骤「最后一次推导」= 真正发出去的请求。 */
const LAST = new Map() // sessionId -> { turn, step, entry }
const CAPTURED = [] // 最近若干步的请求快照
export function capturedRequests(sessionId) {
  return CAPTURED.filter((x) => sessionId === undefined || sessionId === '' || x.sessionId === sessionId)
}
function recordRequest(sessionId, step, entry) {
  const key = String(sessionId)
  const prev = LAST.get(key)
  if (prev !== undefined && (prev.turn !== step?.turn || prev.step !== step?.step)) {
    CAPTURED.push(prev.entry)
    while (CAPTURED.length > 100) CAPTURED.shift()
  }
  LAST.set(key, { turn: step?.turn ?? null, step: step?.step ?? null, entry: { at: Date.now(), sessionId, turn: step?.turn ?? null, step: step?.step ?? null, messages: entry } })
}
export function pushDeriveCall(entry) {
  CALLS.push(entry)
  while (CALLS.length > 50) CALLS.shift()
}

export async function installDerivePatch(ctx, cfg) {
  const mod = await loadSessionModule()
  const proto = mod?.Session?.prototype
  if (proto === undefined || typeof proto.deriveMessages !== 'function') throw new Error('deriveMessages 不可用')
  if (proto.__dsoptPatched === true) {
    // 已经打过补丁：更新配置即可（宿主原型跨插件重载存活，不能直接 return 旧函数）。
    proto.__dsoptConfig = cfg
    return proto.__dsoptPatchedFn
  }
  const original = proto.deriveMessages
  proto.__dsoptConfig = cfg
  const cfgNow = () => proto.__dsoptConfig ?? {}

  function patchedDeriveMessages(...args) {
    const messages = original.apply(this, args)
    const cfg = cfgNow()
    const transform = typeof cfg.transform === 'function' ? cfg.transform : (text) => PATCH_MARK + String.fromCharCode(10) + text
    const appendixOf = typeof cfg.appendix === 'function' ? cfg.appendix : null
    const record = typeof cfg.record === 'function' ? cfg.record : null
    try {
      const next = messages.map((message) => {
        if (message?.role !== 'assistant' || !Array.isArray(message.content)) return message
        let changed = false
        const content = message.content.map((block) => {
          if (block?.type !== 'reasoning' || typeof block.text !== 'string') return block
          changed = true
          const next = transform(block.text)
          if (record !== null && typeof next === 'object' && next !== null) {
            try { record(this?.id, { origHead: block.text.slice(0, 64), origLen: block.text.length, keptLen: String(next.text ?? '').length, removed: next.removed ?? [] }) } catch { /* 记录失败不影响精简 */ }
            return { ...block, text: String(next.text ?? '') }
          }
          return { ...block, text: typeof next === 'string' ? next : String(next?.text ?? block.text) }
        })
        return changed ? { ...message, content } : message
      })
      // 进度附录：只写进「最后一条带推理的 assistant」，并且只写一次。
      let extraShown = null
      if (appendixOf !== null) {
        const extra = appendixOf(this?.id)
        extraShown = extra
        if (typeof extra === 'string' && extra !== '') {
          for (let i = next.length - 1; i >= 0; i -= 1) {
            const message = next[i]
            if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
            let appended = false
            const content = message.content.map((block) => {
              if (!appended && block?.type === 'reasoning' && typeof block.text === 'string') {
                appended = true
                return { ...block, text: block.text + String.fromCharCode(10, 10) + extra }
              }
              return block
            })
            if (!appended) continue
            next[i] = { ...message, content }
            break
          }
        }
      }
      try { recordRequest(this?.id, typeof cfgNow().currentStep === 'function' ? cfgNow().currentStep(this?.id) : null, next) } catch { /* 记录失败不影响请求 */ }
      pushDeriveCall({ at: Date.now(), sessionId: this?.id ?? null, messages: next.length, appendix: typeof extraShown === 'string' ? extraShown.slice(0, 60) : null })
      return next
    } catch {
      return messages
    }
  }


  proto.deriveMessages = patchedDeriveMessages
  proto.__dsoptPatched = true
  proto.__dsoptPatchedFn = patchedDeriveMessages
  ctx.effect(() => () => {
    if (proto.deriveMessages === patchedDeriveMessages) {
      proto.deriveMessages = original
      delete proto.__dsoptPatched
      delete proto.__dsoptPatchedFn
    }
  }, 'dsh-ds-optimize: deriveMessages patch')
  return patchedDeriveMessages
}
