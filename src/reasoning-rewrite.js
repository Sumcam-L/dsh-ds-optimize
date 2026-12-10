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

/** 精简一段推理文本，返回 { text, removedLines, originalChars, chars }。 */
/** 去掉仪式化收尾（（够了）Calling./Writing.）——这类套话会自我强化。 */
export function stripRitual(text) {
  return String(text ?? '')
    .replace(/（够了[^）]*）/g, '')
    .replace(/^\s*Calling\.\s*$/gmu, '')
    .replace(/^\s*Writing\.\s*$/gmu, '')
}

/** 重复行检测窗口：15 行内同一行出现超过 2 次，从第 3 次起算冗余。 */
function normalizeForRepeat(line) {
  return stripBold(line).trim().replace(/\s+/g, ' ')
}

export function condenseReasoning(input, options) {
  const windowSize = Number.isSafeInteger(options?.repeatWindow) ? options.repeatWindow : 15
  const repeatLimit = Number.isSafeInteger(options?.repeatLimit) ? options.repeatLimit : 2
  const text = options?.stripRitual === true ? stripRitual(input) : String(input ?? '')
  if (text === '') return { text: '', removedLines: 0, removed: [], originalChars: 0, chars: 0 }
  const lines = text.split('\n')
  const out = []
  let inFence = false
  let removed = 0
  const removedList = []
  const recent = new Map() // 归一化行 -> 最近出现的行号
  for (const raw of lines) {
    const line = raw.replace(/\s+$/u, '')
    if (/^\s*```/u.test(line)) { inFence = !inFence; out.push(line); continue }
    if (inFence) { out.push(line); continue }
    const stripped = stripBold(line).trim()
    if (FILLER.test(stripped)) { removed += 1; removedList.push(raw); continue }
    // 窗口内重复：15 行内同一行出现超过 2 次，从第 3 次起删掉
    const key = normalizeForRepeat(line)
    if (key !== '') {
      const seen = (recent.get(key) ?? []).filter((at) => out.length - at < windowSize)
      if (seen.length >= repeatLimit) {
        removed += 1
        removedList.push(raw)
        recent.set(key, seen)
        continue
      }
      seen.push(out.length)
      recent.set(key, seen)
    }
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
