import { appendReasoningRewrite, registerReasoningProjection, recordRewrite } from './reasoning-lang.js'

/**
 * 测试模块：把会话前 N 步的推理整段替换成无意义词的随机堆叠。
 *
 * 用途：实机验证「历史思维链的内容会不会影响后续推理」。
 * 走消息投影（事件日志不动），前 N 步之后不再替换，方便对照。
 */
export const JUNK_WORDS = ['好。', '做。', '跑。', '写。', '做吧。']
export const JUNK_COUNT = 300

/** 生成 count 个随机无意义词，换行分隔。 */
export function makeJunk(count = JUNK_COUNT, words = JUNK_WORDS, random = Math.random) {
  const out = []
  for (let i = 0; i < count; i += 1) out.push(words[Math.floor(random() * words.length)])
  return out.join('\n')
}

export function installReasoningJunkTest(ctx, cfg) {
  const limit = Number.isSafeInteger(cfg?.steps) ? cfg.steps : 5
  const count = Number.isSafeInteger(cfg?.count) ? cfg.count : JUNK_COUNT
  const words = Array.isArray(cfg?.words) && cfg.words.length > 0 ? cfg.words : JUNK_WORDS
  registerReasoningProjection(ctx)
  const replaced = new Map() // sessionId -> 已替换条数
  const done = new Set()     // sessionId:seq

  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'assistant/message') return
    const id = session?.id
    const seq = event?.seq
    if (typeof id !== 'string' || !Number.isSafeInteger(seq)) return
    const used = replaced.get(id) ?? 0
    if (used >= limit) return
    const key = id + ':' + seq
    if (done.has(key)) return
    const blocks = event?.data?.message?.content
    if (!Array.isArray(blocks)) return
    if (!blocks.some((b) => b?.type === 'reasoning' && typeof b.text === 'string' && b.text !== '')) return
    done.add(key)
    replaced.set(id, used + 1)
    const junk = makeJunk(count, words)
    const original = blocks.filter((b) => b?.type === 'reasoning').map((b) => String(b.text ?? '')).join('\n')
    recordRewrite({
      sessionId: id,
      seq,
      messageId: event?.data?.message?.id,
      kind: 'junk',
      chars: original.length,
      origHead: original.slice(0, 40),
      origLen: original.length,
      display: junk,
    })
    void appendReasoningRewrite(session, [{ seq, text: junk }], { markRewrite: false })
      .catch((e) => { void cfg?.onError?.(e) })
  })
}
