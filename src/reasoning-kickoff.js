import { appendReasoningRewrite, loadHostModule } from './reasoning-lang.js'

/**
 * 首轮空注入 + 换掉首轮推理 + 自动开第二轮。
 *
 * 思路：第一轮不加任何东西，等它结束后把这一轮的 reasoning 整段替换成
 * 我们要注入的提示词，再让 agent.followup() 起第二轮。这样第二轮看到的
 * 是「我自己上一轮的想法就是这句话」，比在末尾追加一句权重高得多。
 */
export const KICKOFF_PROMPT = '继续。'

/** 取某轮最后一条带推理的 assistant 消息；surface.nodes 存的是节点 id，要 eventAt 解析。 */
function findReasoningNode(session, turn) {
  const nodes = session?.surface?.nodes ?? []
  for (let i = nodes.length - 1; i >= 0; i -= 1) {
    const ev = typeof session.eventAt === 'function' ? session.eventAt(nodes[i]) : undefined
    if (ev?.type !== 'assistant/message') continue
    if (ev.data?.turn !== turn) continue
    const blocks = ev.data?.message?.content
    if (!Array.isArray(blocks)) continue
    if (!blocks.some((b) => b?.type === 'reasoning' && typeof b.text === 'string' && b.text !== '')) continue
    return { seq: ev.seq }
  }
  return null
}

export function installReasoningKickoff(ctx, cfg) {
  const text = typeof cfg?.text === 'string' && cfg.text !== '' ? cfg.text : ''
  const prompt = typeof cfg?.prompt === 'string' && cfg.prompt !== '' ? cfg.prompt : KICKOFF_PROMPT
  if (text === '') return
  const kicked = new Set()
  const agents = new Map()

  // pre-step 是拿到 Agent 的唯一入口（session/event 只给 session）。
  // 它是 waterfall：必须调用 next() 把决策链交下去，否则循环拿到 undefined 会崩。
  ctx.on('agent/pre-step', (payload, next) => {
    const agent = payload?.agent
    const id = agent?.session?.id
    if (typeof id === 'string') agents.set(id, agent)
    return next()
  })

  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    const id = session?.id
    if (typeof id !== 'string' || kicked.has(id)) return
    const turn = event.data?.turn
    if (turn !== 1) return
    const node = findReasoningNode(session, 1)
    if (node === null) return
    kicked.add(id)
    void (async () => {
      try {
        await appendReasoningRewrite(session, [{ seq: node.seq, text }], { markRewrite: false })
        const agent = agents.get(id)
        if (agent === undefined || typeof agent.followup !== 'function') return
        const llm = await loadHostModule('dsh-llm')
        const message = llm.createUserMessage({
          content: [{ type: 'text', text: prompt }],
          source: { kind: 'dsh-ds-optimize/kickoff' },
        })
        agent.followup(message)
      } catch (e) {
        void import('./index.js').catch(() => {})
        console.error('[dsh-ds-optimize] kickoff failed:', e?.message ?? e)
      }
    })()
  })
}
