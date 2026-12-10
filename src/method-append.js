import { pushAppendix, setAppendixStep } from './appendix.js'

/**
 * 思考方法 —— 从第 2 轮起改成「写进模型自己上一条推理的末尾」。
 *
 * 第 1 轮没有历史推理可追加，所以那一轮由系统提示段提供方法（bootstrap）；
 * 之后每轮第一步追加一次简短提醒，让它看到的是自己思考习惯的延续，而不是外部规则。
 */
export const METHOD_TAIL = '按老习惯继续：先定判定标准，再挑两三个真正影响结论的变量，最后给结论和会让它翻转的证据。'

export function installMethodAppend(ctx) {
  ctx.on('agent/pre-step', async (payload, next) => {
    const decision = await next()
    if (decision?.kind !== 'enter') return decision
    if (payload?.step !== 1) return decision
    if ((payload?.turn ?? 0) < 2) return decision
    const sessionId = payload?.agent?.session?.id
    if (typeof sessionId !== 'string') return decision
    setAppendixStep(sessionId, payload.step)
    pushAppendix(sessionId, METHOD_TAIL)
    return decision
  }, { prepend: true })
}
