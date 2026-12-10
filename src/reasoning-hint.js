import { randomUUID } from 'node:crypto'

/**
 * 首轮思考提示（参考 xiaobright/dsh-anchored-standard 的 instruction-hint）。
 *
 * 注意：这不是「注入到 reasoning 里」。插件无法改写模型自己的推理通道，
 * 能做的是在请求里多塞一条 user 提示，让模型在回答前看到这个要求。
 *
 * 关键点：注入的必须是 **user 消息**。assistant 消息（哪怕只带 reasoning）
 * 会被 openai-completions 适配器直接丢掉——这一点实测过。
 *
 * 做法：agent/pre-step 的 waterfall 里，把一条 source.kind 自有、带提示词的
 * user 消息拼到 decision.messages 末尾。只影响这一次请求，不写会话日志。
 */
export const HINT_KIND = 'dsh-ds-optimize/hint'

/**
 * 默认提示词：结构化中文。
 *
 * 三道不同题目实测（deepseek-flash, effort=high）：
 *   结构化中文 → 中文占比 0.80 / 0.81 / 0.82，推理 941–1005 字
 *   英文短句   → 同一道缓存题 0.03，推理 14,362 字（方差极大）
 * 结构化提示同时解决「语言」和「冗长」两个问题。
 */
export const DEFAULT_HINT =
  '用简体中文推理，只写三行：结论一行、依据三条、验证一条；不要复述题目，不要解释自己在做什么。'

export function installReasoningHint(ctx, cfg) {
  const text = typeof cfg?.text === 'string' ? cfg.text : ''
  if (text === '') return
  const everyTurn = cfg?.everyTurn === true
  const done = new Set()

  ctx.on('agent/pre-step', async ({ agent, step }, next) => {
    const decision = await next()
    if (decision?.kind !== 'enter') return decision
    if (step !== 1) return decision
    const session = agent?.session
    const id = session?.id
    if (typeof id !== 'string') return decision
    if (!everyTurn && done.has(id)) return decision
    done.add(id)
    const hint = {
      id: HINT_KIND + '-' + id + '-' + randomUUID(),
      role: 'user',
      content: [{ type: 'text', text }],
      source: { kind: HINT_KIND, form: 'hint' },
    }
    // 位置很关键：实测「放在用户问题之前」中文占比 0.78，「追加到末尾」只有 0.09。
    const at = decision.messages.findIndex((m) => m?.role !== 'system')
    const messages = at < 0 ? [...decision.messages, hint] : [...decision.messages.slice(0, at), hint, ...decision.messages.slice(at)]
    return { ...decision, messages }
  }, { prepend: true })
}
