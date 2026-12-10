import { randomUUID } from 'node:crypto'

/**
 * 构造思维链（reasoning seed）。
 *
 * 在请求最前面插入几段「示范对话」：user 提一个与真实任务无关的练习，assistant 只带
 * reasoning（没有正文）。模型会把它当成自己以前的思考方式，从而模仿写法。
 *
 * 关键：不同线路对「回放模型推理」的要求不同（照抄社区实现的分法）：
 *   native  : deepseek-official / deepseek-account / deepseek / cline-pass / opendesign —— 直接带
 *   envelope: volcengine-ark / tencent-tokenhub / qianfan-token-plan / alibaba-token-plan /
 *             qianwen-token-plan / qoder —— 需要完整 replayState 信封
 *   marker  : opencode-zen / opencode-go / relayone / command-code —— 只需 replayState.kind
 *  其它线路：不注入（无法保证送达）。
 */
export const SEED_SOURCE_KIND = 'dsh-ds-optimize/reasoning-seed'
export const SEED_ID_PREFIX = 'dsopt-seed-'

const NATIVE = new Set(['deepseek-official', 'deepseek-account', 'deepseek', 'cline-pass', 'opendesign'])
const ENVELOPE = new Set(['volcengine-ark', 'tencent-tokenhub', 'qianfan-token-plan', 'alibaba-token-plan', 'qianwen-token-plan', 'qianwen-token-plan1', 'qoder'])
const MARKER = new Set(['opencode-zen', 'opencode-go', 'relayone', 'command-code'])

/** 线路 → 承载方式；无法承载时返回 undefined。 */
export function seedCarriage(provider) {
  if (typeof provider !== 'string') return undefined
  const id = provider.trim().toLowerCase()
  if (NATIVE.has(id)) return 'native'
  if (ENVELOPE.has(id)) return 'envelope'
  if (MARKER.has(id)) return 'marker'
  return undefined
}

/** 默认示范：中文、电报体、无填充词。 */
export const DEFAULT_SEED_REASONING = [
  '用户问的是索引原理。先定位：B+ 树，扇出大、层高低。要点：点查 O(log n)、范围查靠叶子链表。不展开实现。',
  '用户问写放大。核对：LSM 顺序写 + 多层合并，放大来自 compaction。结论先行，不铺垫。',
].join('\n\n')

/** 构造示范消息对（按线路承载方式）。 */
export function buildSeedMessages({ provider, model, carriage, reasoning, rounds }) {
  const n = Number.isSafeInteger(rounds) && rounds > 0 ? rounds : 2
  const out = []
  for (let i = 0; i < n; i += 1) {
    out.push({
      id: SEED_ID_PREFIX + 'user-' + (i + 1),
      role: 'user',
      content: [{ type: 'text', text: 'Practice round ' + (i + 1) + ', unrelated to the real request: plan the next move.' }],
      source: { kind: SEED_SOURCE_KIND },
    })
    out.push({
      id: SEED_ID_PREFIX + 'assistant-' + (i + 1),
      role: 'assistant',
      content: [{ type: 'reasoning', text: reasoning }],
      source: {
        kind: 'model', provider, model,
        ...(carriage === 'envelope'
          ? { replayState: { response: { kind: SEED_SOURCE_KIND, provider, model, form: 'full' }, blocks: [{ type: 'reasoning' }] } }
          : carriage === 'marker'
            ? { replayState: { response: { kind: SEED_SOURCE_KIND } } }
            : {}),
      },
    })
  }
  return out
}

export function installReasoningSeed(ctx, cfg) {
  const reasoning = typeof cfg?.reasoning === 'string' && cfg.reasoning !== '' ? cfg.reasoning : DEFAULT_SEED_REASONING
  const rounds = Number.isSafeInteger(cfg?.rounds) ? cfg.rounds : 2
  const injected = new Set()
  ctx.on('agent/pre-step', async (payload, next) => {

    const decision = await next()
    if (decision?.kind !== 'enter') return decision
    if (payload?.step !== 1) return decision
    const provider = payload?.modelSelection?.provider
    const model = payload?.modelSelection?.model
    const carriage = seedCarriage(provider)
    if (carriage === undefined) return decision
    const key = String(payload?.agent?.session?.id ?? '') + ':' + String(payload?.turn ?? '')
    if (injected.has(key)) return decision
    injected.add(key)
    const seeds = buildSeedMessages({ provider, model, carriage, reasoning, rounds })

    return { ...decision, messages: [...decision.messages, ...seeds] }
  }, { prepend: true })
}
