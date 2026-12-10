/**
 * 请求层推理精简（配合 derive-patch 使用）。
 *
 * 只改「模型本轮看到的推理」，不碰事件日志、不影响界面。
 * 规则：删填充行、去加粗、去超短碎行、收空白；代码块原样保留。
 */

const FILLER = /^(?:好|做|跑|写|改|看|查|试|对|是|行|好吧|做吧|改吧|写吧|跑吧|继续)[。！!.?？]*$/u

function stripBold(line) {
  return line.replace(/\*\*(.+?)\*\*/gu, '$1')
}

function isShortNoise(stripped) {
  if (stripped.length === 0) return true
  if (stripped.length > 6) return false
  // 纯中文短句（无数字/字母/代码标记）才算碎行
  return !/[0-9A-Za-z`_]/.test(stripped)
}

/** 精简一段推理文本，返回 { text, removedLines, originalChars, chars }。 */
/** 去掉仪式化收尾（（够了）Calling./Writing.）——这类套话会自我强化。 */
export function stripRitual(text) {
  return String(text ?? '')
    .replace(/（够了[^）]*）/g, '')
    .replace(/^\s*Calling\.\s*$/gmu, '')
    .replace(/^\s*Writing\.\s*$/gmu, '')
}

export function condenseReasoning(input, options) {
  const text = options?.stripRitual === true ? stripRitual(input) : String(input ?? '')
  if (text === '') return { text: '', removedLines: 0, removed: [], originalChars: 0, chars: 0 }
  const lines = text.split('\n')
  const out = []
  let inFence = false
  let removed = 0
  const removedList = []
  for (const raw of lines) {
    const line = raw.replace(/\s+$/u, '')
    if (/^\s*```/u.test(line)) { inFence = !inFence; out.push(line); continue }
    if (inFence) { out.push(line); continue }
    const stripped = stripBold(line).trim()
    if (FILLER.test(stripped) || isShortNoise(stripped)) { removed += 1; removedList.push(raw); continue }
    out.push(stripped === line.trim() ? line : stripBold(line))
  }
  // 折叠连续空行
  const collapsed = []
  let blank = 0
  for (const line of out) {
    if (line.trim() === '') { blank += 1; if (blank > 1) continue } else blank = 0
    collapsed.push(line)
  }
  const result = collapsed.join('\n').trim()
  // 全部被删光时退回原文，避免把推理清成空
  if (result === '') return { text, removedLines: 0, removed: [], originalChars: text.length, chars: text.length }
  return { text: result, removedLines: removed, removed: removedList, originalChars: text.length, chars: result.length }
}
