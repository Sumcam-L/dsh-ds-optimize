/**
 * todo_read：只读当前会话的任务清单。
 *
 * 存在的理由：宿主只提供 todo_write（整表覆盖），想「看一眼现在写到哪」只能整表重写一遍——
 * 有副作用、还容易把清单改坏。补一个只读入口，让「不确定进度就查一下」成为便宜动作。
 *
 * 数据来源两级：
 *   1. progress-gate 折叠出来的内存快照（同一条事件流，零额外读取）；
 *   2. 没有快照时（插件刚重载）向后扫最近一段会话事件找最后一条 todo/write。
 */
import { todosOf, todoTurnOf, currentTurnOf, markOf } from './progress-gate.js'

const SCAN_WINDOW = 2000
const MAX_SHOWN = 20

function scanSession(session) {
  try {
    const end = typeof session?.seq === 'number' ? session.seq : 0
    if (end <= 0) return null
    const start = Math.max(0, end - SCAN_WINDOW)
    const events = typeof session.snapshotEvents === 'function' ? session.snapshotEvents(start, end) : []
    let found = null
    let currentTurn = null
    let turnStartSeq = null
    for (let i = events.length - 1; i >= 0; i -= 1) {
      const ev = events[i]
      if (turnStartSeq === null && ev?.type === 'turn/start') {
        turnStartSeq = typeof ev.seq === 'number' ? ev.seq : start + i
        currentTurn = typeof ev.data?.turn === 'number' ? ev.data.turn : null
        if (found !== null) break
        continue
      }
      if (found === null && ev?.type === 'todo/write') {
        const todos = ev.data?.todos
        if (!Array.isArray(todos)) continue
        found = {
          todos,
          todoTurn: typeof ev.data?.turn === 'number' ? ev.data.turn : null,
          todoSeq: typeof ev.seq === 'number' ? ev.seq : start + i,
        }
        if (turnStartSeq !== null) break
      }
    }
    if (found === null) return null
    return { ...found, currentTurn, turnStartSeq }
  } catch {
    /* 扫不动就当没有 */
  }
  return null
}

export function renderTodos(todos, meta) {
  if (!Array.isArray(todos) || todos.length === 0) return '当前会话还没有任务清单（本回合可用 todo_write 写 3–6 条可验证步骤）。'
  const done = todos.filter((t) => t?.status === 'completed').length
  const doing = todos.filter((t) => t?.status === 'in_progress').length
  const lines = [`任务清单：${done}/${todos.length} 完成，${doing} 进行中`]
  const staleByTurn = meta?.todoTurn !== undefined && meta?.todoTurn !== null && meta?.currentTurn !== undefined && meta?.currentTurn !== null && meta.todoTurn !== meta.currentTurn
  const staleBySeq = meta?.todoSeq !== undefined && meta?.todoSeq !== null && meta?.turnStartSeq !== undefined && meta?.turnStartSeq !== null && meta.todoSeq < meta.turnStartSeq
  if (staleByTurn || staleBySeq) {
    const where = meta?.todoTurn !== undefined && meta?.todoTurn !== null ? `第 ${meta.todoTurn} 回合` : '上一次回合'
    lines.push(`（注意：这是${where}写的清单，可能已过期——要接着用就先改写成本回合的进度）`)
  }
  for (const t of todos.slice(0, MAX_SHOWN)) {
    lines.push(`- [${markOf(t?.status)}] ${String(t?.content ?? '').replace(/\s+/g, ' ').trim()}`)
  }
  if (todos.length > MAX_SHOWN) lines.push(`… 还有 ${todos.length - MAX_SHOWN} 条`)
  return lines.join('\n')
}

export function registerTodoRead(ctx) {
  ctx.tools.register({
    name: 'todo_read',
    description:
      'Read the current session task list (the one todo_write maintains) without rewriting it. '
      + 'Use it when you are unsure how far the work has progressed — after a long tool run, after compaction, '
      + 'or when resuming — instead of guessing or rewriting the whole list just to look at it.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {},
      required: [],
    },
    output: { schema: { type: 'string' }, render: (_a, v) => [{ type: 'text', text: v }] },
    async execute(_args, exec) {
      const session = exec?.agent?.session
      const sessionId = session?.id
      const cached = sessionId === undefined ? null : todosOf(sessionId)
      const scanned = cached === null ? scanSession(session) : null
      const todos = cached ?? scanned?.todos ?? null
      const currentTurn = typeof exec?.agent?.turn === 'number'
        ? exec.agent.turn
        : (scanned?.currentTurn ?? (sessionId === undefined ? null : currentTurnOf(sessionId)))
      return renderTodos(todos, {
        todoTurn: sessionId === undefined ? (scanned?.todoTurn ?? null) : (todoTurnOf(sessionId) ?? scanned?.todoTurn ?? null),
        currentTurn,
        todoSeq: scanned?.todoSeq,
        turnStartSeq: scanned?.turnStartSeq,
      })
    },
  })
}
