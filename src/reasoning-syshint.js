/**
 * 系统提示段：思维方法（教怎么想，不是禁止做什么）。
 *
 * 走系统段是因为它每次请求重新组装：会话第一轮就生效，不依赖投影，也不需要重启。
 */
export const SYS_HINT_TEXT = [
  '## 思考方法',
  '',
  '拿到问题，先把它变成一句可判断的话：现在要决定什么，判定标准是什么。',
  '',
  '然后挑出两三个真正决定结果的变量，逐个说清它们在什么条件下把结论推向哪一边；次要因素放到结论之后再补。',
  '',
  '最后给出结论，并说明什么证据会让这个结论翻转。',
  '',
  '推理用简体中文写成完整句子，方便后面直接接着用。',
].join('\n')

export function installReasoningSysHint(ctx, cfg) {
  const text = typeof cfg?.text === 'string' && cfg.text !== '' ? cfg.text : SYS_HINT_TEXT
  ctx.effect(
    () => ctx.systemPrompt.section({ name: 'ds-opt:zh-thinking', order: 210, text }),
    'dsh-ds-optimize: thinking method section',
  )
}
